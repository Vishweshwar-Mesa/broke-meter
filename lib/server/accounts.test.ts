import { describe, expect, it } from "vitest";
import { toSheetResponse } from "./dbData";
import { ExpenseInput, toRow } from "./expenseHandlers";
import { parseSheet } from "../model";
import { overview, customPeriod } from "../aggregations";
import { timeAnalysis } from "../timeAnalysis";
import { SheetResponseSchema } from "../schema";

const base = { payment: "", notes: "", is_split: false, split_with: "", my_share_paise: null, excluded: null, amount_text: null, category: "shopping", merchant: "Zepto" } as const;

describe("account data → the same model the sheet produces", () => {
  const sheet = toSheetResponse(
    {
      expenses: [
        { ...base, row_no: 2, spent_on: "2026-11-02", amount_paise: 25050, notes: "[time 13:05 transaction IST]" },
        { ...base, row_no: 3, spent_on: "2026-11-03", amount_paise: 100000, category: "food (dining out)", is_split: true, my_share_paise: 40000 },
        { ...base, row_no: 4, spent_on: "2026-11-04", amount_paise: 500000, excluded: "transfer" },
        { ...base, row_no: 5, spent_on: "2026-11-05", amount_paise: 30000, excluded: "not_mine" },
        { ...base, row_no: 6, spent_on: "2026-11-06", amount_paise: null, amount_text: "USD 23.60", category: "subscriptions" },
      ],
      income: [{ row_no: 2, received_on: "2026-11-07", amount_paise: 5050, type: "refund", from_name: "Zepto", note: "", expense_row: 2 }],
      splits: [{ row_no: 2, spent_on: "2026-11-03", person: "Arjun", description: "Dinner", direction: "owes me", share_paise: 60000, settled_paise: 10000, note: "", expense_row: 3, paid_by: "Me", status: "partially paid" }],
    },
    new Date("2026-11-10T00:00:00Z"),
  );
  it("passes the same schema check as the Apps Script response", () => expect(SheetResponseSchema.safeParse(sheet).success).toBe(true));
  const m = parseSheet(sheet, { userName: "Me" });
  it("keeps splits, exclusions, refunds and foreign amounts working", () => {
    const o = overview(m, customPeriod("2026-11-01", "2026-11-30"), "2026-11-30");
    expect(o.grossP).toBe(25050 + 40000); // transfer and not-mine excluded; split counts my share; USD not counted
    expect(o.refundsP).toBe(5050);
    expect(m.txns.find((t) => t.row === 6)!.amountRaw).toBe("USD 23.60");
    expect(m.splits[0]).toMatchObject({ shareP: 60000, settledP: 10000, outstandingP: 50000, name: "Arjun" });
    const a = timeAnalysis(m, customPeriod("2026-11-01", "2026-11-30"), "2026-11-30", { category: null, kind: "all" });
    expect(a.hourly[13].p).toBe(25050);
    expect(a.missingInr).toHaveLength(1);
  });
});

describe("expense input", () => {
  const ok = (x: Record<string, unknown>) => toRow(ExpenseInput.parse({ date: "2026-11-02", amount: "250", merchant: "Zepto", category: "groceries", ...x }));
  it("parses rupees into paise and stores the time as a verified token", () => {
    expect(ok({ amount: "1,250.50", time: "09:05" })).toMatchObject({ amount_paise: 125050, amount_text: null, notes: "[time 09:05 transaction IST]" });
  });
  it("keeps a foreign amount as text, never as rupees", () => {
    expect(ok({ amount: "usd 23.60" })).toMatchObject({ amount_paise: null, amount_text: "USD 23.60" });
    expect(ok({ amount: "abc" })).toEqual({ error: "Enter the amount in rupees, like 250 or 1,250.50" });
  });
  it("rejects zero, impossible dates, and strips time tokens typed into notes", () => {
    expect(ok({ amount: "0" })).toHaveProperty("error");
    expect(ok({ date: "2026-02-30" })).toHaveProperty("error");
    expect(ok({ notes: "lunch [time 01:00 order IST]" })).toMatchObject({ notes: "lunch" });
  });
  it("unknown categories become other; transfers are expressed by `excluded`", () => {
    expect(ok({ category: "crypto" })).toMatchObject({ category: "other" });
    expect(ok({ category: "transfers" })).toMatchObject({ category: "other" });
    expect(ok({ excluded: "transfer" })).toMatchObject({ excluded: "transfer" });
  });
  it("rejects bad times", () => {
    expect(ExpenseInput.safeParse({ date: "2026-11-02", amount: "1", merchant: "x", category: "other", time: "9:05" }).success).toBe(false);
  });
});

import { fetchAll } from "./dbData";
describe("reading more than 1,000 rows (Supabase caps each request)", () => {
  it("pages until a short page", async () => {
    const all = Array.from({ length: 2345 }, (_, i) => i);
    const calls: Array<[number, number]> = [];
    const got = await fetchAll<number>(async (a, b) => {
      calls.push([a, b]);
      return { data: all.slice(a, b + 1), error: null };
    });
    expect(got).toHaveLength(2345);
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
  it("exactly 1,000 rows asks once more and stops on the empty page", async () => {
    let n = 0;
    const got = await fetchAll<number>(async (a) => {
      n++;
      return { data: a === 0 ? Array.from({ length: 1000 }, (_, i) => i) : [], error: null };
    });
    expect([got.length, n]).toEqual([1000, 2]);
  });
  it("an error fails loudly", async () => {
    await expect(fetchAll(async () => ({ data: null, error: { message: "x" } }))).rejects.toThrow("db_read_failed");
  });
});
