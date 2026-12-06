/**
 * Regression cases for the bugs the eval makers found (17 Nov 2026). Each was confirmed by a maker,
 * fixed in the code, and is pinned here so it can't come back.
 */
import type { EvalCase } from "./cases";
import { guessMapping, toImportRows, type Cell } from "../importParse";
import { discoverIncomeLayout, parseIncome, parseTxn } from "../model";
import { BudgetPlanSchema, EMPTY_PLAN } from "../budget";
import { computeEvents, composeMessage, DEFAULT_PREFS } from "../notify";
import { parseSheet } from "../model";
import { daypartOf, parseTimeTag } from "../timeAnalysis";
import { ExpenseInput, toRow } from "../server/expenseHandlers";
import { CSRF_HEADER, sameOrigin } from "../server/http";

const imp = (r: Cell[][], neg = true) => toImportRows(r, 0, guessMapping(r[0]!.map(String)), { negativeIsSpend: neg });
const AMT = ["Date", "Description", "Amount"];
const TYPED = ["Date", "Description", "Amount", "Type"];
const BANK = ["Txn Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
const INCOME_HEADER = ["Date", "Amount", "Type", "From", "Notes", "Transactions row"];
const earns = (type: string) => parseIncome({ header: INCOME_HEADER, rows: [{ row: 2, v: ["2026-11-05", 1000, type, "Me", "", ""] }] }, discoverIncomeLayout(INCOME_HEADER)).length === 1;
const notes = (n: string) => {
  const r = toRow(ExpenseInput.parse({ date: "2026-11-01", amount: "100", merchant: "X", category: "groceries", notes: n }));
  return "error" in r ? null : String(r.notes);
};
const amountOk = (a: string) => !("error" in toRow(ExpenseInput.parse({ date: "2026-11-01", amount: a, merchant: "X", category: "groceries" })));
const csrf = (origin: string) => sameOrigin(new Request("https://app.test/api/x", { method: "POST", headers: { [CSRF_HEADER]: "1", host: "app.test", origin, "x-forwarded-proto": "https" } }));
const sheet = (rows: unknown[][]) => parseSheet({ ok: true, fetchedAt: "2026-12-01T05:00:00Z", writesEnabled: false, transactions: rows.map((v, i) => ({ row: i + 2, v })), income: { header: INCOME_HEADER, rows: [] }, splits: [], pendingMirror: [] } as never, {});
const NOV_SPEND = sheet([["2026-11-10", 1500, "Shop", "shopping", "UPI", "", "", "", "", "", "", "", "", "", ""]]);
const DEC1 = new Date(Date.parse("2026-12-01T10:00:00+05:30"));
const recapKeys = (budget: typeof EMPTY_PLAN) =>
  computeEvents({ model: NOV_SPEND, now: DEC1, prefs: structuredClone(DEFAULT_PREFS), sentKeys: new Set(), envWritesEnabled: false, graceMinutes: 45, budget } as never).filter((e) => e.type === 8).map((e) => e.key);

export const FIX_CASES: EvalCase[] = [
  /* Import direction */
  { point: "Fix: import", kind: "boundary high", input: "Single Amount '500 Dr', narration 'Salary advance EMI'", expected: "₹500 spend", assertion: "An explicit Dr marker beats refund/salary words in the narration", severity: "critical", assert: "hard",
    run: () => imp([AMT, ["2026-11-01", "Salary advance EMI", "500 Dr"]]).rows[0]?.amount === "500" },
  { point: "Fix: import", kind: "deep valid", input: "Type column 'DEBIT' (also 'Debit', 'D')", expected: "₹500 spend each", assertion: "Full words and single letters in a Type column are read", severity: "critical", assert: "hard",
    run: () => ["DEBIT", "Debit", "D"].every((t) => imp([TYPED, ["2026-11-01", "Zepto", "500", t]]).rows[0]?.amount === "500") },
  { point: "Fix: import", kind: "deep invalid", input: "Type column 'CREDIT' / 'C'", expected: "Skipped as incoming", assertion: "Credits are never spend", severity: "critical", assert: "hard",
    run: () => ["CREDIT", "C"].every((t) => imp([TYPED, ["2026-11-01", "Zepto", "500", t]]).skippedIncoming === 1) },
  { point: "Fix: import", kind: "boundary low", input: "Single Amount '500CR' (no space)", expected: "Skipped as incoming", assertion: "A Cr suffix with no space still marks a credit", severity: "critical", assert: "hard",
    run: () => { const p = imp([AMT, ["2026-11-01", "Cashback", "500CR"]]); return p.rows.length === 0 && p.skippedIncoming === 1; } },
  { point: "Fix: import", kind: "boundary low", input: "Single Amount '500DR' (no space)", expected: "₹500 spend", assertion: "A Dr suffix with no space is a debit and the amount is clean", severity: "critical", assert: "hard",
    run: () => imp([AMT, ["2026-11-01", "Zepto", "500DR"]], false).rows[0]?.amount === "500" },
  { point: "Fix: import", kind: "garbage", input: "Withdrawal column '-500'", expected: "₹500 spend", assertion: "A stray minus in a money-out column doesn't reach the server as -500", severity: "high", assert: "hard",
    run: () => imp([BANK, ["01/11/2026", "UPI/1/ZEPTO/z@ybl", "-500", "", ""]]).rows[0]?.amount === "500" },

  /* Income */
  { point: "Fix: income", kind: "deep invalid", input: "Income types 'Self-transfer', 'Cash back', 'Cash-back', 'transfer to self', 'Own-account transfer'", expected: "None counted as earnings", assertion: "Separators don't let self-transfers or cashback inflate income", severity: "critical", assert: "hard",
    run: () => ["Self-transfer", "Cash back", "Cash-back", "transfer to self", "Own-account transfer", "Own a/c transfer"].every((t) => !earns(t)) },
  { point: "Fix: income", kind: "deep valid", input: "Income type 'Salary' and 'Freelance'", expected: "Counted", assertion: "The wider filter doesn't drop real income", severity: "critical", assert: "hard",
    run: () => earns("Salary") && earns("Freelance") && earns("Interest") },

  /* Foreign split */
  { point: "Fix: money", kind: "boundary high", input: "B = 'USD 50', split Y, my share 25", expected: "Counts ₹0 (foreign, flagged)", assertion: "A typed share never turns a foreign amount into rupees", severity: "critical", assert: "hard",
    run: () => { const t = parseTxn({ row: 2, v: ["2026-11-10", "USD 50", "Claude", "subscriptions", "card", "", "", "Y", "", 25, "", "", "", "", ""] }, []); return t.mineP === 0 && t.flags.includes("bad_amount"); } },

  /* Typed notes and amounts */
  { point: "Fix: input", kind: "garbage", input: "Notes '[[time x]time 10:00 transaction IST]'", expected: "No time tag left", assertion: "Nested tags can't sneak a verified time past the strip", severity: "high", assert: "hard",
    run: () => !/\[\s*time/i.test(notes("[[time x]time 10:00 transaction IST]") ?? "[time") },
  { point: "Fix: input", kind: "deep invalid", input: "Amount 'USD 0' and 'USD 1,,,'", expected: "Refused", assertion: "Foreign amounts must be a real number above zero", severity: "high", assert: "hard",
    run: () => !amountOk("USD 0") && !amountOk("USD 1,,,") },
  { point: "Fix: input", kind: "deep valid", input: "Amount 'USD 23.60', '$1,250.50', 'EUR 1,00,000'", expected: "Accepted", assertion: "The stricter check still takes normal foreign amounts", severity: "high", assert: "hard",
    run: () => amountOk("USD 23.60") && amountOk("$1,250.50") && amountOk("EUR 1,00,000") },

  /* CSRF scheme */
  { point: "Fix: CSRF", kind: "boundary low", input: "Origin http://app.test on an https site", expected: "Blocked", assertion: "Scheme must match, not just the host", severity: "high", assert: "hard",
    run: () => !csrf("http://app.test") && csrf("https://app.test") },

  /* Time tags */
  { point: "Fix: time", kind: "garbage", input: "'[time12:28 order IST]' (no space)", expected: "Malformed (flagged), not ignored", assertion: "A broken tag is counted as malformed so Instinct's format drift is visible", severity: "low", assert: "hard",
    run: () => parseTimeTag("[time12:28 order IST]").status === "malformed" && parseTimeTag("[timeline]").status === "none" },
  { point: "Fix: time", kind: "garbage", input: "daypartOf(NaN) / 1440 / -1", expected: "Refused (error)", assertion: "No silent 'midnight' for bad minutes", severity: "low", assert: "hard",
    run: () => [NaN, 1440, -1].every((m) => { try { daypartOf(m); return false; } catch { return true; } }) },

  /* Budget */
  { point: "Fix: budget", kind: "deep invalid", input: "1 Dec, no plan set, spending in November", expected: "No new-month recap", assertion: "No budget push for someone without a plan", severity: "high", assert: "hard",
    run: () => recapKeys(EMPTY_PLAN).length === 0 },
  { point: "Fix: budget", kind: "deep valid", input: "1 Dec, plan with a ₹10,000 shopping limit", expected: "Recap t8:month:2026-12", assertion: "Users with a plan still get the recap", severity: "high", assert: "hard",
    run: () => recapKeys({ ...EMPTY_PLAN, categories: { shopping: 1000000 } }).includes("t8:month:2026-12") },
  { point: "Fix: budget", kind: "deep invalid", input: "Plan with both ₹100 and 10% savings goals", expected: "Rejected", assertion: "One kind of savings goal, as the editor offers", severity: "low", assert: "hard",
    run: () => !BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, savingsGoalP: 100, savingsGoalPct: 10 }).success && BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, savingsGoalPct: 10 }).success },
  { point: "Fix: budget", kind: "boundary high", input: "Hidden details, shopping over its limit", expected: "Title names no category", assertion: "Lock screen shows nothing personal when details are hidden", severity: "critical", assert: "hard",
    run: () => { const m = composeMessage(8, [{ type: 8, key: "t8:x", label: "Shopping", amountP: 150000, detail: "over" }], true); return !m.title.includes("Shopping") && !/₹/.test(m.title + m.body); } },
];
