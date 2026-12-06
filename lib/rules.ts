/**
 * Cross-row reading rules (spec §6): consumption (4), outstanding (5), linking + recovery cross-checks
 * with sync grace (13), "i owe" not in consumption (11), per-person net and possible same person (15).
 * All pure; "now" is passed in.
 */
import type { ISODate } from "./dates";
import type { DataIssue, Model, SplitRow, Txn } from "./model";
import { casingScore, nameKey, normText } from "./text";

/* ------------------------------------------------------------------ Rule 4 / 5 */

export function inPeriod(d: ISODate | null, start: ISODate, end: ISODate): boolean {
  return !!d && d >= start && d <= end;
}

/** Rule 4: consumption = Σ mine (excluded rows already carry mine = 0). Optional period filter. */
export function consumptionP(txns: Txn[], period?: { start: ISODate; end: ISODate }): number {
  let t = 0;
  for (const x of txns) if (!period || inPeriod(x.date, period.start, period.end)) t += x.mineP;
  return t;
}

/**
 * Refunds (Income type "refund") reduce consumption (owner decision). A refund matched to an excluded
 * transaction (brother's / transfer) is ignored, since that spend was never counted.
 */
export function refundsP(model: Pick<Model, "refunds" | "txns">, period?: { start: ISODate; end: ISODate }): number {
  const excluded = new Set(model.txns.filter((t) => t.excluded).map((t) => t.row));
  let t = 0;
  for (const r of model.refunds) {
    if (r.txnRow !== null && excluded.has(r.txnRow)) continue;
    if (period && !inPeriod(r.date, period.start, period.end)) continue;
    t += r.amountP;
  }
  return t;
}

/** Consumption net of refunds. */
export function netConsumptionP(model: Pick<Model, "refunds" | "txns">, period?: { start: ISODate; end: ISODate }): number {
  return consumptionP(model.txns, period) - refundsP(model, period);
}

/** Rule 2: brother's orders sum (muted stat). */
export function brothersP(txns: Txn[], period?: { start: ISODate; end: ISODate }): number {
  let t = 0;
  for (const x of txns) if (x.excluded === "brother" && (!period || inPeriod(x.date, period.start, period.end))) t += x.amountP;
  return t;
}

/** Rule 5: headline totals from Splits G floored at 0. Never netted into one number. */
export function outstanding(splits: SplitRow[]): { owedToMeP: number; iOweP: number; owedToMeCount: number; iOweCount: number; owedSettledP: number; unnamedCount: number } {
  let owedToMeP = 0, iOweP = 0, owedToMeCount = 0, iOweCount = 0, owedSettledP = 0, unnamedCount = 0;
  for (const s of splits) {
    if (s.unnamed) unnamedCount++;
    if (s.direction === "owed_to_me") {
      owedToMeP += s.outstandingP;
      owedSettledP += s.settledP;
      if (s.outstandingP > 0) owedToMeCount++;
    } else {
      iOweP += s.outstandingP;
      if (s.outstandingP > 0) iOweCount++;
    }
  }
  return { owedToMeP, iOweP, owedToMeCount, iOweCount, owedSettledP, unnamedCount };
}

/** Rule 11: "i owe" shares are not in consumption in V1; Overview shows their sum as an info line. */
export function iOweSharesNotIncludedP(splits: SplitRow[], period?: { start: ISODate; end: ISODate }): number {
  let t = 0;
  for (const s of splits) {
    if (s.direction !== "i_owe") continue;
    if (period && s.date && !inPeriod(s.date, period.start, period.end)) continue;
    t += s.shareP;
  }
  return t;
}

/* ------------------------------------------------------------------ Linking */

/**
 * Splits row → Transactions row. Primary: column H holds the Transactions sheet row number (ASSUMED
 * layout, see layout.ts) and that row is a split (H = "Y"). Fallback: a unique split transaction with
 * the same date whose merchant appears in the row's description. "i owe" rows are never linked.
 */
export function linkSplits(model: Model): Map<number, Txn> {
  const byRow = new Map(model.txns.map((t) => [t.row, t]));
  const links = new Map<number, Txn>();
  for (const s of model.splits) {
    if (s.direction !== "owed_to_me") continue;
    const direct = s.linkRow !== null ? byRow.get(s.linkRow) : undefined;
    if (direct && direct.isSplit) {
      links.set(s.row, direct);
      continue;
    }
    if (!s.date) continue;
    const desc = s.description.toLowerCase();
    const cands = model.txns.filter((t) => t.isSplit && t.date === s.date && t.merchant && desc.includes(t.merchant.toLowerCase()));
    if (cands.length === 1) links.set(s.row, cands[0]);
  }
  return links;
}

/* ------------------------------------------------------------------ Rule 13 */

export type SyncState = "ok" | "syncing" | "out_of_sync";

export type RecoveryCheck = {
  /** Per Splits row (owed-to-me, linked) → state. Rows not in the map are exempt or unlinked. */
  rowState: Map<number, SyncState>;
  /** Per Transactions row with a mismatch. */
  txnChecks: Array<{ txnRow: number; splitRows: number[]; splitsSettledP: number; recoveredP: number; splitsBalanceP: number; txnBalanceP: number; state: Exclude<SyncState, "ok"> }>;
  issues: DataIssue[];
};

/**
 * Rule 13 (owed-to-me rows only): Σ F of the linked Splits rows vs Transactions L, and Σ G vs K − L.
 * Mismatch > 1 paisa is "syncing" if a pendingMirror entry for one of those rows is younger than the
 * grace window, else "out_of_sync" (Data quality). Also flags unlinked owed-to-me rows and split
 * transactions with no Splits rows.
 */
export function recoveryCheck(model: Model, now: Date, graceMinutes: number): RecoveryCheck {
  const links = linkSplits(model);
  const groups = new Map<number, SplitRow[]>();
  const issues: DataIssue[] = [];
  for (const s of model.splits) {
    if (s.direction !== "owed_to_me") continue;
    const t = links.get(s.row);
    if (!t) {
      issues.push({ kind: "unlinked_split", tab: "Splits", row: s.row, message: "Owed-to-me row with no linkable transaction", amountP: s.outstandingP });
      continue;
    }
    const g = groups.get(t.row) ?? [];
    g.push(s);
    groups.set(t.row, g);
  }
  const graceMs = graceMinutes * 60000;
  const freshMirror = new Set(
    model.pendingMirror.filter((m) => {
      const at = Date.parse(m.at);
      return Number.isFinite(at) && now.getTime() - at >= -60000 && now.getTime() - at < graceMs;
    }).map((m) => m.row),
  );
  const rowState = new Map<number, SyncState>();
  const txnChecks: RecoveryCheck["txnChecks"] = [];
  const byRow = new Map(model.txns.map((t) => [t.row, t]));
  for (const [txnRow, rows] of groups) {
    const t = byRow.get(txnRow)!;
    const splitsSettledP = rows.reduce((a, s) => a + s.settledP, 0);
    const splitsBalanceP = rows.reduce((a, s) => a + s.balanceP, 0);
    const txnBalanceP = t.recoverableP - t.recoveredP;
    const mismatch = Math.abs(splitsSettledP - t.recoveredP) > 1 || Math.abs(splitsBalanceP - txnBalanceP) > 1;
    let state: SyncState = "ok";
    if (mismatch) state = rows.some((s) => freshMirror.has(s.row)) ? "syncing" : "out_of_sync";
    for (const s of rows) rowState.set(s.row, state);
    if (state !== "ok") {
      txnChecks.push({ txnRow, splitRows: rows.map((s) => s.row), splitsSettledP, recoveredP: t.recoveredP, splitsBalanceP, txnBalanceP, state });
    }
    if (state === "out_of_sync") {
      issues.push({
        kind: "out_of_sync",
        tab: "Transactions",
        row: txnRow,
        message: `Recovery out of sync: Splits settled ${splitsSettledP / 100} vs recovered (L) ${t.recoveredP / 100}`,
        amountP: Math.abs(splitsSettledP - t.recoveredP),
      });
    }
  }
  for (const t of model.txns) {
    if (t.isSplit && !t.excluded && !groups.has(t.row)) {
      issues.push({ kind: "split_without_rows", tab: "Transactions", row: t.row, message: "Split transaction with no Splits rows", amountP: t.recoverableP });
    }
  }
  return { rowState, txnChecks, issues };
}

/* ------------------------------------------------------------------ Rule 15 */

export type PersonBalance = {
  key: string;
  name: string;
  theyOweMeP: number;
  iOweThemP: number;
  /** they owe me − I owe them (positive = they owe me). */
  netP: number;
  rows: number[];
};

/** Most frequent casing; ties → better capitalised, then most recent row date, then latest sheet row. */
function displayName(variants: Array<{ name: string; date: string; row: number }>): string {
  const counts = new Map<string, { n: number; date: string; row: number }>();
  for (const v of variants) {
    const c = counts.get(v.name) ?? { n: 0, date: "", row: 0 };
    c.n++;
    if (v.date > c.date || (v.date === c.date && v.row > c.row)) {
      c.date = v.date;
      c.row = v.row;
    }
    counts.set(v.name, c);
  }
  return [...counts.entries()].sort((a, b) => b[1].n - a[1].n || casingScore(b[0]) - casingScore(a[0]) || b[1].date.localeCompare(a[1].date) || b[1].row - a[1].row)[0][0];
}

/**
 * Per-person net, both directions. Names differing only by case/space/diacritics merge (same key).
 * Unnamed rows are returned separately. Sorted by |net| desc, then name. No grand-total net exists.
 */
export function personBalances(splits: SplitRow[]): { people: PersonBalance[]; unnamed: { theyOweMeP: number; iOweThemP: number; rows: number[] } } {
  const map = new Map<string, { b: PersonBalance; names: Array<{ name: string; date: string; row: number }> }>();
  const unnamed = { theyOweMeP: 0, iOweThemP: 0, rows: [] as number[] };
  for (const s of splits) {
    if (!s.personKey) {
      if (s.direction === "owed_to_me") unnamed.theyOweMeP += s.outstandingP;
      else unnamed.iOweThemP += s.outstandingP;
      unnamed.rows.push(s.row);
      continue;
    }
    const e = map.get(s.personKey) ?? { b: { key: s.personKey, name: "", theyOweMeP: 0, iOweThemP: 0, netP: 0, rows: [] }, names: [] };
    if (s.direction === "owed_to_me") e.b.theyOweMeP += s.outstandingP;
    else e.b.iOweThemP += s.outstandingP;
    e.b.rows.push(s.row);
    e.names.push({ name: s.personName, date: s.date ?? "", row: s.row });
    map.set(s.personKey, e);
  }
  const people = [...map.values()].map(({ b, names }) => ({ ...b, name: displayName(names), netP: b.theyOweMeP - b.iOweThemP }));
  people.sort((a, b) => Math.abs(b.netP) - Math.abs(a.netP) || a.name.localeCompare(b.name));
  return { people, unnamed };
}

/** Is `short` a first-name / word-prefix of `long`? ("arjun" vs "arjun kumar"; "arj" does not count.) */
export function isNamePrefix(short: string, long: string): boolean {
  if (!short || short === long || short.length >= long.length) return false;
  return long.startsWith(short + " ");
}

export type SamePersonCandidate = { a: PersonBalance; b: PersonBalance; canonical: string; mergedNetP: number; pairKey: string };

/** Stable key for a "Not the same" dismissal (remembered in the browser only). */
export function pairKey(k1: string, k2: string): string {
  return [k1, k2].sort().join("|");
}

/**
 * Rule 15 near-duplicates ("arjun" / "Arjun Kumar"): reported, never auto-merged. Canonical = the
 * longer (fuller) name. `dismissed` holds pairKeys the user marked "Not the same".
 */
export function possibleSamePeople(people: PersonBalance[], dismissed: Set<string> = new Set()): SamePersonCandidate[] {
  const out: SamePersonCandidate[] = [];
  for (const a of people) {
    for (const b of people) {
      if (!isNamePrefix(a.key, b.key)) continue;
      const pk = pairKey(a.key, b.key);
      if (dismissed.has(pk)) continue;
      out.push({ a, b, canonical: b.name, mergedNetP: a.netP + b.netP, pairKey: pk });
    }
  }
  return out;
}

/** Rule 15 + W1: J spellings that differ from the person's display name (the app never edits J). */
export function jVariantIssues(splits: SplitRow[], people: PersonBalance[]): DataIssue[] {
  const byKey = new Map(people.map((p) => [p.key, p.name]));
  const out: DataIssue[] = [];
  for (const s of splits) {
    if (s.direction !== "i_owe" || !s.paidBy) continue;
    const canonical = byKey.get(nameKey(s.paidBy));
    if (canonical && normText(s.paidBy) !== canonical) {
      out.push({ kind: "j_variant", tab: "Splits", row: s.row, message: `Paid-by (J) "${s.paidBy}" differs from "${canonical}": fix J in the sheet or tell Instinct` });
    }
  }
  return out;
}
