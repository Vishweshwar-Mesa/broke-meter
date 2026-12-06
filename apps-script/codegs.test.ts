/**
 * Runs apps-script/Code.gs in Node (vm) against an in-memory fake Google environment.
 * End-to-end doPost/doGet tests. The shared JSON write vectors (planner parity with lib/planner.ts)
 * live in lib/planner.vectors.test.ts.
 * All data here is synthetic.
 */
import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const SRC = fs.readFileSync(path.join(__dirname, "Code.gs"), "utf8");

type Cell = string | number | Date;
type FormulaFn = (rowValues: Cell[]) => Cell;

class FakeSheet {
  values: Cell[][]; // includes header row at index 0
  formulas: Record<string, { text: string; fn: FormulaFn }> = {};
  tamper: ((row: number, col: number, v: Cell) => Cell) | null = null;
  setCalls: Array<[number, number, Cell]> = [];
  constructor(values: Cell[][]) {
    this.values = values.map((r) => [...r]);
  }
  private recalc() {
    for (const k of Object.keys(this.formulas)) {
      const [r, c] = k.split(",").map(Number);
      this.values[r - 1][c - 1] = this.formulas[k].fn(this.values[r - 1]);
    }
  }
  appendCalls: Cell[][] = [];
  getLastRow() {
    return this.values.length;
  }
  appendRow(v: Cell[]) {
    this.appendCalls.push(v);
    let row = v.map((x) => (typeof x === "string" && x.startsWith("'") ? x.slice(1) : x));
    if (this.tamper) row = row.map((x, i) => this.tamper!(this.values.length + 1, i + 1, x));
    this.values.push(row);
  }
  deleteRow(r: number) {
    this.values.splice(r - 1, 1);
  }
  getDataRange() {
    return this.getRange(1, 1, this.values.length, this.values[0]?.length ?? 0);
  }
  getRange(row: number, col: number, nr = 1, nc = 1) {
    const self = this; // eslint-disable-line @typescript-eslint/no-this-alias
    self.recalc();
    const block = (fn: (r: number, c: number) => Cell | string) =>
      Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => fn(row + i, col + j)));
    return {
      getValues: () => block((r, c) => self.values[r - 1]?.[c - 1] ?? ""),
      getFormulas: () => block((r, c) => self.formulas[`${r},${c}`]?.text ?? ""),
      getValue: () => {
        self.recalc();
        return self.values[row - 1]?.[col - 1] ?? "";
      },
      getFormula: () => self.formulas[`${row},${col}`]?.text ?? "",
      setValue: (v: Cell) => {
        self.setCalls.push([row, col, v]);
        let stored: Cell = typeof v === "string" && v.startsWith("'") ? v.slice(1) : v;
        if (self.tamper) stored = self.tamper(row, col, stored);
        self.values[row - 1][col - 1] = stored;
      },
    };
  }
}

function makeEnv(sheets: Record<string, FakeSheet>, props: Record<string, string>) {
  const cache = new Map<string, string>();
  const logs: string[] = [];
  const ctx: Record<string, unknown> = {
    console: { log: (s: string) => logs.push(s), warn: () => {}, error: (s: string) => logs.push(s) },
    Utilities: {
      formatDate: (d: Date) => {
        // Asia/Kolkata = UTC+5:30, no DST.
        const t = new Date(d.getTime() + 330 * 60000);
        return t.toISOString().slice(0, 10);
      },
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({ getSheetByName: (n: string) => sheets[n] ?? null }),
      flush: () => {},
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => (k in props ? props[k] : null),
        setProperty: (k: string, v: string) => {
          props[k] = v;
        },
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    CacheService: {
      getScriptCache: () => ({ get: (k: string) => cache.get(k) ?? null, put: (k: string, v: string) => cache.set(k, v) }),
    },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (s: string) => ({ setMimeType: () => ({ body: s }) }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const g = ctx as Record<string, (...a: unknown[]) => unknown>;
  const get = (params: Record<string, string>) => JSON.parse((g.doGet({ parameter: params }) as { body: string }).body);
  const post = (body: unknown) =>
    JSON.parse((g.doPost({ postData: { contents: JSON.stringify(body) } }) as { body: string }).body);
  return { g, get, post, props, logs, cache };
}

const HEADER = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"];
// Synthetic Splits rows: row 2 owed-to-me pending, row 3 "i owe" partial, row 4 unnamed, row 5 formula G.
function splitsSheet() {
  const s = new FakeSheet([
    HEADER,
    ["S1", "Test Person A", "Dinner", "owed to me", 600, 0, 600, "", "", "Vishu", "pending"],
    ["S2", "Test Person B", "Cab", "I Owe ", "1,000", 400, 600, "", "", "Test Person B", "partially paid"],
    ["S3", "", "Groceries", "", 250.5, 0, 250.5, "", "", "Vishu", "pending"],
    ["S4", "Test Person C", "Movie", "", 300, 100, 200, "", "", "Vishu", "Partially Paid"],
  ]);
  s.formulas["5,7"] = { text: "=E5-F5", fn: (r) => Number(r[4]) - Number(r[5]) };
  return s;
}

function expectedFor(sheet: FakeSheet, row: number) {
  const v = sheet.values[row - 1];
  return { row, B: v[1], D: v[3], E: v[4], F: v[5], G: v[6], K: v[10] };
}

const TOKENS = { API_TOKEN: "read-token-123", WRITE_TOKEN: "write-token-456" };

describe("Code.gs pure helpers", () => {
  const { g } = makeEnv({}, {});
  it("parses amounts tolerantly into paise", () => {
    expect(g.toPaise("₹1,23,456.78")).toBe(12345678);
    expect(g.toPaise("INR 5,028.75")).toBe(502875);
    expect(g.toPaise("")).toBe(0);
    expect(g.toPaise(1.005)).toBe(101);
    expect(g.toPaise(-2.5)).toBe(-250);
    expect(Number.isNaN(g.toPaise("abc"))).toBe(true);
  });
  it("detects direction and status", () => {
    expect(g.isIOwe("I Owe ")).toBe(true);
    expect(g.isIOwe("")).toBe(false);
    expect(g.statusFor(0, 100)).toBe("pending");
    expect(g.statusFor(50, 100)).toBe("partially paid");
    expect(g.statusFor(100, 100)).toBe("paid");
  });
  it("validates names (W1)", () => {
    expect(g.sanitizeName("  Test   Person ")).toMatchObject({ ok: true, name: "Test Person", cellValue: "Test Person" });
    expect(g.sanitizeName("=HYPERLINK(1)")).toMatchObject({ ok: true, cellValue: "'=HYPERLINK(1)" });
    expect(g.sanitizeName("   ")).toMatchObject({ ok: false, error: "name_blank" });
    expect(g.sanitizeName("x".repeat(61))).toMatchObject({ ok: false, error: "name_too_long" });
    expect(g.sanitizeName("a\u0007b")).toMatchObject({ ok: false, error: "name_control_chars" });
  });
  it("W3 gate: existing rows only Splits B/E/F/G/I/K; never A/C/D/H/J or another tab", () => {
    const ok = { 2: true };
    for (const col of ["B", "E", "F", "G", "I", "K"]) expect(g.validatePlanCells([{ sheet: "Splits", row: 2, col }], ok)).toBeNull();
    for (const col of ["A", "C", "D", "H", "J"]) {
      expect(g.validatePlanCells([{ sheet: "Splits", row: 2, col }], ok)).toBe("forbidden_column");
    }
    expect(g.validatePlanCells([{ sheet: "Transactions", row: 2, col: "B" }], ok)).toBe("forbidden_sheet");
    expect(g.validatePlanCells([{ sheet: "Income", row: 2, col: "B" }], ok)).toBe("forbidden_sheet");
    expect(g.validatePlanCells([{ sheet: "Splits", row: 9, col: "B" }], ok)).toBe("forbidden_row");
    expect(g.validatePlanCells([{ sheet: "Splits", row: 1, col: "B" }], ok)).toBe("forbidden_row");
  });
});

describe("doGet", () => {
  it("rejects a wrong token and returns the documented shape", () => {
    const tx = new FakeSheet([
      ["h"],
      [new Date("2026-11-01T20:00:00Z"), "1,200", " Test Cafe ", "food (dining out)", "", "", "", "N", "", "", "", "", "", "", ""],
      Array(15).fill(""),
    ]);
    const { get } = makeEnv({ Transactions: tx, Splits: splitsSheet() }, { ...TOKENS });
    expect(get({ token: "nope" })).toEqual({ error: "unauthorized" });
    const r = get({ token: TOKENS.API_TOKEN });
    expect(r.ok).toBe(true);
    expect(r.writesEnabled).toBe(false);
    expect(r.transactions).toHaveLength(1); // blank row skipped
    expect(r.transactions[0].v[0]).toBe("2026-11-02"); // IST date, no UTC shift
    expect(r.transactions[0].v[2]).toBe("Test Cafe");
    expect(r.incomeMissing).toBe(true);
    expect(r.splits[3]).toMatchObject({ row: 5, f: { B: false, F: false, G: true, K: false } });
  });
});

describe("doPost", () => {
  let sheet: FakeSheet;
  let env: ReturnType<typeof makeEnv>;
  beforeEach(() => {
    sheet = splitsSheet();
    env = makeEnv({ Splits: sheet }, { ...TOKENS, WRITES_ENABLED: "true" });
  });
  const base = (over: Record<string, unknown>) => ({
    token: TOKENS.WRITE_TOKEN,
    dryRun: false,
    idempotencyKey: "11111111-aaaa-bbbb-cccc-000000000001",
    ...over,
  });

  it("refuses without WRITE_TOKEN, with API_TOKEN, or with writes off", () => {
    const req = base({ action: "set_paid", expected: [expectedFor(sheet, 2)], payload: { paid: 600 } });
    expect(env.post({ ...req, token: "" }).error).toBe("unauthorized");
    expect(env.post({ ...req, token: TOKENS.API_TOKEN }).error).toBe("unauthorized");
    env.props.WRITES_ENABLED = "false";
    expect(env.post(req).error).toBe("writes_disabled");
    expect(sheet.setCalls).toHaveLength(0);
  });

  it("dry run returns a plan and writes nothing", () => {
    const r = env.post(base({ dryRun: true, action: "set_paid", expected: [expectedFor(sheet, 2)], payload: { paid: 250 } }));
    expect(r.ok).toBe(true);
    expect(r.plan.cells.map((c: { col: string }) => c.col)).toEqual(["F", "G", "K"]);
    expect(sheet.setCalls).toHaveLength(0);
  });

  it("marks paid on an owed-to-me row, records pendingMirror, audits, and replays idempotently", () => {
    const req = base({ action: "set_paid", expected: [expectedFor(sheet, 2)], payload: { paid: 600 } });
    const r = env.post(req);
    expect(r.ok).toBe(true);
    expect(sheet.values[1].slice(5, 7)).toEqual([600, 0]);
    expect(sheet.values[1][10]).toBe("paid");
    expect(JSON.parse(env.props.PENDING_MIRROR)).toHaveLength(1);
    expect(JSON.parse(env.props.AUDIT)[0].result).toBe("applied");
    const calls = sheet.setCalls.length;
    const again = env.post(req);
    expect(again.replayed).toBe(true);
    expect(sheet.setCalls).toHaveLength(calls);
  });

  it("partial payment on an 'i owe' row does not record pendingMirror", () => {
    const r = env.post(base({ action: "set_paid", expected: [expectedFor(sheet, 3)], payload: { paid: "700" } }));
    expect(r.ok).toBe(true);
    expect(sheet.values[2].slice(5, 7)).toEqual([700, 300]);
    expect(env.props.PENDING_MIRROR).toBeUndefined();
  });

  it("rejects F' > E, F' < 0 and no-op", () => {
    const e = [expectedFor(sheet, 2)];
    expect(env.post(base({ action: "set_paid", expected: e, payload: { paid: 600.01 } })).error).toBe("paid_exceeds_share");
    expect(env.post(base({ action: "set_paid", expected: e, payload: { paid: -1 } })).error).toBe("paid_negative");
    expect(env.post(base({ action: "set_paid", expected: e, payload: { paid: 0 } })).error).toBe("no_change");
    expect(sheet.setCalls).toHaveLength(0);
  });

  it("lowering F is allowed with a warning", () => {
    const r = env.post(base({ dryRun: true, action: "set_paid", expected: [expectedFor(sheet, 3)], payload: { paid: 0 } }));
    expect(r.plan.warnings[0].code).toBe("lowering_f");
  });

  it("formula G is never written, but its result is verified", () => {
    const r = env.post(base({ action: "set_paid", expected: [expectedFor(sheet, 5)], payload: { paid: 300 } }));
    expect(r.ok).toBe(true);
    expect(sheet.setCalls.some(([, c]) => c === 7)).toBe(false);
    expect(sheet.values[4][6]).toBe(0);
    expect(sheet.values[4][10]).toBe("paid");
  });

  it("stale expected (changed D or E) → 409, nothing written", () => {
    const stale = { ...expectedFor(sheet, 2), E: 500 };
    const r = env.post(base({ action: "set_paid", expected: [stale], payload: { paid: 100 } }));
    expect(r.code).toBe(409);
    const staleD = { ...expectedFor(sheet, 2), D: "i owe" };
    expect(env.post(base({ action: "set_paid", expected: [staleD], payload: { paid: 100 } })).code).toBe(409);
    expect(sheet.setCalls).toHaveLength(0);
  });

  it("names a row with formula-leading text escaped, and never touches J", () => {
    const r = env.post(base({ action: "set_name", expected: [expectedFor(sheet, 4)], payload: { name: "+Test Person D" } }));
    expect(r.ok).toBe(true);
    expect(sheet.setCalls).toEqual([[4, 2, "'+Test Person D"]]);
    expect(sheet.values[3][9]).toBe("Vishu");
  });

  it("merge is all-or-nothing when one expected row is stale", () => {
    const e = [expectedFor(sheet, 2), { ...expectedFor(sheet, 5), B: "Someone Else" }];
    const r = env.post(base({ action: "merge_names", expected: e, payload: { name: "Canonical" } }));
    expect(r.code).toBe(409);
    expect(sheet.setCalls).toHaveLength(0);
  });

  it("merge caps at 50 rows", () => {
    const e = Array.from({ length: 51 }, (_, i) => ({ row: i + 2, B: "x", D: "", E: 1, F: 0, G: 1, K: "pending" }));
    expect(env.post(base({ action: "merge_names", expected: e, payload: { name: "X" } })).error).toBe("too_many_rows");
  });

  it("add_split appends verified rows; refuses shares beyond the bill (read from Transactions)", () => {
    const tx = new FakeSheet([["A", "B"], ["2026-10-01", 1800], ["2026-10-02", 50]]);
    env = makeEnv({ Splits: sheet, Transactions: tx }, { ...TOKENS, WRITES_ENABLED: "true" });
    const add = (people: unknown[], key: string) =>
      env.post(base({ action: "add_split", idempotencyKey: key, payload: { date: "2026-11-16", description: "Booth", direction: "owed_to_me", paidBy: "Vishu", txnRow: 2, people } }));
    const before = sheet.values.length;
    const ok = add([{ name: "Test X", share: 300 }, { name: "Test Y", share: "200.50", note: "2 strips" }], "22222222-aaaa-bbbb-cccc-000000000001");
    expect(ok.ok).toBe(true);
    expect(sheet.values.length).toBe(before + 2);
    expect(sheet.values.at(-1)).toEqual(["2026-11-16", "Test Y", "Booth", "owes me", 200.5, 0, 200.5, 2, "2 strips", "Vishu", "pending"]);
    expect(ok.rows.map((r: { row: number }) => r.row)).toEqual([before + 1, before + 2]);
    // Bill (Transactions row 2) is ₹1,800; nothing linked yet in the fake Splits, so ₹1,300 more would exceed it.
    expect(add([{ name: "Test Z", share: 1300 }], "22222222-aaaa-bbbb-cccc-000000000002").error).toBe("shares_exceed_bill");
    expect(sheet.values.length).toBe(before + 2);
  });

  it("a failed read-back on an added row deletes only that request's rows and pauses writes", () => {
    const tx = new FakeSheet([["A", "B"], ["2026-10-01", 1800]]);
    env = makeEnv({ Splits: sheet, Transactions: tx }, { ...TOKENS, WRITES_ENABLED: "true" });
    const before = sheet.values.map((r) => r.slice());
    sheet.tamper = (_r, c, v) => (c === 5 ? 1 : v); // E silently changed on the way in
    const r = env.post(base({ action: "add_split", payload: { date: "2026-11-16", description: "Booth", direction: "owed_to_me", paidBy: "Vishu", people: [{ name: "Test X", share: 300 }] } }));
    sheet.tamper = null;
    expect(r.error).toBe("readback_failed");
    expect(env.props.WRITES_ENABLED).toBe("false");
    // The row is provably ours (date, name, description, direction, paid by all match), so it is removed.
    expect(r.rolledBack).toBe(true);
    expect(sheet.values).toEqual(before);
  });

  it("rollback never deletes a row someone else appended at the same moment", () => {
    const tx = new FakeSheet([["A", "B"], ["2026-10-01", 1800]]);
    env = makeEnv({ Splits: sheet, Transactions: tx }, { ...TOKENS, WRITES_ENABLED: "true" });
    const realAppend = sheet.appendRow.bind(sheet);
    // Instinct appends its own row right after ours, so getLastRow() points at Instinct's row.
    sheet.appendRow = (v) => {
      realAppend(v);
      sheet.values.push(["2026-11-16", "Someone", "Instinct bill", "owes me", 50, 0, 50, "", "", "Vishu", "pending"]);
    };
    const r = env.post(base({ action: "add_split", payload: { date: "2026-11-16", description: "Booth", direction: "owed_to_me", paidBy: "Vishu", people: [{ name: "Test X", share: 300 }] } }));
    expect(r.error).toBe("readback_failed");
    expect(r.rolledBack).toBe(false); // flagged for a human instead of guessing
    expect(sheet.values.some((v) => v[2] === "Instinct bill")).toBe(true);
  });

  it("remove_from_split and edit_split go through the same checks", () => {
    const tx = new FakeSheet([["A", "B"]]);
    env = makeEnv({ Splits: sheet, Transactions: tx }, { ...TOKENS, WRITES_ENABLED: "true" });
    const rm = env.post(base({ action: "remove_from_split", expected: [expectedFor(sheet, 2)], payload: {} }));
    expect(rm.ok).toBe(true);
    expect(sheet.values[1].slice(4, 7)).toEqual([0, 0, 0]);
    expect(sheet.values[1][10]).toBe("removed");
    expect(String(sheet.values[1][8])).toMatch(/^removed from split \(share was 600\)/);
    const ed = env.post(base({ action: "edit_split", idempotencyKey: "33333333-aaaa-bbbb-cccc-000000000001", expected: [expectedFor(sheet, 3)], payload: { changes: [{ row: 3, share: 500 }] } }));
    expect(ed.ok).toBe(true);
    expect(sheet.values[2].slice(4, 7)).toEqual([500, 400, 100]);
  });

  it("read-back mismatch rolls back and pauses writes (W9 + W11)", () => {
    sheet.tamper = (_r, c, v) => (c === 6 ? 999 : v); // F silently coerced
    const before = sheet.values[1].slice();
    const r = env.post(base({ action: "set_paid", expected: [expectedFor(sheet, 2)], payload: { paid: 100 } }));
    expect(r.error).toBe("readback_failed");
    expect(r.writesPaused).toBe(true);
    sheet.tamper = null;
    // rollback restores F (row restored through setValue), G and K
    expect(sheet.values[1][6]).toBe(before[6]);
    expect(sheet.values[1][10]).toBe(before[10]);
    expect(env.props.WRITES_ENABLED).toBe("false");
  });
});

describe("setup helpers", () => {
  it("newToken_ gives 48 hex chars from 24 random bytes (signed bytes from Apps Script included)", async () => {
    const fs = await import("node:fs");
    const vm = await import("node:vm");
    const ctx: Record<string, unknown> = { console };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(new URL("./Code.gs", import.meta.url), "utf8"), ctx);
    const tok = (ctx.newToken_ as (f: (n: number) => number[]) => string)((n) => Array.from({ length: n }, (_, i) => (i % 2 ? -1 : 127)));
    expect(tok).toMatch(/^[0-9a-f]{48}$/);
    expect(tok.slice(0, 4)).toBe("7fff");
  });
});
