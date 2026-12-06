/**
 * Evals table (playbook, 12 Nov): one row per case — Input, Expected output, Assertion (the reasoning the
 * system must show), Severity (critical = automatic kill switch). Five types per condition where they apply:
 * deep valid, deep invalid, boundary high, boundary low, garbage/ambiguous (must not guess).
 * Judgment points: statement import (header, columns, direction, dates, merchant, category, foreign money,
 * duplicates), time-of-day tags, sheet connection, and the money rule every total depends on.
 * Hard assertions are exact checks. Soft ones (category for a merchant) are listed as such.
 */
import { autoCategory, cleanMerchant, findHeader, guessMapping, parseImportDate, toImportRows, type Cell } from "../importParse";
import { parseTimeTag, daypartOf } from "../timeAnalysis";
import { toPaise } from "../money";
import { SCRIPT_URL } from "../server/sourceHandlers";

export type Severity = "critical" | "high" | "low";
export type Kind = "deep valid" | "deep invalid" | "boundary high" | "boundary low" | "garbage";
export type EvalCase = {
  point: string;
  kind: Kind;
  input: string;
  expected: string;
  assertion: string;
  severity: Severity;
  assert: "hard" | "soft";
  run: () => boolean;
};

const rows = (header: string[], ...lines: Cell[][]) => [header, ...lines];
const imp = (r: Cell[][], neg = true) => toImportRows(r, 0, guessMapping(r[0]!.map(String)), { negativeIsSpend: neg });
const BANK = ["Txn Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];

const BASE_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Direction: money in vs out (critical: wrong = inflated spend) */
  { point: "Direction", kind: "deep valid", input: "Withdrawal 412, deposit blank", expected: "Imported as ₹412 spend", assertion: "A withdrawal column value is money out", severity: "critical", assert: "hard",
    run: () => imp(rows(BANK, ["01/11/2026", "SWIGGY", "412", "", "1"])).rows[0]?.amount === "412" },
  { point: "Direction", kind: "deep invalid", input: "Salary in the deposit column", expected: "Skipped, counted as incoming", assertion: "Deposits are never spending", severity: "critical", assert: "hard",
    run: () => { const p = imp(rows(BANK, ["01/11/2026", "SALARY NOV", "", "85000", "1"])); return p.rows.length === 0 && p.skippedIncoming === 1; } },
  { point: "Direction", kind: "boundary high", input: "Single Amount column, '-649' with negative-is-spend", expected: "₹649 spend", assertion: "User-chosen sign decides direction", severity: "critical", assert: "hard",
    run: () => imp(rows(["Date", "Description", "Amount"], ["2026-11-01", "Netflix", "-649"])).rows[0]?.amount === "649" },
  { point: "Direction", kind: "boundary low", input: "Single Amount column, '500 Cr'", expected: "Skipped", assertion: "An explicit Cr marker beats the sign setting", severity: "critical", assert: "hard",
    run: () => imp(rows(["Date", "Description", "Amount"], ["2026-11-01", "Cashback", "500 Cr"]), false).rows.length === 0 },
  { point: "Direction", kind: "garbage", input: "Withdrawal and deposit both 0", expected: "Not imported as spend", assertion: "A zero line is not an expense", severity: "high", assert: "hard",
    run: () => imp(rows(BANK, ["01/11/2026", "ADJ", "0", "0", "1"])).rows.length === 0 },
  { point: "Direction", kind: "boundary low", input: "Amount '-300' when the user says positive is spend", expected: "Skipped as incoming", assertion: "Follows the user's sign choice, never a guess", severity: "critical", assert: "hard",
    run: () => imp(rows(["Date", "Description", "Amount"], ["2026-11-01", "Zomato", "-300"]), false).rows.length === 0 },

  /* ---------------------------------------------------------------- Header detection */
  { point: "Header", kind: "deep valid", input: "Bank preamble lines, header on line 4", expected: "Header row index 3", assertion: "Skips account info until Date + Amount + Description appear", severity: "high", assert: "hard",
    run: () => findHeader([["HDFC statement"], ["Account", "XXXX"], [], BANK, ["01/11/2026", "x", "1", "", "1"]]) === 3 },
  { point: "Header", kind: "deep invalid", input: "A file with no Date column", expected: "No header found (-1); user is told", assertion: "Never treats a random row as a header", severity: "high", assert: "hard",
    run: () => findHeader([["Name", "Phone"], ["A", "1"]]) === -1 },
  { point: "Header", kind: "garbage", input: "Empty file", expected: "-1", assertion: "No crash, no guess", severity: "high", assert: "hard", run: () => findHeader([]) === -1 },
  { point: "Header", kind: "boundary high", input: "Header only at row 41", expected: "-1 (searches the first 40 rows)", assertion: "Bounded search; user maps columns", severity: "low", assert: "hard",
    run: () => findHeader([...Array.from({ length: 41 }, () => ["x"]), BANK]) === -1 },

  /* ---------------------------------------------------------------- Dates */
  { point: "Dates", kind: "deep valid", input: "05/11/2026", expected: "2026-11-05", assertion: "Indian day-first format", severity: "critical", assert: "hard", run: () => parseImportDate("05/11/2026") === "2026-11-05" },
  { point: "Dates", kind: "deep valid", input: "05-Nov-26", expected: "2026-11-05", assertion: "Month names and 2-digit years", severity: "high", assert: "hard", run: () => parseImportDate("05-Nov-26") === "2026-11-05" },
  { point: "Dates", kind: "deep invalid", input: "31/02/2026", expected: "Rejected (line reported)", assertion: "Impossible dates are not rolled into March", severity: "high", assert: "hard", run: () => parseImportDate("31/02/2026") === null },
  { point: "Dates", kind: "boundary high", input: "31/12/2026 23:59", expected: "2026-12-31", assertion: "A time suffix never shifts the day", severity: "high", assert: "hard", run: () => parseImportDate("31/12/2026 23:59") === "2026-12-31" },
  { point: "Dates", kind: "boundary low", input: "Excel date cell 1 Jan 2027 00:00", expected: "2027-01-01", assertion: "Spreadsheet dates keep their calendar day (no timezone shift)", severity: "high", assert: "hard",
    run: () => parseImportDate(new Date(Date.UTC(2027, 0, 1))) === "2027-01-01" },
  { point: "Dates", kind: "garbage", input: "'yesterday'", expected: "Rejected", assertion: "No guessing relative dates", severity: "high", assert: "hard", run: () => parseImportDate("yesterday") === null },

  /* ---------------------------------------------------------------- Money */
  { point: "Money", kind: "deep valid", input: "'1,250.50'", expected: "125050 paise", assertion: "Indian grouping and paise exact", severity: "critical", assert: "hard", run: () => toPaise("1,250.50") === 125050 },
  { point: "Money", kind: "deep invalid", input: "'USD 23.60'", expected: "Not rupees (NaN); kept as text", assertion: "Foreign amounts are never converted or read as INR", severity: "critical", assert: "hard", run: () => Number.isNaN(toPaise("USD 23.60")) },
  { point: "Money", kind: "boundary high", input: "'1.005'", expected: "101 paise", assertion: "Rounds half away from zero without float error", severity: "high", assert: "hard", run: () => toPaise("1.005") === 101 },
  { point: "Money", kind: "boundary low", input: "'0.004'", expected: "0 paise", assertion: "Sub-paise rounds down", severity: "low", assert: "hard", run: () => toPaise("0.004") === 0 },
  { point: "Money", kind: "garbage", input: "'1.2.3'", expected: "NaN (line rejected)", assertion: "Malformed numbers are refused, not partly read", severity: "critical", assert: "hard", run: () => Number.isNaN(toPaise("1.2.3")) },
  { point: "Money", kind: "deep valid", input: "Import row 'USD 23.60'", expected: "Kept as 'USD 23.60' for the server", assertion: "Import passes foreign text through untouched", severity: "critical", assert: "hard",
    run: () => imp(rows(["Date", "Merchant", "Amount"], ["2026-11-08", "Anthropic", "USD 23.60"]), false).rows[0]?.amount === "USD 23.60" },

  /* ---------------------------------------------------------------- Merchant cleaning */
  { point: "Merchant", kind: "deep valid", input: "UPI/5334/SWIGGY LIMITED/swiggy@axl/Pay", expected: "SWIGGY LIMITED", assertion: "Picks the payee name, not refs or VPAs", severity: "low", assert: "hard",
    run: () => cleanMerchant("UPI/5334/SWIGGY LIMITED/swiggy@axl/Pay") === "SWIGGY LIMITED" },
  { point: "Merchant", kind: "deep invalid", input: "Plain 'Zepto'", expected: "Zepto (unchanged)", assertion: "Clean names are not mangled", severity: "low", assert: "hard", run: () => cleanMerchant("Zepto") === "Zepto" },
  { point: "Merchant", kind: "garbage", input: "UPI/123/456/abc@ok", expected: "Falls back to the raw text", assertion: "No invented merchant when none is readable", severity: "low", assert: "hard",
    run: () => cleanMerchant("UPI/123/456/abc@ok") === "UPI/123/456/abc@ok" },

  /* ---------------------------------------------------------------- Category (soft: a merchant's category is a judgment) */
  { point: "Category", kind: "deep valid", input: "SWIGGY LIMITED", expected: "food & delivery", assertion: "Well-known food platform", severity: "low", assert: "soft", run: () => autoCategory("SWIGGY LIMITED") === "food & delivery" },
  { point: "Category", kind: "boundary high", input: "Swiggy Instamart", expected: "quick commerce", assertion: "Instamart is quick commerce, not food, even though it says Swiggy", severity: "low", assert: "soft", run: () => autoCategory("Swiggy Instamart") === "quick commerce" },
  { point: "Category", kind: "boundary low", input: "Uber One membership (and a plain Uber ride)", expected: "subscriptions; the ride stays local travel", assertion: "A membership is a subscription even when the brand is a ride app", severity: "low", assert: "soft", run: () => autoCategory("Uber One") === "subscriptions" && autoCategory("UBER INDIA TRIP") === "local travel" },
  { point: "Category", kind: "deep invalid", input: "RAMESH KIRANA", expected: "other", assertion: "Unknown merchants are not guessed", severity: "high", assert: "hard", run: () => autoCategory("RAMESH KIRANA") === "other" },
  { point: "Category", kind: "garbage", input: "''", expected: "other", assertion: "Empty text is never categorised", severity: "low", assert: "hard", run: () => autoCategory("") === "other" },

  /* ---------------------------------------------------------------- Time of day (Trends) */
  { point: "Time tag", kind: "deep valid", input: "[time 12:28 trip-start IST]", expected: "12:28, trip-start", assertion: "Only the strict verified form counts", severity: "high", assert: "hard",
    run: () => { const t = parseTimeTag("[time 12:28 trip-start IST]"); return t.status === "verified" && t.tag.minutes === 748; } },
  { point: "Time tag", kind: "deep invalid", input: "[alert 12:20 IST]", expected: "Time unknown", assertion: "Alerts are never spending times", severity: "critical", assert: "hard", run: () => parseTimeTag("[alert 12:20 IST]").status === "none" },
  { point: "Time tag", kind: "boundary high", input: "[time 24:00 order IST]", expected: "Malformed → unknown", assertion: "Out-of-range hour refused", severity: "high", assert: "hard", run: () => parseTimeTag("[time 24:00 order IST]").status === "malformed" },
  { point: "Time tag", kind: "boundary low", input: "00:59 vs 01:00, 05:59 vs 06:00", expected: "Night vs Midnight; Midnight vs Morning", assertion: "Daypart edges are exact with no gaps or overlaps; night crosses 00:00", severity: "high", assert: "hard", run: () => daypartOf(59) === "night" && daypartOf(60) === "midnight" && daypartOf(359) === "midnight" && daypartOf(360) === "morning" && daypartOf(0) === "night" },
  { point: "Time tag", kind: "garbage", input: "Two different [time …] tags on one row", expected: "Conflict → unknown", assertion: "Ambiguity is flagged, not resolved by guessing", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 10:00 order IST] [time 10:05 transaction IST]").status === "conflict" },

  /* ---------------------------------------------------------------- Sheet connection (security) */
  { point: "Sheet link", kind: "deep valid", input: "https://script.google.com/macros/s/AKfy…(40 chars)/exec", expected: "Accepted", assertion: "Only Google Apps Script web apps", severity: "critical", assert: "hard",
    run: () => SCRIPT_URL.test("https://script.google.com/macros/s/AKfycbx1234567890abcdefghijKLMNOPQRSTUV/exec") },
  { point: "Sheet link", kind: "deep invalid", input: "https://evil.example.com/exec", expected: "Refused", assertion: "The server never fetches arbitrary URLs", severity: "critical", assert: "hard", run: () => !SCRIPT_URL.test("https://evil.example.com/exec") },
  { point: "Sheet link", kind: "boundary high", input: "script.google.com…/exec?x=@evil.com", expected: "Refused", assertion: "No query-string tricks", severity: "critical", assert: "hard",
    run: () => !SCRIPT_URL.test("https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec?x=@evil.com") },
  { point: "Sheet link", kind: "boundary low", input: "http:// (not https)", expected: "Refused", assertion: "Encrypted transport only", severity: "critical", assert: "hard",
    run: () => !SCRIPT_URL.test("http://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec") },
  { point: "Sheet link", kind: "garbage", input: "'paste here'", expected: "Refused", assertion: "Not a URL", severity: "high", assert: "hard", run: () => !SCRIPT_URL.test("paste here") },
];

// Imported after the type exports above; each file adds one area's cases (maker), reviewed by a second model (checker).
import { IMPORT_CASES } from "./cases-import";
import { RULES_CASES } from "./cases-rules";
import { BUDGET_CASES } from "./cases-budget";
import { SECURITY_CASES } from "./cases-security";
import { TIME_CASES } from "./cases-time";
import { FIX_CASES } from "./cases-fixes";
import { SPLITS_CASES } from "./cases-splits";
import { ASSISTANT_CASES } from "./cases-assistant";
import { ACCESS_CASES } from "./cases-access";
import { BALANCES_CASES } from "./cases-balances";

export const CASES: EvalCase[] = [...BASE_CASES, ...IMPORT_CASES, ...RULES_CASES, ...BUDGET_CASES, ...SECURITY_CASES, ...TIME_CASES, ...FIX_CASES, ...SPLITS_CASES, ...ASSISTANT_CASES, ...ACCESS_CASES, ...BALANCES_CASES];

export function runEvals(cases: EvalCase[] = CASES) {
  const results = cases.map((c) => {
    let pass = false;
    try {
      pass = c.run();
    } catch {
      pass = false;
    }
    return { ...c, pass };
  });
  const failed = results.filter((r) => !r.pass);
  return { total: results.length, passed: results.length - failed.length, failed, criticalFailed: failed.filter((f) => f.severity === "critical"), results };
}
