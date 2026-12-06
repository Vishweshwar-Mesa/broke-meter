/**
 * TypeScript mirror of the Apps Script write planner (apps-script/Code.gs `planAction`).
 * Used ONLY to build previews and to validate requests server-side; doPost is authoritative.
 * Both implementations run the same JSON vectors (lib/vectors/write.json) and must agree exactly.
 */
import { fromPaise, toPaise } from "./money";
import { SPLITS_COLS, type SplitsCol } from "./layout";
import type { SplitRow } from "./model";
import { normLower, normText } from "./text";

export const EDITABLE_COLS: ReadonlySet<string> = new Set(["B", "E", "F", "G", "I", "K"]);
const AMOUNT_COLS = new Set(["E", "F", "G"]);
const LOWER_COLS = new Set(["D", "K"]);
export const REQUIRED_EXPECTED = ["B", "D", "E", "F", "G", "K"] as const;
export const ACTIONS = ["set_name", "merge_names", "set_paid", "add_split", "edit_split", "remove_from_split"] as const;
export const DESC_MAX = 120;
export const NOTE_MAX = 200;
export const D_OWED = "owes me";
export const D_IOWE = "i owe";
export const K_REMOVED = "removed";
export type Action = (typeof ACTIONS)[number];
export const MAX_ROWS_PER_ACTION = 50;
export const NAME_MAX = 60;
const CONTROL_CHARS = new RegExp("[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029]");
export const LOWERING_F_WARNING =
  "Instinct may already have mirrored the earlier payment to Income. This changes only the Splits row; fix Income/Transactions by hand if needed.";

export type Expected = { row: number } & Partial<Record<SplitsCol, unknown>>;
export type PlanRequest = { action: string; payload?: Record<string, unknown>; expected: Expected[] };
type Flags = { B?: boolean; E?: boolean; F?: boolean; G?: boolean; I?: boolean; K?: boolean };
/** rows: Splits rows by sheet row; txns: Transactions row → amount in paise (for "shares exceed the bill"). */
export type PlanCtx = { rows: Record<number | string, { v: unknown[]; f?: Flags }>; txns?: Record<number | string, number> };
export type PlanAppend = { values: unknown[]; write: unknown[] };
export type PlanCell = { sheet: string; row: number; col: string; before: unknown; after: unknown; write: unknown };
export type Plan = {
  action: string;
  cells: PlanCell[];
  verify: Array<{ row: number; col: string; expectPaise: number }>;
  warnings: Array<{ code: string; message: string }>;
  rows: Array<{ row: number | null; direction: "owed_to_me" | "i_owe"; mirror: boolean; F?: number }>;
  appends: PlanAppend[];
};
export type PlanFail = { ok: false; code: number; error: string; [k: string]: unknown };
export type PlanResult = { ok: true; plan: Plan } | PlanFail;

export function isIOweD(d: unknown): boolean {
  return normLower(d) === "i owe";
}

export function statusFor(fP: number, eP: number): "pending" | "partially paid" | "paid" {
  if (fP <= 0) return "pending";
  if (fP >= eP) return "paid";
  return "partially paid";
}

/** W1 name validation. */
export function sanitizeName(raw: unknown): { ok: true; name: string; cellValue: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "name_not_text" };
  const s = raw.replace(/\s+/g, " ").trim();
  if (CONTROL_CHARS.test(s)) return { ok: false, error: "name_control_chars" };
  const len = Array.from(s).length;
  if (len === 0) return { ok: false, error: "name_blank" };
  if (len > NAME_MAX) return { ok: false, error: "name_too_long" };
  return { ok: true, name: s, cellValue: /^[=+\-@]/.test(s) ? "'" + s : s };
}

export function sameCell(col: string, a: unknown, b: unknown): boolean {
  if (AMOUNT_COLS.has(col)) {
    const pa = toPaise(a), pb = toPaise(b);
    if (Number.isNaN(pa) || Number.isNaN(pb)) return normText(a) === normText(b);
    return pa === pb;
  }
  if (LOWER_COLS.has(col)) return normLower(a) === normLower(b);
  return normText(a) === normText(b);
}

export function isBlankRow(v: unknown[]): boolean {
  return v.every((x) => normText(x) === "");
}

function rowObject(v: unknown[]): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  SPLITS_COLS.forEach((c, i) => (o[c] = v[i] === undefined ? "" : v[i]));
  return o;
}

/** W3 — every planned cell must be Splits!B/F/G/K on an existing data row. */
export function validatePlanCells(cells: Array<Pick<PlanCell, "sheet" | "row" | "col">> | null | undefined, existingRows: Record<number | string, boolean>): string | null {
  if (!cells || !cells.length) return "empty_plan";
  for (const c of cells) {
    if (!c || c.sheet !== "Splits") return "forbidden_sheet";
    if (!EDITABLE_COLS.has(c.col)) return "forbidden_column";
    if (typeof c.row !== "number" || c.row % 1 !== 0 || c.row < 2) return "forbidden_row";
    if (!existingRows[c.row]) return "forbidden_row";
  }
  return null;
}

export function expectedMismatches(expected: Expected, currentValues: unknown[]): string[] {
  const cur = rowObject(currentValues);
  return SPLITS_COLS.filter((col) => Object.prototype.hasOwnProperty.call(expected, col) && !sameCell(col, expected[col], cur[col]));
}

function fail(code: number, error: string, extra?: Record<string, unknown>): PlanFail {
  return { ok: false, code, error, ...(extra ?? {}) };
}

/** Mirror of Code.gs planAction. Keep the two in lock-step (same vectors). */
export function planAction(req: PlanRequest, ctx: PlanCtx): PlanResult {
  if (!req || typeof req !== "object") return fail(400, "bad_request");
  if (!(ACTIONS as readonly string[]).includes(req.action)) return fail(400, "unknown_action");
  const exp = req.action === "add_split" ? [] : req.expected;
  if (!Array.isArray(exp) || (exp.length === 0 && req.action !== "add_split")) return fail(400, "expected_missing");
  if (exp.length > MAX_ROWS_PER_ACTION) return fail(422, "too_many_rows");
  if (req.action === "set_paid" && exp.length !== 1) return fail(400, "set_paid_one_row");
  const payload = (req.payload || {}) as { name?: unknown; paid?: unknown } & Record<string, unknown>;

  const seen: Record<number, boolean> = {};
  const conflicts: Array<Record<string, unknown>> = [];
  for (const e of exp) {
    if (!e || typeof e.row !== "number" || e.row % 1 !== 0 || e.row < 2) return fail(400, "bad_row");
    if (seen[e.row]) return fail(400, "duplicate_row");
    seen[e.row] = true;
    for (const r of REQUIRED_EXPECTED) if (!Object.prototype.hasOwnProperty.call(e, r)) return fail(400, "expected_incomplete");
    const cur = ctx.rows[e.row];
    if (!cur || isBlankRow(cur.v)) {
      conflicts.push({ row: e.row, missing: true });
      continue;
    }
    const bad = expectedMismatches(e, cur.v);
    if (bad.length) conflicts.push({ row: e.row, columns: bad, v: cur.v });
  }
  if (conflicts.length) return fail(409, "conflict", { conflicts });

  const cells: PlanCell[] = [];
  const verify: Plan["verify"] = [];
  const warnings: Plan["warnings"] = [];
  const rowsInfo: Plan["rows"] = [];
  const appends: PlanAppend[] = [];

  if (req.action === "set_name" || req.action === "merge_names") {
    const n = sanitizeName(payload.name);
    if (!n.ok) return fail(422, n.error);
    for (const e of exp) {
      const row = e.row, c = ctx.rows[row];
      if (c.f && c.f.B) return fail(422, "formula_cell", { row, col: "B" });
      if (req.action === "merge_names" && normText(c.v[1]) === "") return fail(422, "merge_needs_named_rows", { row });
      rowsInfo.push({ row, direction: isIOweD(c.v[3]) ? "i_owe" : "owed_to_me", mirror: false });
      if (normText(c.v[1]) === n.name) continue;
      cells.push({ sheet: "Splits", row, col: "B", before: c.v[1], after: n.name, write: n.cellValue });
    }
    if (!cells.length) return fail(422, "no_change");
  } else if (req.action === "add_split") {
    const bad = planAddSplit(payload, ctx, appends, rowsInfo);
    if (bad) return bad;
  } else if (req.action === "edit_split") {
    const bad = planEditSplit(payload, exp, ctx, cells, verify, rowsInfo);
    if (bad) return bad;
  } else if (req.action === "remove_from_split") {
    const bad = planRemove(exp, ctx, cells, verify, rowsInfo);
    if (bad) return bad;
  } else {
    const row2 = exp[0].row, cr = ctx.rows[row2], v = cr.v;
    if (typeof payload.paid !== "number" && typeof payload.paid !== "string") return fail(400, "paid_missing");
    if (typeof payload.paid === "string" && normText(payload.paid) === "") return fail(400, "paid_missing");
    const fNew = toPaise(payload.paid);
    if (Number.isNaN(fNew)) return fail(400, "paid_not_a_number");
    const eP = toPaise(v[4]), fOld = toPaise(v[5]);
    if (Number.isNaN(eP) || eP <= 0) return fail(422, "row_share_invalid");
    if (Number.isNaN(fOld)) return fail(422, "row_settled_invalid");
    if (fNew < 0) return fail(422, "paid_negative");
    if (fNew > eP) return fail(422, "paid_exceeds_share");
    if (fNew === fOld) return fail(422, "no_change");
    if (cr.f && cr.f.F) return fail(422, "formula_cell", { row: row2, col: "F" });
    if (cr.f && cr.f.K) return fail(422, "formula_cell", { row: row2, col: "K" });
    const iOwe = isIOweD(v[3]);
    const gNew = eP - fNew, kNew = statusFor(fNew, eP);
    cells.push({ sheet: "Splits", row: row2, col: "F", before: v[5], after: fromPaise(fNew), write: fromPaise(fNew) });
    if (cr.f && cr.f.G) {
      verify.push({ row: row2, col: "G", expectPaise: gNew });
    } else if (toPaise(v[6]) !== gNew || normText(v[6]) === "") {
      cells.push({ sheet: "Splits", row: row2, col: "G", before: v[6], after: fromPaise(gNew), write: fromPaise(gNew) });
    }
    if (normLower(v[10]) !== kNew) {
      cells.push({ sheet: "Splits", row: row2, col: "K", before: v[10], after: kNew, write: kNew });
    }
    if (fNew < fOld) warnings.push({ code: "lowering_f", message: LOWERING_F_WARNING });
    rowsInfo.push({ row: row2, direction: iOwe ? "i_owe" : "owed_to_me", mirror: !iOwe, F: fromPaise(fNew) });
  }

  const existing: Record<string, boolean> = {};
  for (const rk of Object.keys(ctx.rows)) if (!isBlankRow(ctx.rows[rk].v)) existing[rk] = true;
  if (cells.length || !appends.length) {
    const gate = validatePlanCells(cells, existing);
    if (gate) return fail(422, gate);
  }
  const gate2 = validateAppends(appends);
  if (gate2) return fail(422, gate2);

  return { ok: true, plan: { action: req.action, cells, verify, warnings, rows: rowsInfo, appends } };
}

/** Free text (description / note), mirror of Code.gs sanitizeText. */
export function sanitizeText(raw: unknown, max: number, optional: boolean, label: string): { ok: true; text: string; cellValue: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) raw = "";
  if (typeof raw !== "string") return { ok: false, error: label + "_not_text" };
  const s = raw.replace(/\s+/g, " ").trim();
  if (CONTROL_CHARS.test(s)) return { ok: false, error: label + "_control_chars" };
  const len = Array.from(s).length;
  if (len === 0 && !optional) return { ok: false, error: label + "_blank" };
  if (len > max) return { ok: false, error: label + "_too_long" };
  return { ok: true, text: s, cellValue: /^[=+\-@]/.test(s) ? "'" + s : s };
}

export function validateAppends(appends: Array<Pick<PlanAppend, "values">>): string | null {
  for (const a of appends) {
    const v = a && a.values;
    if (!v || v.length !== 11) return "bad_append";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v[0]))) return "append_date";
    if (v[3] !== D_OWED && v[3] !== D_IOWE) return "append_direction";
    const e = toPaise(v[4]);
    if (!(e > 0)) return "append_share";
    if (toPaise(v[5]) !== 0) return "append_settled";
    if (toPaise(v[6]) !== e) return "append_balance";
    if (v[10] !== "pending") return "append_status";
  }
  return null;
}

function billSharesP(ctx: PlanCtx, txnRow: number | string, overrides?: Record<string, number>): number {
  let t = 0;
  for (const rk of Object.keys(ctx.rows)) {
    const v = ctx.rows[rk].v;
    if (isBlankRow(v) || String(v[7]) !== String(txnRow) || normLower(v[10]) === K_REMOVED) continue;
    t += overrides && Object.prototype.hasOwnProperty.call(overrides, rk) ? overrides[rk] : toPaise(v[4]);
  }
  return t;
}

const has = (o: object | undefined, k: string | number) => !!o && Object.prototype.hasOwnProperty.call(o, k);

function planAddSplit(p: Record<string, unknown>, ctx: PlanCtx, appends: PlanAppend[], rowsInfo: Plan["rows"]): PlanFail | null {
  if (!p || typeof p !== "object") return fail(400, "bad_request");
  if (typeof p.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return fail(400, "bad_date");
  if (p.direction !== "owed_to_me" && p.direction !== "i_owe") return fail(400, "bad_direction");
  const desc = sanitizeText(p.description, DESC_MAX, false, "description");
  if (!desc.ok) return fail(422, desc.error);
  const payer = sanitizeName(p.paidBy);
  if (!payer.ok) return fail(422, "paid_by_" + payer.error);
  const people = p.people as Array<{ name?: unknown; share?: unknown; note?: unknown }> | undefined;
  if (!Array.isArray(people) || people.length === 0) return fail(400, "people_missing");
  if (people.length > MAX_ROWS_PER_ACTION) return fail(422, "too_many_rows");
  if (p.direction === "i_owe" && people.length !== 1) return fail(422, "i_owe_one_row");
  let txnRow: number | "" = "";
  if (p.txnRow !== undefined && p.txnRow !== null && p.txnRow !== "") {
    if (typeof p.txnRow !== "number" || p.txnRow % 1 !== 0 || p.txnRow < 2) return fail(400, "bad_txn_row");
    if (!has(ctx.txns, p.txnRow)) return fail(422, "txn_missing");
    txnRow = p.txnRow;
  }
  let addP = 0;
  for (let i = 0; i < people.length; i++) {
    const x = people[i] || {};
    const n = sanitizeName(x.name);
    if (!n.ok) return fail(422, n.error, { person: i });
    const sP = typeof x.share === "number" || typeof x.share === "string" ? toPaise(x.share) : NaN;
    if (Number.isNaN(sP) || sP <= 0) return fail(422, "share_invalid", { person: i });
    const note = sanitizeText(x.note, NOTE_MAX, true, "note");
    if (!note.ok) return fail(422, note.error, { person: i });
    addP += sP;
    const d = p.direction === "i_owe" ? D_IOWE : D_OWED;
    appends.push({
      values: [p.date, n.name, desc.text, d, fromPaise(sP), 0, fromPaise(sP), txnRow, note.text, payer.name, "pending"],
      write: [p.date, n.cellValue, desc.cellValue, d, fromPaise(sP), 0, fromPaise(sP), txnRow, note.cellValue, payer.cellValue, "pending"],
    });
    rowsInfo.push({ row: null, direction: p.direction === "i_owe" ? "i_owe" : "owed_to_me", mirror: false });
  }
  if (txnRow !== "" && billSharesP(ctx, txnRow) + addP > ctx.txns![txnRow]) return fail(422, "shares_exceed_bill");
  return null;
}

function planEditSplit(p: Record<string, unknown>, exp: Expected[], ctx: PlanCtx, cells: PlanCell[], verify: Plan["verify"], rowsInfo: Plan["rows"]): PlanFail | null {
  const changes = p && Array.isArray(p.changes) ? (p.changes as Array<{ row?: unknown; share?: unknown; note?: unknown } | null>) : null;
  if (!changes || changes.length !== exp.length) return fail(400, "changes_missing");
  const byRow: Record<string, { row?: unknown; share?: unknown; note?: unknown }> = {};
  const overrides: Record<string, number> = {};
  const links: Record<string, boolean> = {};
  for (const c of changes) if (c) byRow[String(c.row)] = c;
  for (const e of exp) {
    const row = e.row, c = ctx.rows[row], v = c.v, ch = byRow[String(row)];
    if (!ch) return fail(400, "changes_missing");
    if (normLower(v[10]) === K_REMOVED) return fail(422, "row_removed", { row });
    const eOld = toPaise(v[4]), f = toPaise(v[5]);
    if (Number.isNaN(eOld) || Number.isNaN(f)) return fail(422, "row_share_invalid", { row });
    const eNew = ch.share === undefined ? eOld : toPaise(ch.share);
    if (Number.isNaN(eNew) || eNew <= 0) return fail(422, "share_invalid", { row });
    if (eNew < f) return fail(422, "share_below_paid", { row });
    if (eNew !== eOld) {
      if (c.f && c.f.E) return fail(422, "formula_cell", { row, col: "E" });
      cells.push({ sheet: "Splits", row, col: "E", before: v[4], after: fromPaise(eNew), write: fromPaise(eNew) });
      const g = eNew - f;
      if (c.f && c.f.G) verify.push({ row, col: "G", expectPaise: g });
      else if (toPaise(v[6]) !== g) cells.push({ sheet: "Splits", row, col: "G", before: v[6], after: fromPaise(g), write: fromPaise(g) });
      const k = statusFor(f, eNew);
      if (normLower(v[10]) !== k) {
        if (c.f && c.f.K) return fail(422, "formula_cell", { row, col: "K" });
        cells.push({ sheet: "Splits", row, col: "K", before: v[10], after: k, write: k });
      }
      overrides[row] = eNew;
      if (normText(v[7]) !== "") links[normText(v[7])] = true;
    }
    if (ch.note !== undefined) {
      const note = sanitizeText(ch.note, NOTE_MAX, true, "note");
      if (!note.ok) return fail(422, note.error, { row });
      if (normText(v[8]) !== note.text) {
        if (c.f && c.f.I) return fail(422, "formula_cell", { row, col: "I" });
        cells.push({ sheet: "Splits", row, col: "I", before: v[8], after: note.text, write: note.cellValue });
      }
    }
    rowsInfo.push({ row, direction: isIOweD(v[3]) ? "i_owe" : "owed_to_me", mirror: false });
  }
  for (const t of Object.keys(links)) {
    if (has(ctx.txns, t) && billSharesP(ctx, t, overrides) > ctx.txns![t]) return fail(422, "shares_exceed_bill");
  }
  if (!cells.length && !verify.length) return fail(422, "no_change");
  return null;
}

function planRemove(exp: Expected[], ctx: PlanCtx, cells: PlanCell[], verify: Plan["verify"], rowsInfo: Plan["rows"]): PlanFail | null {
  for (const e of exp) {
    const row = e.row, c = ctx.rows[row], v = c.v;
    if (normLower(v[10]) === K_REMOVED) return fail(422, "no_change", { row });
    if (toPaise(v[5]) !== 0) return fail(422, "has_payments", { row });
    if (c.f && (c.f.E || c.f.K || c.f.I)) return fail(422, "formula_cell", { row });
    const old = normText(v[8]);
    const note = sanitizeText(("removed from split (share was " + normText(v[4]) + ")" + (old ? " · " + old : "")).slice(0, NOTE_MAX), NOTE_MAX, true, "note") as { ok: true; text: string; cellValue: string };
    cells.push({ sheet: "Splits", row, col: "E", before: v[4], after: 0, write: 0 });
    if (c.f && c.f.G) verify.push({ row, col: "G", expectPaise: 0 });
    else cells.push({ sheet: "Splits", row, col: "G", before: v[6], after: 0, write: 0 });
    cells.push({ sheet: "Splits", row, col: "K", before: v[10], after: K_REMOVED, write: K_REMOVED });
    cells.push({ sheet: "Splits", row, col: "I", before: v[8], after: note.text, write: note.cellValue });
    rowsInfo.push({ row, direction: isIOweD(v[3]) ? "i_owe" : "owed_to_me", mirror: false });
  }
  return null;
}

/* ------------------------------------------------------------------ Helpers for the API/UI */

/** The `expected` snapshot for a row: all of A–K exactly as freshly read (server derives it, W12). */
export function expectedFor(s: Pick<SplitRow, "row" | "v">): Expected {
  const e: Expected = { row: s.row };
  SPLITS_COLS.forEach((c, i) => (e[c] = s.v[i] === undefined ? "" : s.v[i]));
  return e;
}

/** Planner context built from parsed Splits rows (for previews). */
export function ctxFromSplits(splits: Array<Pick<SplitRow, "row" | "v" | "formula">>, txns?: Array<{ row: number; amountP: number }>): PlanCtx {
  const rows: PlanCtx["rows"] = {};
  for (const s of splits) rows[s.row] = { v: s.v, f: s.formula };
  const t: Record<number, number> = {};
  for (const x of txns ?? []) if (x.amountP > 0) t[x.row] = x.amountP;
  return { rows, txns: t };
}

/** Wording under a payment preview (W7). */
export function directionLine(direction: "owed_to_me" | "i_owe"): string {
  return direction === "owed_to_me"
    ? "Instinct will mirror this to Income and the transaction within about 30 minutes."
    : "Only this Splits row changes. Instinct will pick it up within about 30 minutes.";
}

/** Public view of a plan (drops the internal `write` field), same shape as Code.gs publicPlan. */
export function publicPlan(plan: Plan) {
  return {
    action: plan.action,
    cells: plan.cells.map((c) => ({ row: c.row, col: c.col, before: c.before === null || c.before === undefined ? "" : c.before, after: c.after })),
    verify: plan.verify.map((x) => ({ row: x.row, col: x.col, expect: fromPaise(x.expectPaise) })),
    warnings: plan.warnings,
    rows: plan.rows,
    appends: (plan.appends || []).map((a) => ({ values: a.values })),
  };
}
export type PublicPlan = ReturnType<typeof publicPlan>;
