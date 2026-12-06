import { describe, expect, it } from "vitest";
import { planPayment } from "./distribute";

const R = (row: number, date: string, shareP: number, settledP = 0, writtenOff = false) => ({ row, date, shareP, settledP, writtenOff });

describe("payments across several shares", () => {
  const rows = [R(5, "2026-11-02", 30000, 0), R(3, "2026-10-17", 60000, 10000), R(9, "2026-10-17", 20000), R(7, "2026-10-01", 50000, 0, true)];
  it("part payment fills the oldest shares first and skips written-off rows", () => {
    const p = planPayment(rows, { kind: "add", amountP: 55000 });
    expect(p.changes).toEqual([
      { row: 3, fromP: 10000, toP: 60000, shareP: 60000 },
      { row: 9, fromP: 0, toP: 5000, shareP: 20000 },
    ]);
    expect(p).toMatchObject({ owedP: 100000, receivedP: 55000, overflowP: 0, remainingP: 45000 });
  });
  it("more than owed: everything paid, the rest reported as overflow", () => {
    const p = planPayment(rows, { kind: "add", amountP: 120000 });
    expect(p.changes.map((c) => c.toP)).toEqual([60000, 20000, 30000]);
    expect(p.overflowP).toBe(20000);
  });
  it("paid = every share in full; pending = every share back to 0 (only changed rows)", () => {
    expect(planPayment(rows, { kind: "paid" }).changes.map((c) => [c.row, c.toP])).toEqual([[3, 60000], [9, 20000], [5, 30000]]);
    expect(planPayment(rows, { kind: "pending" }).changes.map((c) => [c.row, c.toP])).toEqual([[3, 0]]);
  });
  it("zero or negative amounts change nothing", () => {
    expect(planPayment(rows, { kind: "add", amountP: 0 }).changes).toEqual([]);
    expect(planPayment(rows, { kind: "add", amountP: -500 }).changes).toEqual([]);
  });
});
