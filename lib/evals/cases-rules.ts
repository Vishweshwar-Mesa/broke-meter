/** Eval cases: rules (audit P2: evals to ~300 with a maker-checker). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import { parseCategory, parseIncome, parseSheet, parseTxn, discoverIncomeLayout, type Model } from "../model";
import { consumptionP, inPeriod, netConsumptionP, outstanding, personBalances, refundsP, brothersP } from "../rules";
import { aging, categoryView, customPeriod, overview, type Period } from "../aggregations";
import { paymentType, paymentTypeTotals } from "../payments";
import { upiPayLink } from "../upi";
import { istDate, monthEnd, parseDateCell } from "../dates";

/* ------------------------------------------------------------------ Builders */

type TxOpts = Partial<Record<"date" | "amt" | "merchant" | "cat" | "pay" | "split" | "his" | "raw" | "attr", unknown>>;
// A date, B amount, C merchant, D category, E payment, F source, G notes, H split?, I with, J my share, K, L, M, N raw merchant, O attribution
const T = (o: TxOpts = {}): unknown[] => [
  o.date ?? "2026-11-10", o.amt ?? 100, o.merchant ?? "Shop", o.cat ?? "groceries", o.pay ?? "HSBC credit card xx1111",
  "", "", o.split ?? "", "", o.his ?? "", "", "", "", o.raw ?? "", o.attr ?? "",
];
const tx = (o: TxOpts = {}) => parseTxn({ row: 2, v: T(o) }, []);

type SpOpts = Partial<Record<"date" | "name" | "desc" | "dir" | "share" | "settled" | "bal" | "link" | "paidBy" | "status", unknown>>;
// A date, B name, C description, D direction, E share, F settled, G balance, H txn row, I note, J paid by, K status
const S = (o: SpOpts = {}): unknown[] => [
  o.date ?? "2026-11-10", o.name ?? "Arjun", o.desc ?? "Dinner", o.dir ?? "", o.share ?? 600, o.settled ?? 0, o.bal ?? 600,
  o.link ?? "", "", o.paidBy ?? "Vishu", o.status ?? "pending",
];

const INCOME_HEADER = ["Date", "Amount", "Type", "From", "Notes", "Transactions row"];
// Income row: [date, amount, type, from, notes, txn row]
const sheet = (txns: unknown[][] = [], income: unknown[][] = [], splits: unknown[][] = []): Model =>
  parseSheet(
    {
      fetchedAt: "2026-12-05T00:00:00.000Z",
      writesEnabled: false,
      transactions: txns.map((v, i) => ({ row: i + 2, v })),
      income: { header: INCOME_HEADER, rows: income.map((v, i) => ({ row: i + 2, v })) },
      splits: splits.map((v, i) => ({ row: i + 2, v })),
      pendingMirror: [],
    },
    { userName: "Vishu" },
  );
const incomeOf = (rows: unknown[][]) => parseIncome({ header: INCOME_HEADER, rows: rows.map((v, i) => ({ row: i + 2, v })) }, discoverIncomeLayout(INCOME_HEADER));

const NOV: Period = { id: "2026-11", label: "Nov 2026", start: "2026-11-01", end: "2026-11-30", partial: false };
const TODAY = "2026-12-05";
const ov = (m: Model) => overview(m, NOV, TODAY);
const agingAt = (date: string, today: string) => aging(sheet([], [], [S({ date, share: 500, bal: 500 })]), today).buckets.find((b) => b.count === 1)?.id;
const link = (amountP: number, extra: Partial<{ vpa: string; name: string; note: string }> = {}) =>
  upiPayLink({ vpa: extra.vpa ?? "vishu@okaxis", name: extra.name ?? "Vishu", amountP, note: extra.note });

export const RULES_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- My share on split rows (rule 3) */
  { point: "Split share", kind: "deep valid", input: "₹1,800 bill, split Y, my share ₹600", expected: "₹600 counted, not ₹1,800", assertion: "On a split row only my share is spending", severity: "critical", assert: "hard",
    run: () => consumptionP(sheet([T({ amt: 1800, split: "Y", his: 600 })]).txns) === 60000 },
  { point: "Split share", kind: "deep invalid", input: "₹300 bill, split N, a stray ₹100 in my-share column", expected: "₹300 counted", assertion: "The share column is ignored unless the row is marked split", severity: "critical", assert: "hard",
    run: () => tx({ amt: 300, split: "N", his: 100 }).mineP === 30000 },
  { point: "Split share", kind: "boundary high", input: "₹2,600 bill, split, my share '866.67'", expected: "86667 paise exactly", assertion: "Paise-exact share, no float drift", severity: "critical", assert: "hard",
    run: () => tx({ amt: 2600, split: "Y", his: "866.67" }).mineP === 86667 },
  { point: "Split share", kind: "boundary low", input: "₹1,200 bill, split Y, my share 0", expected: "₹1,200 counted, flagged 'missing share'", assertion: "A missing share is never read as ₹0 spend; it is counted in full and flagged", severity: "critical", assert: "hard",
    run: () => { const t = tx({ amt: 1200, split: "Y", his: 0 }); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "Split share", kind: "garbage", input: "Split Y, my share 'half'", expected: "Full amount counted, flagged", assertion: "Unreadable share is not guessed", severity: "high", assert: "hard",
    run: () => { const t = tx({ amt: 900, split: "Y", his: "half" }); return t.mineP === 90000 && t.flags.includes("missing_share"); } },
  { point: "Split share", kind: "deep valid", input: "Split marker ' y ' (lowercase, spaces), share ₹600 of ₹1,800", expected: "₹600", assertion: "Marker read case- and space-insensitively", severity: "high", assert: "hard",
    run: () => tx({ amt: 1800, split: " y ", his: "₹600" }).mineP === 60000 },

  /* ---------------------------------------------------------------- Excluded rows (rules 1, 2) */
  { point: "Excluded", kind: "deep valid", input: "₹1,000 groceries + ₹5,000 'Transfers' in Nov", expected: "Nov total ₹1,000", assertion: "Transfers are never spending", severity: "critical", assert: "hard",
    run: () => ov(sheet([T({ amt: 1000 }), T({ amt: 5000, cat: "Transfers" })])).totalP === 100000 },
  { point: "Excluded", kind: "deep invalid", input: "Attribution 'his - Bengaluru'", expected: "Counted", assertion: "Only the word 'excluded' in attribution removes a row", severity: "high", assert: "hard",
    run: () => { const t = tx({ amt: 450, attr: "his - Bengaluru" }); return t.excluded === null && t.mineP === 45000; } },
  { point: "Excluded", kind: "boundary high", input: "Split row (share ₹600) whose category is transfers", expected: "₹0 counted", assertion: "Exclusion beats the split share; no partial counting", severity: "critical", assert: "hard",
    run: () => tx({ amt: 1800, cat: "transfers", split: "Y", his: 600 }).mineP === 0 },
  { point: "Excluded", kind: "boundary low", input: "Shopping ₹1,299 with attribution 'brother's (Hyd) - excluded'", expected: "Not in my total and not in the app at all", assertion: "Owner: anything that's not mine is never shown or counted", severity: "critical", assert: "hard",
    run: () => { const m = sheet([T({ amt: 1299, cat: "shopping", attr: "brother's (Hyd) - excluded" })]); return consumptionP(m.txns) === 0 && m.txns.length === 0 && brothersP(m.txns, NOV) === 0; } },
  { point: "Excluded", kind: "garbage", input: "Category '  TRANSFERS ' (caps, spaces)", expected: "Excluded", assertion: "Category matched after trim + lowercase", severity: "critical", assert: "hard",
    run: () => tx({ amt: 5000, cat: "  TRANSFERS " }).excluded === "transfer" },
  { point: "Excluded", kind: "garbage", input: "Category 'transfer' (singular)", expected: "Counted but flagged unknown category", assertion: "A near-miss is not guessed as a transfer; the user is told", severity: "high", assert: "hard",
    run: () => { const t = tx({ amt: 5000, cat: "transfer" }); return t.excluded === null && t.mineP === 500000 && t.flags.includes("unknown_category"); } },
  { point: "Excluded", kind: "deep valid", input: "Excluded rows in Nov", expected: "Not in categories or payment types", assertion: "Every breakdown uses the same counted rows as the total", severity: "critical", assert: "hard",
    run: () => { const o = ov(sheet([T({ amt: 1000 }), T({ amt: 5000, cat: "transfers", pay: "Cash" })])); return o.categories.length === 1 && o.paymentTypes.length === 1 && o.paymentTypes[0]!.id === "credit"; } },

  /* ---------------------------------------------------------------- Refunds */
  { point: "Refunds", kind: "deep valid", input: "₹1,000 spend + ₹99 refund in Nov", expected: "Net ₹901, gross ₹1,000, refunds ₹99", assertion: "Refunds reduce the hero total; categories stay gross", severity: "critical", assert: "hard",
    run: () => { const o = ov(sheet([T({ amt: 1000 })], [["2026-11-05", 99, "Refund", "Amazon", "", ""]])); return o.totalP === 90100 && o.grossP === 100000 && o.refundsP === 9900 && o.categories[0]!.p === 100000; } },
  { point: "Refunds", kind: "deep invalid", input: "₹500 refund linked to a transfer row", expected: "Refund ignored", assertion: "A refund of uncounted spend is not subtracted", severity: "critical", assert: "hard",
    run: () => refundsP(sheet([T({ amt: 1000 }), T({ amt: 500, cat: "transfers" })], [["2026-11-05", 500, "refund", "", "", "3"]])) === 0 },
  { point: "Refunds", kind: "boundary high", input: "Refunds dated 30 Nov and 1 Dec", expected: "Only the 30 Nov one in November", assertion: "Refunds follow the same inclusive period edges", severity: "critical", assert: "hard",
    run: () => refundsP(sheet([], [["2026-11-30", 10, "refund", "", "", ""], ["2026-12-01", 20, "refund", "", "", ""]]), NOV) === 1000 },
  { point: "Refunds", kind: "boundary low", input: "Refund amount written '-99'", expected: "₹99 subtracted (not added)", assertion: "Refund sign is ignored; it always reduces spend", severity: "critical", assert: "hard",
    run: () => netConsumptionP(sheet([T({ amt: 1000 })], [["2026-11-05", "-99", "Refund", "", "", ""]]), NOV) === 90100 },
  { point: "Refunds", kind: "garbage", input: "Refund 'USD 5' and an undated ₹50 refund", expected: "Nov refunds ₹0", assertion: "Foreign or undated refunds never change a month's total", severity: "critical", assert: "hard",
    run: () => refundsP(sheet([], [["2026-11-05", "USD 5", "refund", "", "", ""], ["", 50, "refund", "", "", ""]]), NOV) === 0 },

  /* ---------------------------------------------------------------- Foreign currency */
  { point: "Foreign money", kind: "deep valid", input: "Amount 'USD 23.60'", expected: "₹0 counted, raw text kept, flagged", assertion: "Foreign amounts are never summed as INR", severity: "critical", assert: "hard",
    run: () => { const t = tx({ amt: "USD 23.60" }); return t.mineP === 0 && t.amountP === 0 && t.amountRaw === "USD 23.60" && t.flags.includes("bad_amount"); } },
  { point: "Foreign money", kind: "deep invalid", input: "₹1,000 + 'USD 23.60' + '$10' in Nov", expected: "Nov total ₹1,000", assertion: "Totals include only rupee rows", severity: "critical", assert: "hard",
    run: () => ov(sheet([T({ amt: 1000 }), T({ amt: "USD 23.60" }), T({ amt: "$10" })])).totalP === 100000 },
  { point: "Foreign money", kind: "boundary high", input: "'₹1,250.50' and 'INR 500'", expected: "125050 and 50000 paise", assertion: "Rupee markers are INR, not foreign", severity: "critical", assert: "hard",
    run: () => tx({ amt: "₹1,250.50" }).mineP === 125050 && tx({ amt: "INR 500" }).mineP === 50000 },
  { point: "Foreign money", kind: "boundary low", input: "'23.60 USD' (code after the number)", expected: "₹0, flagged", assertion: "Trailing currency code is still foreign", severity: "critical", assert: "hard",
    run: () => { const t = tx({ amt: "23.60 USD" }); return t.mineP === 0 && t.amountRaw === "23.60 USD"; } },
  { point: "Foreign money", kind: "garbage", input: "Salary 'USD 1000' in Income", expected: "Not income", assertion: "Foreign income is not read as rupees", severity: "critical", assert: "hard",
    run: () => incomeOf([["2026-11-01", "USD 1000", "salary", "", "", ""]]).length === 0 },

  /* ---------------------------------------------------------------- Income kinds */
  { point: "Income", kind: "deep valid", input: "Salary ₹85,000", expected: "Income ₹85,000", assertion: "Earnings count", severity: "critical", assert: "hard",
    run: () => { const i = incomeOf([["2026-11-01", 85000, "salary", "Employer", "", ""]]); return i.length === 1 && i[0]!.amountP === 8500000; } },
  { point: "Income", kind: "deep invalid", input: "Payback, refund, cashback, self transfer, reversal, cash deposit", expected: "None counted as income", assertion: "Money returned or moved is not earnings", severity: "critical", assert: "hard",
    run: () => incomeOf(["Payback (split recovery)", "Refund", "Cashback", "Self transfer", "Reversal", "Cash deposit", "Own account"].map((t) => ["2026-11-02", 1000, t, "", "", ""])).length === 0 },
  { point: "Income", kind: "boundary high", input: "Salary written '-85,000'", expected: "₹85,000 income", assertion: "Sign of an income amount does not flip it", severity: "high", assert: "hard",
    run: () => incomeOf([["2026-11-01", "-85,000", "Salary", "", "", ""]])[0]?.amountP === 8500000 },
  { point: "Income", kind: "boundary low", input: "Salary ₹0", expected: "Not listed", assertion: "Zero rows are not income entries", severity: "low", assert: "hard",
    run: () => incomeOf([["2026-11-01", 0, "salary", "", "", ""]]).length === 0 },
  { point: "Income", kind: "garbage", input: "Blank type with ₹5,000", expected: "Not income", assertion: "Untyped money is not guessed as earnings", severity: "high", assert: "hard",
    run: () => incomeOf([["2026-11-01", 5000, "", "", "", ""]]).length === 0 },
  { point: "Income", kind: "garbage", input: "Income header with two Amount columns", expected: "No income read (layout unknown)", assertion: "Ambiguous columns are never guessed", severity: "high", assert: "hard",
    run: () => discoverIncomeLayout(["Date", "Amount", "Amount (INR)", "Type"]) === null },
  { point: "Income", kind: "deep valid", input: "Refund in Income", expected: "Subtracted from spend, not income", assertion: "A refund is never counted twice (as income and as lower spend)", severity: "critical", assert: "hard",
    run: () => { const m = sheet([T({ amt: 1000 })], [["2026-11-05", 99, "refund", "", "", ""]]); return m.income.length === 0 && m.refunds.length === 1; } },

  /* ---------------------------------------------------------------- Payment type */
  { point: "Payment type", kind: "deep valid", input: "'HSBC credit card xx1111', 'Axis Bank UPI (A/c XX2222)', 'Cash'", expected: "credit, upi, cash", assertion: "Bank alert wording maps to the right type", severity: "high", assert: "hard",
    run: () => paymentType("HSBC credit card xx1111") === "credit" && paymentType("Axis Bank UPI (A/c XX2222)") === "upi" && paymentType("Cash") === "cash" },
  { point: "Payment type", kind: "deep valid", input: "'BBPS bill pay', 'HDFC net banking', 'MB/IB'", expected: "bank for all", assertion: "Bills and net banking group together", severity: "high", assert: "hard",
    run: () => ["BBPS bill pay", "HDFC net banking", "MB/IB"].every((p) => paymentType(p) === "bank") },
  { point: "Payment type", kind: "deep invalid", input: "'unknown (no bank alert email)' and ''", expected: "unknown", assertion: "No alert → not shown, never a guessed card", severity: "high", assert: "hard",
    run: () => paymentType("unknown (no bank alert email)") === "unknown" && paymentType("") === "unknown" },
  { point: "Payment type", kind: "boundary high", input: "'Axis credit card on UPI' (RuPay credit via UPI)", expected: "credit", assertion: "Credit card wins over the UPI rail (it is card debt)", severity: "high", assert: "hard",
    run: () => paymentType("Axis credit card on UPI") === "credit" },
  { point: "Payment type", kind: "boundary low", input: "'Card on file with Apple', 'POS xx9999', 'UPI autopay'", expected: "card, debit, upi", assertion: "Partial wording still lands in the nearest honest bucket", severity: "high", assert: "hard",
    run: () => paymentType("Card on file with Apple") === "card" && paymentType("POS xx9999") === "debit" && paymentType("UPI autopay") === "upi" },
  { point: "Payment type", kind: "garbage", input: "'paid somehow', 'Cashback credited'", expected: "unknown for both", assertion: "Ambiguous text is not guessed; 'cashback' is not cash", severity: "high", assert: "hard",
    run: () => paymentType("paid somehow") === "unknown" && paymentType("Cashback credited") === "unknown" },
  { point: "Payment type", kind: "deep valid", input: "UPI ₹300, card ₹500, UPI ₹200", expected: "UPI ₹500 (2), Credit card ₹500 (1), UPI listed first", assertion: "Per-type totals add up exactly, fixed order", severity: "critical", assert: "hard",
    run: () => { const r = paymentTypeTotals([{ payment: "Axis UPI", p: 30000 }, { payment: "HSBC credit card", p: 50000 }, { payment: "Axis UPI", p: 20000 }]); return r.length === 2 && r[0]!.id === "upi" && r[0]!.p === 50000 && r[0]!.count === 2 && r[1]!.p === 50000; } },
  { point: "Payment type", kind: "boundary high", input: "Split row ₹1,800 (my share ₹600) on credit card", expected: "Credit card ₹600", assertion: "Payment breakdown uses my share, matching the total", severity: "critical", assert: "hard",
    run: () => { const o = ov(sheet([T({ amt: 1800, split: "Y", his: 600 }), T({ amt: 400, pay: "Cash" })])); return o.paymentTypes.reduce((a, x) => a + x.p, 0) === o.grossP && o.paymentTypes.find((x) => x.id === "credit")?.p === 60000; } },

  /* ---------------------------------------------------------------- Owed / outstanding */
  { point: "Outstanding", kind: "deep valid", input: "Owed share ₹600, settled ₹200, balance ₹400", expected: "Others owe me ₹400; settled ₹200", assertion: "Outstanding is the balance, settled tracked apart", severity: "critical", assert: "hard",
    run: () => { const o = outstanding(sheet([], [], [S({ share: 600, settled: 200, bal: 400, status: "partially paid" })]).splits); return o.owedToMeP === 40000 && o.owedSettledP === 20000 && o.owedToMeCount === 1; } },
  { point: "Outstanding", kind: "deep invalid", input: "Overpaid: balance −₹100", expected: "Owed ₹0 (not −₹100)", assertion: "Overpayment never cancels other people's debts", severity: "critical", assert: "hard",
    run: () => outstanding(sheet([], [], [S({ share: 600, settled: 700, bal: -100, status: "paid" }), S({ name: "Priya", share: 300, bal: 300 })]).splits).owedToMeP === 30000 },
  { point: "Outstanding", kind: "deep valid", input: "Arjun owes me ₹600; I owe Rohan ₹200 ('I Owe ')", expected: "Owed to me ₹600 and I owe ₹200, separately", assertion: "The two directions are never netted into one number", severity: "critical", assert: "hard",
    run: () => { const o = outstanding(sheet([], [], [S({}), S({ name: "Rohan", dir: "I Owe ", share: 200, bal: 200, paidBy: "Rohan" })]).splits); return o.owedToMeP === 60000 && o.iOweP === 20000; } },
  { point: "Outstanding", kind: "boundary high", input: "Rohan owes me ₹1,225; I owe Rohan ₹1,500", expected: "Rohan net −₹275", assertion: "Per-person net uses both directions", severity: "critical", assert: "hard",
    run: () => { const { people } = personBalances(sheet([], [], [S({ name: "Rohan", share: 1225, bal: 1225 }), S({ name: "Rohan", dir: "i owe", share: 1500, bal: 1500, paidBy: "Rohan" })]).splits); return people.length === 1 && people[0]!.netP === -27500; } },
  { point: "Outstanding", kind: "boundary low", input: "Share marked 'removed' with ₹600 balance", expected: "Not in any total", assertion: "People taken off a split owe nothing", severity: "critical", assert: "hard",
    run: () => outstanding(sheet([], [], [S({ status: "removed" }), S({ name: "Priya", share: 100, bal: 100 })]).splits).owedToMeP === 10000 },
  { point: "Outstanding", kind: "garbage", input: "Balance 'abc'", expected: "₹0 outstanding, flagged malformed", assertion: "Unreadable balance is not guessed", severity: "critical", assert: "hard",
    run: () => { const m = sheet([], [], [S({ bal: "abc" })]); return outstanding(m.splits).owedToMeP === 0 && m.issues.some((i) => i.kind === "malformed_row" && i.tab === "Splits"); } },
  { point: "Outstanding", kind: "garbage", input: "Name '?' owes ₹300", expected: "Still in 'others owe me', counted as unnamed", assertion: "Unnamed money is not dropped", severity: "high", assert: "hard",
    run: () => { const o = outstanding(sheet([], [], [S({ name: "?", share: 300, bal: 300 })]).splits); return o.owedToMeP === 30000 && o.unnamedCount === 1; } },
  { point: "Outstanding", kind: "deep valid", input: "'Ánanya' owes ₹300; 'ananya ' owes ₹200", expected: "One person, ₹500", assertion: "Names differing by accent/case/space merge", severity: "high", assert: "hard",
    run: () => { const { people } = personBalances(sheet([], [], [S({ name: "Ánanya", share: 300, bal: 300 }), S({ name: "ananya ", share: 200, bal: 200 })]).splits); return people.length === 1 && people[0]!.theyOweMeP === 50000; } },

  /* ---------------------------------------------------------------- Aging */
  { point: "Aging", kind: "deep valid", input: "Owed ₹500 from 10 Nov, today 5 Dec", expected: "8–30 days bucket", assertion: "Age = days since the expense date", severity: "high", assert: "hard",
    run: () => agingAt("2026-11-10", TODAY) === "8-30" },
  { point: "Aging", kind: "boundary low", input: "7 days old vs 8 days old", expected: "0–7 vs 8–30", assertion: "Bucket edges are inclusive with no gap", severity: "high", assert: "hard",
    run: () => agingAt("2026-11-28", TODAY) === "0-7" && agingAt("2026-11-27", TODAY) === "8-30" },
  { point: "Aging", kind: "boundary high", input: "60 days old vs 61 days old", expected: "31–60 vs 60+", assertion: "Oldest bucket starts at 61", severity: "high", assert: "hard",
    run: () => agingAt("2026-10-06", TODAY) === "31-60" && agingAt("2026-10-05", TODAY) === "60+" },
  { point: "Aging", kind: "deep invalid", input: "'i owe' ₹1,500 and a fully paid share", expected: "Neither aged", assertion: "Aging covers only money still owed to me", severity: "high", assert: "hard",
    run: () => { const r = aging(sheet([], [], [S({ dir: "i owe", share: 1500, bal: 1500, paidBy: "Rohan" }), S({ settled: 600, bal: 0, status: "paid" })]), TODAY); return r.buckets.every((b) => b.count === 0) && r.undated === 0; } },
  { point: "Aging", kind: "deep valid", input: "Mixed shares incl. one marked 'paid' that still shows ₹100", expected: "Aging total = 'others owe me' total", assertion: "Aging and the headline use one definition of owed", severity: "critical", assert: "hard",
    run: () => { const m = sheet([], [], [S({ date: "2026-08-01" }), S({ name: "Priya", date: "2026-11-30", share: 300, bal: 300 }), S({ name: "Dev", share: 400, settled: 300, bal: 100, status: "paid" }), S({ name: "Neha", settled: 600, bal: 0, status: "paid" })]);
      return aging(m, TODAY).buckets.reduce((a, b) => a + b.p, 0) === outstanding(m.splits).owedToMeP && outstanding(m.splits).owedToMeP === 100000; } },
  { point: "Aging", kind: "garbage", input: "Owed share with date 'someday', no linked bill", expected: "Counted as undated, not bucketed", assertion: "No invented age", severity: "low", assert: "hard",
    run: () => { const r = aging(sheet([], [], [S({ date: "someday" })]), TODAY); return r.undated === 1 && r.buckets.every((b) => b.count === 0); } },
  { point: "Aging", kind: "boundary low", input: "Share dated in the future (10 Dec, today 5 Dec)", expected: "0–7 bucket", assertion: "Negative ages clamp to 0, never dropped", severity: "low", assert: "hard",
    run: () => agingAt("2026-12-10", TODAY) === "0-7" },

  /* ---------------------------------------------------------------- Period boundaries (IST) */
  { point: "Period", kind: "deep valid", input: "Spends on 1 Nov and 30 Nov", expected: "Both in November", assertion: "Month start and end are inclusive", severity: "critical", assert: "hard",
    run: () => ov(sheet([T({ date: "2026-11-01", amt: 100 }), T({ date: "2026-11-30", amt: 200 })])).totalP === 30000 },
  { point: "Period", kind: "deep invalid", input: "Spends on 31 Oct and 1 Dec", expected: "Not in November", assertion: "Neighbouring days never leak in", severity: "critical", assert: "hard",
    run: () => ov(sheet([T({ date: "2026-10-31", amt: 100 }), T({ date: "2026-12-01", amt: 200 })])).totalP === 0 },
  { point: "Period", kind: "boundary high", input: "Instant 30 Nov 23:59:59 IST (18:29:59 UTC)", expected: "30 Nov", assertion: "Calendar day is taken in IST, not UTC", severity: "critical", assert: "hard",
    run: () => istDate(new Date("2026-11-30T18:29:59Z")) === "2026-11-30" && istDate(new Date("2026-11-30T18:30:00Z")) === "2026-12-01" },
  { point: "Period", kind: "boundary low", input: "Date cell 1 Nov 00:00 IST (31 Oct 18:30 UTC)", expected: "Counted in November", assertion: "A midnight-IST spend is not pushed into the previous month", severity: "critical", assert: "hard",
    run: () => parseDateCell(new Date("2026-10-31T18:30:00Z")) === "2026-11-01" && inPeriod(parseDateCell(new Date("2026-10-31T18:30:00Z")), NOV.start, NOV.end) },
  { point: "Period", kind: "garbage", input: "₹300 row dated 'not a date'", expected: "In no month's total", assertion: "Undated money is never placed in a period", severity: "critical", assert: "hard",
    run: () => ov(sheet([T({ date: "not a date", amt: 300 }), T({ amt: 100 })])).totalP === 10000 && !inPeriod(null, "2026-11-01", "2026-11-30") },
  { point: "Period", kind: "boundary high", input: "Month end for Feb 2028, Nov 2026", expected: "29 Feb 2028, 30 Nov 2026", assertion: "Leap years and 30-day months", severity: "high", assert: "hard",
    run: () => monthEnd("2028-02") === "2028-02-29" && monthEnd("2026-11") === "2026-11-30" && monthEnd("2026-02") === "2026-02-28" },
  { point: "Period", kind: "garbage", input: "Custom range 30 Nov → 1 Nov (backwards)", expected: "1–30 Nov", assertion: "Backwards ranges are swapped, not empty", severity: "low", assert: "hard",
    run: () => { const p = customPeriod("2026-11-30", "2026-11-01"); return p.start === "2026-11-01" && p.end === "2026-11-30"; } },

  /* ---------------------------------------------------------------- Category / subcategory */
  { point: "Category rules", kind: "deep valid", input: "'local travel - cabs'", expected: "Local travel › cabs", assertion: "Explicit subcategory under a known category", severity: "high", assert: "hard",
    run: () => { const c = parseCategory("local travel - cabs"); return c.category === "local travel" && c.sub === "cabs"; } },
  { point: "Category rules", kind: "deep valid", input: "'food' and 'transport'", expected: "food & delivery, local travel", assertion: "Owner's aliases map to known categories", severity: "high", assert: "hard",
    run: () => parseCategory("food").category === "food & delivery" && parseCategory("Transport").category === "local travel" },
  { point: "Category rules", kind: "deep invalid", input: "'misc stuff - snacks' (unknown base)", expected: "Kept as 'misc stuff - snacks', no subcategory, flagged, still counted", assertion: "Unknown categories are not forced into a known one", severity: "high", assert: "hard",
    run: () => { const c = parseCategory("misc stuff - snacks"); const t = tx({ cat: "misc stuff - snacks", amt: 150 }); return c.category === "misc stuff - snacks" && c.sub === null && t.flags.includes("unknown_category") && t.mineP === 15000; } },
  { point: "Category rules", kind: "boundary high", input: "'food > ice cream' (alias + subcategory)", expected: "food & delivery › ice cream", assertion: "Alias is applied before the subcategory split", severity: "low", assert: "hard",
    run: () => { const c = parseCategory("food > ice cream"); return c.category === "food & delivery" && c.sub === "ice cream"; } },
  { point: "Category rules", kind: "boundary low", input: "Blank category, ₹200", expected: "Counted under 'other', not flagged unknown", assertion: "Blank is uncategorised spend, still in the total", severity: "high", assert: "hard",
    run: () => { const o = ov(sheet([T({ cat: "", amt: 200 })])); return o.totalP === 20000 && o.categories[0]!.category === "other" && !tx({ cat: "" }).flags.includes("unknown_category"); } },
  { point: "Category rules", kind: "deep valid", input: "Local travel: merchant 'Uber' ₹300, raw 'IOCL PETROL' ₹500", expected: "cabs ₹300, EV charging & fuel ₹500", assertion: "Subcategory derived from merchant text", severity: "low", assert: "hard",
    run: () => { const v = categoryView(sheet([T({ cat: "local travel", merchant: "Uber", amt: 300 }), T({ cat: "local travel", merchant: "Pump", raw: "IOCL PETROL", amt: 500 })]), "local travel", NOV, TODAY);
      return v.subcategories.find((s) => s.name === "Cabs")?.p === 30000 && v.subcategories.find((s) => s.name === "EV charging & fuel")?.p === 50000; } },
  { point: "Category rules", kind: "boundary high", input: "Food & delivery: one 'ice cream' sub ₹120 + one plain ₹380", expected: "Ice cream ₹120 + Everything else ₹380 = total ₹500", assertion: "Subcategory slices always add up to the category total", severity: "critical", assert: "hard",
    run: () => { const v = categoryView(sheet([T({ cat: "food & delivery - ice cream", amt: 120 }), T({ cat: "food & delivery", amt: 380 })]), "food & delivery", NOV, TODAY);
      return v.totalP === 50000 && v.subcategories.reduce((a, s) => a + s.p, 0) === v.totalP && v.subcategories.find((s) => s.name === "Everything else")?.p === 38000; } },
  { point: "Category rules", kind: "garbage", input: "Category 'excluded (brother's) / gift'", expected: "Excluded", assertion: "A subcategory never sneaks a not-mine row back into totals", severity: "critical", assert: "hard",
    run: () => { const t = tx({ cat: "excluded (brother's) / gift", amt: 999 }); return t.excluded === "brother" && t.mineP === 0; } },

  /* ---------------------------------------------------------------- UPI settle-up link */
  { point: "UPI link", kind: "deep valid", input: "₹1,050 to vishu@okaxis", expected: "am=1050.00, cu=INR", assertion: "Amount always has two decimals in rupees", severity: "critical", assert: "hard",
    run: () => link(105000) === "upi://pay?pa=vishu%40okaxis&pn=Vishu&am=1050.00&cu=INR" },
  { point: "UPI link", kind: "boundary high", input: "Exactly ₹1,00,000", expected: "Link with am=100000.00", assertion: "The P2P cap itself is allowed", severity: "critical", assert: "hard",
    run: () => link(1_00_000_00)?.includes("&am=100000.00&") === true },
  { point: "UPI link", kind: "boundary high", input: "₹1,00,000.01", expected: "No link", assertion: "One paisa over the cap is refused, not trimmed", severity: "critical", assert: "hard",
    run: () => link(1_00_000_01) === null },
  { point: "UPI link", kind: "boundary low", input: "1 paisa", expected: "am=0.01", assertion: "Smallest amount is exact", severity: "critical", assert: "hard",
    run: () => link(1)?.includes("&am=0.01&") === true },
  { point: "UPI link", kind: "deep invalid", input: "VPA 'vishu', 'vishu@ok axis', 'vishu@123'", expected: "No link", assertion: "Bad UPI IDs are refused (money must not go astray)", severity: "critical", assert: "hard",
    run: () => ["vishu", "vishu@ok axis", "vishu@123"].every((vpa) => link(100, { vpa }) === null) },
  { point: "UPI link", kind: "garbage", input: "Amount −₹500 or NaN", expected: "No link", assertion: "Nonsense amounts never become a pay request", severity: "critical", assert: "hard",
    run: () => link(-50000) === null && link(NaN) === null },
  { point: "UPI link", kind: "deep valid", input: "Note 'Goa trip & dinner'", expected: "tn=Goa%20trip%20%26%20dinner", assertion: "Note is URL-encoded so '&' cannot inject a parameter", severity: "high", assert: "hard",
    run: () => link(100, { note: "Goa trip & dinner" })?.endsWith("&tn=Goa%20trip%20%26%20dinner") === true },
  { point: "UPI link", kind: "garbage", input: "Note 'x&am=1' trying to override the amount", expected: "Only one am= (the real amount)", assertion: "A note can never change the amount", severity: "critical", assert: "hard",
    run: () => { const l = link(50000, { note: "x&am=1" })!; return l.split("am=").length === 2 && l.includes("&am=500.00&"); } },
  { point: "UPI link", kind: "boundary low", input: "Name '<>' (nothing printable), VPA with spaces around", expected: "pn=Broke%20Meter, VPA trimmed", assertion: "Safe fallbacks rather than an empty or broken field", severity: "low", assert: "hard",
    run: () => link(100, { vpa: "  a.b@ybl ", name: "<>" }) === "upi://pay?pa=a.b%40ybl&pn=Broke%20Meter&am=1.00&cu=INR" },
];
