import { describe, expect, it } from "vitest";
import { autoCategory, cleanMerchant, findHeader, guessMapping, parseCsv, parseImportDate, toImportRows } from "./importParse";

describe("dates as banks write them", () => {
  it.each([
    ["2026-11-05", "2026-11-05"],
    ["05/11/2026", "2026-11-05"],
    ["05-11-26", "2026-11-05"],
    ["05-Nov-2026", "2026-11-05"],
    ["5 Nov 26", "2026-11-05"],
    ["05 Sept 2026", "2026-09-05"],
    ["05/11/2026 14:22", "2026-11-05"],
    ["31/02/2026", null],
    ["garbage", null],
  ])("%s → %s", (input, out) => expect(parseImportDate(input)).toBe(out));
  it("Excel date cells keep their calendar day", () => expect(parseImportDate(new Date(Date.UTC(2026, 10, 5)))).toBe("2026-11-05"));
});

describe("narration → merchant and category", () => {
  it("cleans UPI narrations", () => {
    expect(cleanMerchant("UPI/533412345678/SWIGGY LIMITED/swiggy@axl/Payment")).toBe("SWIGGY LIMITED");
    expect(cleanMerchant("POS 4111XXXX DECATHLON BLR")).toBe("DECATHLON BLR");
    expect(cleanMerchant("Zepto")).toBe("Zepto");
  });
  it("only well-known merchants get a category", () => {
    expect(autoCategory("UPI/1/SWIGGY LIMITED")).toBe("food & delivery");
    expect(autoCategory("Swiggy Instamart")).toBe("quick commerce");
    expect(autoCategory("UBER INDIA")).toBe("local travel");
    expect(autoCategory("Ramesh Kirana")).toBe("other");
  });
});

describe("bank statement with separate withdrawal/deposit columns", () => {
  const csv = parseCsv(
    [
      "HSBC India statement,,,,",
      "Account,XXXX1234,,,",
      "",
      "Txn Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      '05/11/2026,"UPI/1/SWIGGY LIMITED/x@axl/Pay","1,250.50",,10000',
      "06/11/2026,SALARY NOV,,85000,95000",
      "07/11/2026,UBER INDIA,349,,94651",
      ",,,,",
      "bad,ZEPTO,10,,1",
    ].join("\r\n"),
  );
  it("finds the header below the bank's preamble and maps columns", () => {
    const h = findHeader(csv);
    expect(h).toBe(3);
    expect(guessMapping(csv[h]!)).toMatchObject({ date: 0, merchant: 1, debit: 2, credit: 3 });
  });
  it("keeps only money out, counts what it skipped", () => {
    const h = findHeader(csv);
    const p = toImportRows(csv, h, guessMapping(csv[h]!), { negativeIsSpend: true });
    expect(p.rows.map((r) => [r.date, r.amount, r.merchant, r.category])).toEqual([
      ["2026-11-05", "1,250.50", "SWIGGY LIMITED", "food & delivery"],
      ["2026-11-07", "349", "UBER INDIA", "local travel"],
    ]);
    expect(p.skippedIncoming).toBe(1);
    expect(p.skippedBlank).toBe(1);
    expect(p.errors).toEqual([{ line: 9, reason: 'Couldn\'t read the date "bad"' }]);
    expect(p.rows[0]!.notes).toContain("UPI/1/SWIGGY");
  });
});

describe("single amount column", () => {
  const rows = [["Date", "Description", "Amount"], ["2026-11-01", "Netflix", "-649"], ["2026-11-02", "Refund Amazon", "500"], ["2026-11-03", "Zomato", "-300"]];
  it("negative = spending (user choice)", () => {
    const p = toImportRows(rows, 0, guessMapping(rows[0]!), { negativeIsSpend: true });
    expect(p.rows.map((r) => r.amount)).toEqual(["649", "300"]);
    expect(p.skippedIncoming).toBe(1);
  });
  it("Dr/Cr markers win over the sign", () => {
    const r2 = [["Date", "Particulars", "Amount", "Dr/Cr"], ["2026-11-01", "Zepto", "220", "DR"], ["2026-11-02", "Cashback", "20", "CR"], ["2026-11-03", "Blinkit", "120 Dr", ""]];
    const p = toImportRows(r2, 0, guessMapping(r2[0]!), { negativeIsSpend: true });
    expect(p.rows.map((r) => [r.merchant, r.amount])).toEqual([["Zepto", "220"], ["Blinkit", "120"]]);
    expect(p.skippedIncoming).toBe(1);
  });
  it("keeps a foreign amount as text for the server (never converted)", () => {
    const r3 = [["Date", "Merchant", "Amount"], ["2026-11-08", "Anthropic", "USD 23.60"]];
    expect(toImportRows(r3, 0, guessMapping(r3[0]!), { negativeIsSpend: false }).rows[0]).toMatchObject({ amount: "USD 23.60", category: "subscriptions" });
  });
});

describe("the Broke Meter template (Transactions tab as CSV)", () => {
  const rows = [
    ["Date", "Amount (INR)", "Merchant", "Category", "Payment method", "Source email", "Notes"],
    ["2026-11-02", "300", "Swiggy", "food & delivery", "HSBC Credit", "", "[time 13:05 order IST] @ Truffles"],
  ];
  it("maps directly and keeps notes (with time tokens) and category", () => {
    const m = guessMapping(rows[0]!);
    expect(m).toMatchObject({ date: 0, amount: 1, merchant: 2, category: 3, payment: 4, notes: 6 });
    expect(toImportRows(rows, 0, m, { negativeIsSpend: false }).rows[0]).toMatchObject({ amount: "300", category: "food & delivery", payment: "HSBC Credit", notes: "[time 13:05 order IST] @ Truffles" });
  });
});

describe("csv", () => {
  it("handles quotes, commas and CRLF", () => expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3')).toEqual([["a", "b, c", 'd "e"'], ["1", "2", "3"]]));
});

import { paymentFromNarration } from "./importParse";
describe("payment type from a statement line", () => {
  it.each([
    ["UPI/5334/SWIGGY LIMITED/swiggy@axl/Pay", "UPI"],
    ["POS 4111XXXX DECATHLON BLR", "Debit card"],
    ["NEFT-HDFC0001-RENT", "Net banking"],
    ["BBPS AIRTEL POSTPAID", "Net banking"],
    ["SALARY", ""],
  ])("%s → %s", (n, p) => expect(paymentFromNarration(n, "bank")).toBe(p));
  it("every line of a credit-card statement is Credit card", () => expect(paymentFromNarration("AMAZON PAY", "credit")).toBe("Credit card"));
  it("ATM withdrawals are skipped and counted, not spending", () => {
    const r = [["Date", "Narration", "Withdrawal Amt.", "Deposit Amt."], ["2026-11-02", "ATM WDL HSBC KORAMANGALA", "5000", ""], ["2026-11-02", "UPI/1/ZEPTO/z@ybl", "300", ""]];
    const p = toImportRows(r, 0, guessMapping(r[0]!), { negativeIsSpend: true, kind: "bank" });
    expect(p.skippedCash).toBe(1);
    expect(p.rows.map((x) => [x.merchant, x.payment, x.category])).toEqual([["ZEPTO", "UPI", "quick commerce"]]);
  });
});

import { merchantKey, reviewReasons } from "./importParse";
describe("learned rules and the import gate", () => {
  it("merchant keys ignore case, numbers and company words", () => {
    expect(merchantKey("SWIGGY LIMITED")).toBe("swiggy");
    expect(merchantKey("Swiggy")).toBe("swiggy");
    expect(merchantKey("UBER INDIA SYSTEMS PVT LTD")).toBe("uber systems");
    expect(merchantKey("Ramesh Kirana 24x7")).toBe("ramesh kirana");
  });
  it("a learned rule beats the built-in guess, but never the file's own category", () => {
    const r = [["Date", "Description", "Amount", "Category"], ["2026-11-01", "Ramesh Kirana", "-180", ""], ["2026-11-02", "Ramesh Kirana", "-90", "health"]];
    const p = toImportRows(r, 0, guessMapping(r[0]!), { negativeIsSpend: true, rules: { "ramesh kirana": "groceries" } });
    expect(p.rows.map((x) => x.category)).toEqual(["groceries", "health"]);
    expect(p.learned).toEqual([true, false]);
  });
  it("flags rows to review: no category, large, foreign, duplicate", () => {
    const base = { date: "2026-11-01", merchant: "X", notes: "", payment: "" };
    expect(reviewReasons({ ...base, amount: "250", category: "food & delivery" })).toEqual([]);
    expect(reviewReasons({ ...base, amount: "250", category: "other" })).toEqual(["No category"]);
    expect(reviewReasons({ ...base, amount: "250", category: "other" }, { learned: true })).toEqual([]);
    expect(reviewReasons({ ...base, amount: "10,000", category: "shopping" })).toEqual(["Large amount"]);
    expect(reviewReasons({ ...base, amount: "USD 5", category: "subscriptions" })).toEqual(["Foreign amount"]);
    expect(reviewReasons({ ...base, amount: "99", category: "shopping" }, { duplicate: true })).toEqual(["Same date, amount and place as another line"]);
  });
});

describe("salary in statements (owner: track income)", () => {
  it("offers salary credits as income and refunds as refunds, never as spending", () => {
    const r = [["Date", "Narration", "Withdrawal Amt.", "Deposit Amt."], ["2026-11-01", "NEFT-ACME TECHNOLOGIES-SALARY NOV", "", "85,000.00"], ["2026-11-02", "UPI/1/ZEPTO/z@ybl", "300", ""], ["2026-11-03", "REFUND AMAZON", "", "499"]];
    const p = toImportRows(r, 0, guessMapping(r[0]!), { negativeIsSpend: true });
    expect(p.income).toEqual([
      { date: "2026-11-01", amount: "85,000.00", from: "ACME TECHNOLOGIES", kind: "salary" },
      { date: "2026-11-03", amount: "499", from: "REFUND AMAZON", kind: "refund" },
    ]);
    expect(p.rows).toHaveLength(1);
    expect(p.skippedIncoming).toBe(2);
  });
  it("works with a single signed amount column", () => {
    const r = [["Date", "Description", "Amount"], ["2026-11-01", "SAL CR ACME", "85000"], ["2026-11-02", "Zomato", "-300"]];
    expect(toImportRows(r, 0, guessMapping(r[0]!), { negativeIsSpend: true }).income).toEqual([{ date: "2026-11-01", amount: "85000", from: "ACME", kind: "salary" }]);
  });
});
