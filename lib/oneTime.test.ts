import { describe, expect, it } from "vitest";
import { applyOneTime, txnIdentity, updateOneTime, ONE_TIME_ID } from "./oneTime";
import { parseSheet } from "./model";
import { overview, type Period } from "./aggregations";
import { budgetMonth, EMPTY_PLAN, suggestForTotal } from "./budget";
import { timeAnalysis } from "./timeAnalysis";
import { runningBalances, type Account } from "./accounts";
import type { RawSheet } from "./schema";

const T = (row: number, date: string, amt: number, merchant: string, cat: string, extra: Partial<Record<number, unknown>> = {}) => {
  const v: unknown[] = [date, amt, merchant, cat, "HSBC UPI", "", "[time 12:00 transaction IST]", "", "", "", "", "", "", "", ""];
  for (const [i, x] of Object.entries(extra)) v[+i] = x;
  return { row, v };
};
const sheet = (tx: Array<{ row: number; v: unknown[] }>, income: unknown[][] = []) => parseSheet({ fetchedAt: "", writesEnabled: false, transactions: tx, income: { header: ["date", "amount (INR)", "from/source", "type", "account", "source email", "notes"], rows: income.map((v, i) => ({ row: i + 2, v })) }, splits: [], pendingMirror: [] } as unknown as RawSheet, { userName: "Vishu" });
const nov: Period = { id: "2026-11", label: "Nov 2026", start: "2026-11-01", end: "2026-11-30", partial: false };

describe("one-time spends", () => {
  const base = sheet([T(2, "2026-11-10", 500, "Swiggy", "food & delivery"), T(3, "2026-11-12", 60000, "Apple", "shopping"), T(4, "2026-11-20", 300, "Zepto", "quick commerce")]);
  const laptop = base.txns.find((t) => t.row === 3)!;
  const m = applyOneTime(base, new Set([txnIdentity(laptop)]));
  it("identity is row + date + merchant + amount, and passes the API's format check", () => {
    expect(txnIdentity(laptop)).toBe("3|2026-11-12|apple|6000000");
    expect(ONE_TIME_ID.test(txnIdentity(laptop))).toBe(true);
    expect(ONE_TIME_ID.test("3|x\ny|apple|1")).toBe(false);
  });
  it("a different expense in the same row is not flagged", () => {
    const moved = sheet([T(3, "2026-11-12", 999, "Apple", "shopping")]);
    expect(applyOneTime(moved, new Set([txnIdentity(laptop)])).txns[0]!.oneTime).toBeUndefined();
  });
  it("still counts in the total and keeps its category; left out of the daily trend and the average", () => {
    const o = overview(m, nov, "2026-11-30");
    expect(o.totalP).toBe(6080000);
    expect(o.categories.find((c) => c.category === "shopping")!.p).toBe(6000000);
    expect(o.oneTimeP).toBe(6000000);
    expect(o.oneTime.map((t) => t.row)).toEqual([3]);
    expect(o.daily.find((d) => d.date === "2026-11-12")!.p).toBe(0);
    expect(o.stats.avgPerDayP).toBe(Math.round(80000 / 30));
  });
  it("left out of time-of-day charts and budget suggestions; budget total keeps it, category lines and run-rate don't", () => {
    const ta = timeAnalysis(m, nov, "2026-11-30", {} as never);
    expect(JSON.stringify(ta)).not.toContain("6000000");
    expect(suggestForTotal(m, "2026-12-01", 100000).averages.shopping).toBeUndefined();
    const b = budgetMonth(m, { ...EMPTY_PLAN, categories: { shopping: 1000000 } }, "2026-11", "2026-11-30");
    expect(b.total.spentP).toBe(6080000);
    expect(b.oneTimeP).toBe(6000000);
    expect(b.total.runRateP).toBe(Math.round(80000 / 30));
    // Owner, 7 Dec: a one-time spend counts against the month's total only, never a category line.
    expect(b.categories[0]!.spentP).toBe(0);
    expect(b.categories[0]!.runRateP).toBe(0);
  });
  it("still moves account balances", () => {
    const bank: Account = { id: "hsbc", name: "HSBC bank account", kind: "bank", balanceP: 10000000, asOf: "2026-11-01", source: "manual" };
    expect(runningBalances([bank], m.ledger).moves.get("hsbc")!.nowP).toBe(10000000 - 6080000);
  });
  it("updateOneTime adds and removes", () => {
    expect(updateOneTime(["a"], ["b"], false)).toEqual(["a", "b"]);
    expect(updateOneTime(["a", "b"], ["a"], true)).toEqual(["b"]);
  });
});

describe("budget total spread over categories (owner, 1 Dec)", () => {
  const m = sheet([
    T(2, "2026-08-05", 1000, "Swiggy", "food & delivery"), T(3, "2026-09-05", 3000, "Swiggy", "food & delivery"),
    T(4, "2026-10-05", 1000, "Uber", "local travel"), T(5, "2026-11-05", 1000, "Uber", "local travel"),
    T(6, "2026-11-06", 9999, "Amazon", "excluded (brother's)"), T(7, "2026-11-07", 5000, "X", "transfers"),
  ]);
  it("averages Aug–Nov per category (not-mine and transfers left out) and sums exactly to the total", () => {
    const s = suggestForTotal(m, "2026-12-01", 4000000);
    expect(s.months).toEqual(["2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(s.averages).toEqual({ "food & delivery": 100000, "local travel": 50000 });
    expect(s.limits).toEqual({ "food & delivery": 2670000, "local travel": 1330000 }); // whole ₹100
    expect(Object.values(s.limits).reduce((a, v) => a + v, 0)).toBe(4000000);
  });
  it("no history → nothing suggested", () => {
    expect(suggestForTotal(sheet([]), "2026-12-01", 4000000).limits).toEqual({});
  });
});

describe("data updates (owner, 1 Dec)", () => {
  it("any category starting with 'excluded' is not my spending", () => {
    const m = sheet([T(2, "2026-11-29", 90, "Uber", "excluded - paid by Meera"), T(3, "2026-11-29", 100, "Swiggy", "food & delivery")]);
    expect(overview(m, nov, "2026-11-30").totalP).toBe(10000);
  });
  it("Income 'HSBC 0091 credit' lands in the account ending 0091, not the credit card", () => {
    const m = sheet([], [["2026-12-01", 40000, "Dad", "pocket money", "HSBC 0091 credit (payment mode not shown)", "", ""]]);
    const accts: Account[] = [
      { id: "card", name: "HSBC credit card", kind: "credit", balanceP: 0, asOf: "2026-11-30", source: "sheet", last4: "4417" },
      { id: "sav", name: "HSBC Savings", kind: "bank", balanceP: 0, asOf: "2026-11-30", source: "sheet", last4: "0091" },
    ];
    expect(runningBalances(accts, m.ledger).moves.get("sav")!.nowP).toBe(4000000);
    expect(m.moneyIn[0]!.group).toBe("income");
  });
  it("parts of one bank credit share a UPI ref but differ in amount: each counts; a true repeat still counts once", () => {
    const acct: Account[] = [{ id: "upi", name: "HSBC Savings", kind: "bank", balanceP: 0, asOf: "2026-11-30", source: "sheet" }];
    const parts = sheet([], [["2026-12-01", 5000, "M", "self transfer", "HSBC UPI", "", "ref UPI20261201000000376"], ["2026-12-01", 4237.9, "M", "payback (split recovery)", "HSBC UPI", "", "ref UPI20261201000000376"]]);
    expect(runningBalances(acct, parts.ledger).moves.get("upi")!.nowP).toBe(923790);
    const repeat = sheet([], [["2026-12-01", 5000, "M", "self transfer", "HSBC UPI", "", "ref UPI20261201000000376"], ["2026-12-01", 5000, "M", "self transfer", "HSBC UPI", "", "UPI ref UPI20261201000000376"]]);
    expect(runningBalances(acct, repeat.ledger).moves.get("upi")!.nowP).toBe(500000);
  });
  it("[no time: …] gives no time of day", async () => {
    const { parseTimeTag } = await import("./timeAnalysis");
    expect(parseTimeTag("[no time: no transaction time in email] [alert 13:49 IST]").status).toBe("none");
  });
});

describe("non-cash offsets (owner, 3 Dec)", () => {
  it("a payback recorded as 'non-cash offset (not a bank credit)' adds to no balance, Cash included", () => {
    const m = sheet([], [["2026-12-03", 343.32, "Ananya", "payback (split recovery)", "non-cash offset (not a bank credit)", "", ""]]);
    const accts: Account[] = [
      { id: "cash", name: "Cash", kind: "cash", balanceP: 20000, asOf: "2026-12-01", source: "manual" },
      { id: "sav", name: "HSBC Savings", kind: "bank", balanceP: 0, asOf: "2026-12-01", source: "sheet" },
    ];
    const r = runningBalances(accts, m.ledger);
    expect(r.moves.get("cash")!.nowP).toBe(20000);
    expect(r.moves.get("sav")!.nowP).toBe(0);
    expect(r.unplaced).toEqual([]);
  });
  it("real cash still counts", () => {
    const m = sheet([], [["2026-12-03", 100, "X", "payback (split recovery)", "Cash", "", ""]]);
    const r = runningBalances([{ id: "cash", name: "Cash", kind: "cash", balanceP: 20000, asOf: "2026-12-01", source: "manual" }], m.ledger);
    expect(r.moves.get("cash")!.nowP).toBe(30000);
  });
});

describe("3 Dec rules", () => {
  const sav: Account = { id: "sav", name: "HSBC Savings", kind: "bank", balanceP: 657575, asOf: "2026-11-26", asOfTime: "16:33", asOfTimeKind: "effective", source: "sheet" };
  it("an untimed same-day payback counts as after a balance with a proven time; an alert-timed row stays unknown", () => {
    const m = sheet([T(429, "2026-11-26", 170.45, "Uber", "local travel", { 4: "HSBC UPI", 6: "[alert 16:20 IST]" })], [["2026-11-26", 879.5, "Bose", "payback (split recovery)", "HSBC UPI", "", "GPay credit at 9:56 PM"]]);
    const r = runningBalances([sav], m.ledger).moves.get("sav")!;
    expect(r.nowP).toBe(657575 + 87950);
    expect(r.assumed.map((d) => d.row)).toEqual([2]);
    expect(r.sameDay.map((d) => d.row)).toEqual([429]);
  });
  it("'Already included' overrides the assumption", () => {
    const m = sheet([], [["2026-11-26", 879.5, "Bose", "payback (split recovery)", "HSBC UPI", "", ""]]);
    const r = runningBalances([sav], m.ledger, [{ key: "hsbcsavings", asOf: "2026-11-26", sheet: "in", row: 2, after: false, at: "x" }]).moves.get("sav")!;
    expect(r.nowP).toBe(657575);
  });
  it("app-recorded settlements with no bank alert move no balance and aren't flagged", () => {
    const m = sheet([], [["2026-12-03", 70.61, "Charu", "payback (split recovery)", "unconfirmed - no bank alert", "", ""]]);
    const r = runningBalances([{ ...sav, asOf: "2026-12-01" }], m.ledger);
    expect(r.moves.get("sav")!.nowP).toBe(657575);
    expect(r.unplaced).toEqual([]);
  });
});
