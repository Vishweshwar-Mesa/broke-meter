/**
 * Shared write vectors (lib/vectors/write.json) run against BOTH the Apps Script planner (Code.gs in a
 * Node vm) and the TypeScript mirror. Each vector checks the expected outcome, and the two
 * implementations must return deep-equal results.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import vectors from "./vectors/write.json";
import { planAction, validatePlanCells, type PlanCtx, type PlanRequest, type Expected } from "./planner";
import { SPLITS_COLS } from "./layout";

const SRC = fs.readFileSync(path.join(__dirname, "..", "apps-script", "Code.gs"), "utf8");
const gs: Record<string, (...a: unknown[]) => unknown> = { console: { log() {}, warn() {}, error() {} } } as never;
vm.createContext(gs);
vm.runInContext(SRC, gs);
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

type Vector = {
  name: string;
  req: { action: string; payload: Record<string, unknown> };
  rows: number[];
  expect: {
    ok: boolean;
    code?: number;
    error?: string;
    conflictRows?: number[];
    cells?: Array<[number, string, unknown, unknown]>;
    verify?: Array<[number, string, number]>;
    warnings?: string[];
    rows?: unknown[];
    appends?: unknown[][];
  };
  writes?: unknown[][];
  stale?: Record<string, Record<string, unknown>>;
  drop?: Record<string, string[]>;
  manyRows?: number;
};

const base = vectors.base as unknown as PlanCtx["rows"];

function buildRequest(vec: Vector): PlanRequest {
  let expected: Expected[];
  if (vec.manyRows) {
    expected = Array.from({ length: vec.manyRows }, (_, i) => ({ row: i + 2, B: "x", D: "", E: 1, F: 0, G: 1, K: "pending" }));
  } else {
    expected = vec.rows.map((row) => {
      const v = base[row]?.v ?? Array(11).fill("");
      const e: Expected = { row };
      SPLITS_COLS.forEach((c, i) => (e[c] = v[i]));
      Object.assign(e, vec.stale?.[row] ?? {});
      for (const c of vec.drop?.[row] ?? []) delete e[c as keyof Expected];
      return e;
    });
  }
  return { action: vec.req.action, payload: vec.req.payload, expected };
}

describe("shared write vectors: Code.gs planner and TS mirror agree", () => {
  for (const vec of vectors.vectors as Vector[]) {
    it(vec.name, () => {
      const req = buildRequest(vec);
      const ctx: PlanCtx = { rows: structuredClone(base), txns: structuredClone((vectors as { base_txns?: Record<string, number> }).base_txns ?? {}) };
      const ts = planAction(structuredClone(req), structuredClone(ctx));
      const g = plain(gs.planAction(plain(req), plain(ctx)));
      expect(plain(ts)).toEqual(g);

      const x = vec.expect;
      expect(ts.ok).toBe(x.ok);
      if (!ts.ok) {
        expect(ts.code).toBe(x.code);
        expect(ts.error).toBe(x.error);
        if (x.conflictRows) expect((ts.conflicts as Array<{ row: number }>).map((c) => c.row)).toEqual(x.conflictRows);
        return;
      }
      const plan = ts.plan;
      expect(plan.cells.map((c) => [c.row, c.col, c.after, c.write])).toEqual(x.cells);
      // Every planned cell is Splits B/E/F/G/I/K on an existing row — never A/C/D/H/J or another tab (W3).
      for (const c of plan.cells) {
        expect(c.sheet).toBe("Splits");
        expect(["B", "E", "F", "G", "I", "K"]).toContain(c.col);
      }
      expect(plan.verify.map((v) => [v.row, v.col, v.expectPaise])).toEqual(x.verify ?? []);
      expect(plan.warnings.map((w) => w.code)).toEqual(x.warnings ?? []);
      expect(plan.rows).toEqual(x.rows);
      expect(plan.appends.map((a) => a.values)).toEqual(x.appends ?? []);
      if (vec.writes) expect(plan.appends.map((a) => a.write)).toEqual(vec.writes);
    });
  }
});

describe("shared W3 gate vectors", () => {
  const existing = Object.fromEntries(vectors.gate.existing.map((r) => [r, true]));
  for (const c of vectors.gate.cases) {
    it(c.name, () => {
      const ts = validatePlanCells(c.cells, existing);
      expect(ts).toBe(c.expect);
      expect(gs.validatePlanCells(plain(c.cells), plain(existing))).toBe(c.expect);
    });
  }
});

describe("toPaise / sanitizeName parity", () => {
  it("agree on tricky inputs", async () => {
    const { toPaise } = await import("./money");
    const { sanitizeName } = await import("./planner");
    for (const v of ["1,234.565", "₹ 1,00,000", "INR 5", "Rs. 12.3", "-0.005", "1e3", "", "  ", "abc", "1.2.3", 1.005, 0.1 + 0.2, null]) {
      const a = toPaise(v), b = gs.toPaise(v) as number;
      expect(Number.isNaN(a) ? "NaN" : a).toEqual(Number.isNaN(b) ? "NaN" : b);
    }
    for (const n of ["  A  B ", "=1", "x".repeat(61), "", "Ok\u2028"]) expect(sanitizeName(n)).toEqual(plain(gs.sanitizeName(n)));
  });
});
