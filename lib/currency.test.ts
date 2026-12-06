import { afterEach, describe, expect, it } from "vitest";
import { convert, formatCur, parseForeign, rateLabel, ratesOn, type FxTable } from "./currency";
import { parseSheet } from "./model";
import { accountsSummary, runningBalances, type Account } from "./accounts";
import { formatINR, formatMoney, setDisplayCurrency, compactRupees } from "./money";
import type { RawSheet } from "./schema";

// ECB-style table: units per 1 EUR. Fri 20 Nov and Mon 23 Nov (no weekend rates).
const fx: FxTable = { rates: { "2026-11-20": { INR: 100, USD: 1.25, SGD: 1.5, GBP: 0.8, CHF: 1 }, "2026-11-23": { INR: 102, USD: 1.2, SGD: 1.5, GBP: 0.85, CHF: 0.95 } }, latest: "2026-11-23" };

describe("parseForeign", () => {
  it("reads the ways foreign amounts are written", () => {
    expect(parseForeign("USD 23.60")).toEqual({ cur: "USD", minor: 2360 });
    expect(parseForeign("23.60 USD")).toEqual({ cur: "USD", minor: 2360 });
    expect(parseForeign("$1,234.50")).toEqual({ cur: "USD", minor: 123450 });
    expect(parseForeign("€40")).toEqual({ cur: "EUR", minor: 4000 });
    expect(parseForeign("EUR 1.234,50")).toEqual({ cur: "EUR", minor: 123450 });
    expect(parseForeign("S$12.30")).toEqual({ cur: "SGD", minor: 1230 });
    expect(parseForeign("£9")).toEqual({ cur: "GBP", minor: 900 });
    expect(parseForeign("CHF 9.90")).toEqual({ cur: "CHF", minor: 990 });
  });
  it("rupees, junk, zero and negatives are not foreign", () => {
    for (const s of ["₹500", "Rs 500", "INR 500", "500", "", "USD", "USD abc", "USD 0", "USD -5", "JPY 100", "USD 1.2.3"]) expect(parseForeign(s), s).toBeNull();
  });
});

describe("convert", () => {
  it("cross-rates through EUR at that day's rate", () => {
    expect(convert(1000, "USD", "INR", fx, "2026-11-20")).toBe(80000); // $10 → ₹800
    expect(convert(1000, "USD", "INR", fx, "2026-11-23")).toBe(85000); // $10 → ₹850
    expect(convert(85000, "INR", "USD", fx, "2026-11-23")).toBe(1000);
    expect(convert(500, "INR", "INR", null, null)).toBe(500);
  });
  it("weekend uses Friday's rate; more than 7 days back or before the table → no rate", () => {
    expect(ratesOn(fx, "2026-11-22")!.date).toBe("2026-11-20");
    expect(convert(1000, "USD", "INR", fx, "2026-11-22")).toBe(80000);
    expect(convert(1000, "USD", "INR", fx, "2026-12-05")).toBeNull();
    expect(convert(1000, "USD", "INR", fx, "2026-11-19")).toBeNull();
    expect(convert(1000, "USD", "INR", null, "2026-11-20")).toBeNull();
  });
  it("labels and formatting", () => {
    expect(rateLabel("USD", "INR", fx, "2026-11-23")).toBe("1 USD = ₹85");
    expect(formatCur(1234.5, "USD")).toBe("$1,234.50");
    expect(formatCur(123456, "INR")).toBe("₹1,23,456");
    expect(formatCur(-9.9, "CHF")).toBe("−CHF 9.90");
  });
});

const T = (row: number, v: unknown[]) => ({ row, v });
const raw = (tx: Array<{ row: number; v: unknown[] }>, income: unknown[][] = []) => ({ fetchedAt: "", writesEnabled: false, transactions: tx, income: { header: ["Date", "Amount (INR)", "Type", "From", "Notes", "matched", "Account"], rows: income.map((v, i) => ({ row: i + 2, v })) }, splits: [], pendingMirror: [] }) as unknown as RawSheet;

describe("model: foreign amounts converted at that day's rate (owner, 25 Nov)", () => {
  const sheet = raw([T(2, ["2026-11-20", "USD 23.60", "Claude.ai", "subscriptions", "HSBC credit card xx4417", "", "", "", "", "", "", "", "", "", ""]), T(3, ["2026-11-20", 500, "Swiggy", "food & delivery", "HSBC UPI", "", "", "", "", "", "", "", "", "", ""])]);
  it("with rates: counted in rupees, original kept", () => {
    const t = parseSheet(sheet, { fx }).txns.find((x) => x.row === 2)!;
    expect(t.amountP).toBe(188800); // $23.60 × 80
    expect(t.mineP).toBe(188800);
    expect(t.fx).toEqual({ cur: "USD", minor: 2360, rateDate: "2026-11-20" });
    expect(t.flags).not.toContain("bad_amount");
  });
  it("without rates (or no rate for the day): still left out, as before", () => {
    const t = parseSheet(sheet).txns.find((x) => x.row === 2)!;
    expect(t.mineP).toBe(0);
    expect(t.flags).toContain("bad_amount");
    const late = parseSheet(raw([T(2, ["2027-03-01", "USD 5", "X", "other", "", "", "", "", "", "", "", "", "", "", ""])]), { fx }).txns[0]!;
    expect(late.mineP).toBe(0);
  });
  it("foreign Income is converted too", () => {
    const m = parseSheet(raw([], [["2026-11-23", "USD 50", "freelance", "Client", "", "", "HSBC bank account"]]), { fx });
    expect(m.ledger.in[0]).toMatchObject({ amountP: 425000, fx: { cur: "USD", minor: 5000 } });
  });
});

describe("accounts in their own currency", () => {
  const usdCard: Account = { id: "usd", name: "Wise USD", kind: "bank", balanceP: 100000, asOf: "2026-11-19", source: "manual", currency: "USD" };
  const inrBank: Account = { id: "hsbc", name: "HSBC bank account", kind: "bank", balanceP: 1000000, asOf: "2026-11-19", source: "manual" };
  it("a payment made in that currency moves it by the original amount; an INR payment is converted", () => {
    const r = runningBalances([usdCard], { out: [{ row: 5, date: "2026-11-20", amountP: 188800, payment: "Wise USD", fx: { cur: "USD", minor: 2360 } }, { row: 6, date: "2026-11-23", amountP: 8500, payment: "Wise USD" }], in: [] }, [], fx);
    expect(r.moves.get("usd")!.nowP).toBe(100000 - 2360 - 100);
  });
  it("no rate → listed as foreign, never guessed", () => {
    const r = runningBalances([usdCard], { out: [{ row: 6, date: "2026-11-23", amountP: 8500, payment: "Wise USD" }], in: [] }, [], null);
    expect(r.moves.get("usd")!.nowP).toBe(100000);
    expect(r.unplaced[0]).toMatchObject({ row: 6, why: "foreign" });
  });
  it("totals are in rupees at the latest rate; without rates the foreign account is left out and counted", () => {
    const s = accountsSummary({ version: 1, accounts: [usdCard, inrBank], updatedAt: "" }, "2026-11-23", fx);
    expect(s.bankP).toBe(1000000 + 8500000); // $1,000 at ₹85
    expect(s.unconverted).toBe(0);
    const n = accountsSummary({ version: 1, accounts: [usdCard, inrBank], updatedAt: "" }, "2026-11-23", null);
    expect(n.bankP).toBe(1000000);
    expect(n.unconverted).toBe(1);
  });
});

describe("display currency", () => {
  afterEach(() => setDisplayCurrency(null));
  it("formatMoney converts for display; formatINR (UPI, reminders, sheet) never does", () => {
    setDisplayCurrency({ cur: "USD", perInr: 1 / 85, date: "2026-11-23" });
    expect(formatMoney(850000)).toBe("$100");
    expect(formatMoney(850000, { symbol: false })).toBe("100");
    expect(formatINR(850000)).toBe("₹8,500");
    expect(compactRupees(85_000_000)).toBe("10k");
    setDisplayCurrency({ cur: "INR", perInr: 1, date: "" });
    expect(formatMoney(850000)).toBe("₹8,500");
  });
});
