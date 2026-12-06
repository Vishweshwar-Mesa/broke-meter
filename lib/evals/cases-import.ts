/** Eval cases: import (audit P2: evals to ~300 with a maker-checker). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import { autoCategory, findHeader, guessMapping, merchantKey, parseImportDate, paymentFromNarration, reviewReasons, toImportRows, type Cell, type ImportRow, type StatementKind } from "../importParse";
import { guessStatementKind, itemsToRows, type PdfItem } from "../pdfRows";
import { toPaise } from "../money";

type Opts = { negativeIsSpend?: boolean; kind?: StatementKind; rules?: Record<string, string> };
const imp = (r: Cell[][], o: Opts = {}) => toImportRows(r, 0, guessMapping(r[0]!.map(String)), { negativeIsSpend: o.negativeIsSpend ?? true, kind: o.kind, rules: o.rules });
const BANK = ["Txn Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
const AMT = ["Date", "Description", "Amount"];
const bank = (narration: string, out: string, inn = "") => imp([BANK, ["01/11/2026", narration, out, inn, ""]]);
const single = (narration: string, amount: string, o: Opts = {}) => imp([AMT, ["2026-11-01", narration, amount]], o);
const row = (amount: string, category = "shopping"): ImportRow => ({ date: "2026-11-01", amount, merchant: "X", category, notes: "", payment: "" });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* PDF items: text by its left edge, numbers right-aligned to a column edge (like bank statements). */
const t = (str: string, x: number, y: number, page = 1, w = str.length * 5): PdfItem => ({ str, x, y, w, page });
const n = (str: string, right: number, y: number, page = 1): PdfItem => ({ str, x: right - str.length * 5, y, w: str.length * 5, page });
const PDF_HEAD = (page = 1) => [t("Date", 40, 700, page), t("Narration", 110, 700, page), t("Withdrawal Amt.", 400, 700, page, 65), t("Deposit Amt.", 480, 700, page, 58), t("Balance", 560, 700, page, 35)];
const WD = 465, DEP = 538, BAL = 595;

export const IMPORT_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Payment method from narration */
  { point: "Paid with", kind: "deep valid", input: "UPI-ZEPTO-zepto@ybl (hyphens, not slashes)", expected: "UPI", assertion: "A UPI handle marks UPI whatever the separator", severity: "low", assert: "hard",
    run: () => paymentFromNarration("UPI-ZEPTO-zepto@ybl", "bank") === "UPI" },
  { point: "Paid with", kind: "deep valid", input: "ECOM 5244XX1234 AMAZON", expected: "Debit card", assertion: "Online card swipes on a bank account are the debit card", severity: "low", assert: "hard",
    run: () => paymentFromNarration("ECOM 5244XX1234 AMAZON", "bank") === "Debit card" },
  { point: "Paid with", kind: "deep valid", input: "IMPS/P2A/123/RAVI and NACH DR HDFC LIFE", expected: "Net banking (both)", assertion: "Bank transfers and mandates are net banking", severity: "low", assert: "hard",
    run: () => paymentFromNarration("IMPS/P2A/123/RAVI", "bank") === "Net banking" && paymentFromNarration("NACH DR HDFC LIFE", "bank") === "Net banking" },
  { point: "Paid with", kind: "deep invalid", input: "CASH DEPOSIT", expected: "Blank (not guessed)", assertion: "Unknown channels stay blank rather than a wrong method", severity: "low", assert: "hard",
    run: () => paymentFromNarration("CASH DEPOSIT", "bank") === "" },
  { point: "Paid with", kind: "boundary high", input: "UPI narration on a credit-card statement", expected: "Credit card", assertion: "On a card statement every line was paid by the card", severity: "low", assert: "hard",
    run: () => paymentFromNarration("UPI/1/ZEPTO/z@ybl", "credit") === "Credit card" },
  { point: "Paid with", kind: "boundary low", input: "'upiservice' and 'posh salon'", expected: "Blank for both", assertion: "UPI and POS must be whole words, not parts of other words", severity: "low", assert: "hard",
    run: () => paymentFromNarration("upiservice", "bank") === "" && paymentFromNarration("posh salon", "bank") === "" },
  { point: "Paid with", kind: "garbage", input: "Empty narration", expected: "Blank", assertion: "No crash, no guess", severity: "low", assert: "hard", run: () => paymentFromNarration("", "bank") === "" },
  { point: "Paid with", kind: "deep valid", input: "File has a 'Payment method' column 'HSBC Credit' and a UPI narration", expected: "HSBC Credit", assertion: "The file's own payment column beats the narration guess", severity: "low", assert: "hard",
    run: () => imp([["Date", "Description", "Amount", "Payment method"], ["2026-11-01", "UPI/1/ZEPTO/z@ybl", "-300", "HSBC Credit"]]).rows[0]?.payment === "HSBC Credit" },

  /* ---------------------------------------------------------------- Salary credits → income */
  { point: "Salary", kind: "deep valid", input: "NEFT/ACME CORP/SALARY, deposit 1,00,000.00", expected: "Income ₹1,00,000.00 from ACME CORP; no spend row", assertion: "Salary is offered as income with the payer's name, never as spending", severity: "critical", assert: "hard",
    run: () => { const p = bank("NEFT/ACME CORP/SALARY", "", "1,00,000.00"); return p.rows.length === 0 && same(p.income, [{ date: "2026-11-01", amount: "1,00,000.00", from: "ACME CORP", kind: "salary" }]); } },
  { point: "Salary", kind: "deep valid", input: "PAYROLL INFOSYS OCT, deposit 50000", expected: "Income from INFOSYS", assertion: "Payroll counts as salary; month words are not the payer", severity: "high", assert: "hard",
    run: () => same(bank("PAYROLL INFOSYS OCT", "", "50000").income, [{ date: "2026-11-01", amount: "50000", from: "INFOSYS", kind: "salary" }]) },
  { point: "Salary", kind: "deep invalid", input: "IMPS/123456789/RAVI KUMAR/rent, deposit 5000", expected: "Skipped as incoming, not offered as income", assertion: "A friend's transfer is money in but not salary", severity: "high", assert: "hard",
    run: () => { const p = bank("IMPS/123456789/RAVI KUMAR/rent", "", "5000"); return p.income.length === 0 && p.skippedIncoming === 1 && p.rows.length === 0; } },
  { point: "Salary", kind: "boundary low", input: "SALE PROCEEDS, deposit 50000", expected: "Not salary", assertion: "'SAL' must be a whole word; 'SALE' is not salary", severity: "high", assert: "hard",
    run: () => bank("SALE PROCEEDS", "", "50000").income.length === 0 },
  { point: "Salary", kind: "boundary low", input: "SALARY with deposit 0", expected: "No income offered", assertion: "A zero credit is not a salary", severity: "high", assert: "hard",
    run: () => { const p = bank("SALARY", "", "0"); return p.income.length === 0 && p.rows.length === 0; } },
  { point: "Salary", kind: "boundary high", input: "Single column, 'STIPEND IIT' '(12,000)' with positive-is-spend", expected: "Income 12,000 from IIT", assertion: "Bracketed negatives are money in; brackets stripped from the amount", severity: "critical", assert: "hard",
    run: () => same(single("STIPEND IIT", "(12,000)", { negativeIsSpend: false }).income, [{ date: "2026-11-01", amount: "12,000", from: "IIT", kind: "salary" }]) },
  { point: "Salary", kind: "boundary high", input: "Single column, 'SALARY ACME' '12000 Cr'", expected: "Income 12000 (Cr removed) from ACME", assertion: "The Cr marker is not part of the amount", severity: "critical", assert: "hard",
    run: () => same(single("SALARY ACME", "12000 Cr").income, [{ date: "2026-11-01", amount: "12000", from: "ACME", kind: "salary" }]) },
  { point: "Salary", kind: "garbage", input: "Narration just 'SALARY', deposit 50000", expected: "Income with a blank payer", assertion: "No invented employer when none is written", severity: "low", assert: "hard",
    run: () => same(bank("SALARY", "", "50000").income, [{ date: "2026-11-01", amount: "50000", from: "", kind: "salary" }]) },

  /* ---------------------------------------------------------------- ATM cash */
  { point: "ATM cash", kind: "deep valid", input: "NWD-123-HDFC ATM, withdrawal 5000", expected: "Skipped as cash, not spend", assertion: "Cash out is a move to cash; spending is added by hand", severity: "critical", assert: "hard",
    run: () => { const p = bank("NWD-123-HDFC ATM", "5000"); return p.skippedCash === 1 && p.rows.length === 0; } },
  { point: "ATM cash", kind: "deep valid", input: "CASH WITHDRAWAL SELF, withdrawal 5000", expected: "Skipped as cash", assertion: "Spelled-out cash withdrawals count too", severity: "critical", assert: "hard",
    run: () => bank("CASH WITHDRAWAL SELF", "5000").skippedCash === 1 },
  { point: "ATM cash", kind: "deep invalid", input: "BATMAN COMICS, withdrawal 500", expected: "Imported as ₹500 spend", assertion: "'ATM' inside a word is not an ATM", severity: "high", assert: "hard",
    run: () => { const p = bank("BATMAN COMICS", "500"); return p.skippedCash === 0 && p.rows[0]?.amount === "500"; } },
  { point: "ATM cash", kind: "boundary high", input: "ATM CASH DEPOSIT in the deposit column", expected: "Skipped as incoming, not as cash", assertion: "Direction is decided before the cash rule", severity: "high", assert: "hard",
    run: () => { const p = bank("ATM CASH DEPOSIT", "", "5000"); return p.skippedIncoming === 1 && p.skippedCash === 0; } },
  { point: "ATM cash", kind: "boundary low", input: "AWD/XYZ (bank code for ATM withdrawal)", expected: "Skipped as cash", assertion: "Short bank codes for ATM cash are recognised", severity: "high", assert: "hard",
    run: () => bank("AWD/XYZ", "5000").skippedCash === 1 },
  { point: "ATM cash", kind: "garbage", input: "ATM WDL on a credit-card statement", expected: "Kept as a card line (cash advance)", assertion: "The cash rule applies only to bank statements", severity: "high", assert: "hard",
    run: () => { const p = imp([BANK, ["01/11/2026", "ATM WDL", "5000", "", ""]], { kind: "credit" }); return p.skippedCash === 0 && p.rows[0]?.payment === "Credit card"; } },

  /* ---------------------------------------------------------------- Review reasons (import gate) */
  { point: "Review", kind: "boundary high", input: "Amount 10000.00", expected: "Large amount", assertion: "₹10,000 exactly is flagged", severity: "high", assert: "hard", run: () => same(reviewReasons(row("10000.00")), ["Large amount"]) },
  { point: "Review", kind: "boundary low", input: "Amount 9999.99", expected: "No flag", assertion: "One paisa under ₹10,000 is not large", severity: "high", assert: "hard", run: () => same(reviewReasons(row("9999.99")), []) },
  { point: "Review", kind: "boundary high", input: "Amount '9,999.995'", expected: "Large amount", assertion: "The threshold is checked after rounding to paise (₹10,000.00)", severity: "high", assert: "hard", run: () => same(reviewReasons(row("9,999.995")), ["Large amount"]) },
  { point: "Review", kind: "deep valid", input: "Amount '₹1,00,000'", expected: "Large amount", assertion: "Rupee sign and lakh grouping read as ₹1 lakh", severity: "high", assert: "hard", run: () => same(reviewReasons(row("₹1,00,000")), ["Large amount"]) },
  { point: "Review", kind: "deep invalid", input: "'EUR 5', category other", expected: "Foreign amount, No category (not Large)", assertion: "Foreign money is never compared against a rupee limit", severity: "critical", assert: "hard",
    run: () => same(reviewReasons(row("EUR 5", "other")), ["Foreign amount", "No category"]) },
  { point: "Review", kind: "garbage", input: "Amount 'abc'", expected: "Flagged (Foreign amount)", assertion: "An unreadable amount is never passed through unflagged", severity: "critical", assert: "hard", run: () => reviewReasons(row("abc")).includes("Foreign amount") },
  { point: "Review", kind: "deep valid", input: "Duplicate line, ₹10,000, category other", expected: "All three reasons", assertion: "Every reason is listed, not just the first", severity: "high", assert: "hard",
    run: () => same(reviewReasons(row("10000", "other"), { duplicate: true }), ["Large amount", "No category", "Same date, amount and place as another line"]) },
  { point: "Review", kind: "boundary low", input: "Duplicate flag off, same row", expected: "No duplicate reason", assertion: "Duplicate is only raised when the file really repeats", severity: "high", assert: "hard",
    run: () => !reviewReasons(row("250"), { duplicate: false }).some((r) => r.startsWith("Same date")) },

  /* ---------------------------------------------------------------- Learned category rules */
  { point: "Learned rules", kind: "deep valid", input: "UPI/1/RAMESH KIRANA STORE/r@ybl with rule 'ramesh kirana' → groceries", expected: "groceries, marked learned", assertion: "The rule matches the cleaned merchant's key, not the raw narration", severity: "low", assert: "hard",
    run: () => { const p = single("UPI/1/RAMESH KIRANA STORE/r@ybl", "-50", { rules: { "ramesh kirana": "groceries" } }); return p.rows[0]?.category === "groceries" && same(p.learned, [true]); } },
  { point: "Learned rules", kind: "boundary high", input: "Swiggy with the user's rule swiggy → work", expected: "work", assertion: "The user's rule beats the built-in category", severity: "low", assert: "hard",
    run: () => single("Swiggy", "-50", { rules: { swiggy: "work" } }).rows[0]?.category === "work" },
  { point: "Learned rules", kind: "deep invalid", input: "Swiggy with a rule only for zomato", expected: "food & delivery, not learned", assertion: "A rule never leaks to another merchant", severity: "low", assert: "hard",
    run: () => { const p = single("Swiggy", "-50", { rules: { zomato: "work" } }); return p.rows[0]?.category === "food & delivery" && same(p.learned, [false]); } },
  { point: "Learned rules", kind: "boundary low", input: "File category 'Health' plus a rule for the merchant", expected: "health, not learned", assertion: "The file's own category wins, lower-cased", severity: "low", assert: "hard",
    run: () => { const p = imp([["Date", "Description", "Amount", "Category"], ["2026-11-01", "Swiggy", "-50", "Health"]], { rules: { swiggy: "work" } }); return p.rows[0]?.category === "health" && same(p.learned, [false]); } },
  { point: "Learned rules", kind: "garbage", input: "A salary credit, then a ruled spend", expected: "learned has one entry, for the spend", assertion: "Skipped lines don't shift the learned flags off their rows", severity: "high", assert: "hard",
    run: () => { const p = imp([BANK, ["01/11/2026", "SALARY", "", "500", ""], ["02/11/2026", "Ramesh Kirana", "80", "", ""]], { rules: { "ramesh kirana": "groceries" } }); return p.rows.length === 1 && same(p.learned, [true]); } },

  /* ---------------------------------------------------------------- Merchant key */
  { point: "Merchant key", kind: "deep valid", input: "'Zomato Ltd' and 'ZOMATO LIMITED'", expected: "Both 'zomato'", assertion: "Case and company suffixes don't split one merchant in two", severity: "low", assert: "hard",
    run: () => merchantKey("Zomato Ltd") === "zomato" && merchantKey("ZOMATO LIMITED") === "zomato" },
  { point: "Merchant key", kind: "boundary high", input: "'The Bombay Canteen Pvt Ltd Mumbai'", expected: "'bombay canteen mumbai'", assertion: "Filler words dropped, first three real words kept", severity: "low", assert: "hard",
    run: () => merchantKey("The Bombay Canteen Pvt Ltd Mumbai") === "bombay canteen mumbai" },
  { point: "Merchant key", kind: "boundary high", input: "200-letter merchant", expected: "Key cut to 80 characters", assertion: "Keys are bounded", severity: "low", assert: "hard", run: () => merchantKey("x".repeat(200)).length === 80 },
  { point: "Merchant key", kind: "boundary low", input: "'A B C' (single letters)", expected: "'' (empty key)", assertion: "One-letter fragments are not a merchant", severity: "low", assert: "hard", run: () => merchantKey("A B C") === "" },
  { point: "Merchant key", kind: "garbage", input: "'123 456'", expected: "''", assertion: "Numbers alone never form a key", severity: "low", assert: "hard", run: () => merchantKey("123 456") === "" },

  /* ---------------------------------------------------------------- Column mapping */
  { point: "Columns", kind: "deep valid", input: "Date, Description, Debit, Credit, Balance", expected: "debit 2, credit 3, no Amount", assertion: "Debit/Credit columns set direction; Balance is never the amount", severity: "critical", assert: "hard",
    run: () => same(guessMapping(["Date", "Description", "Debit", "Credit", "Balance"]), { date: 0, merchant: 1, debit: 2, credit: 3, balance: 4 }) },
  { point: "Columns", kind: "deep valid", input: "HDFC export: Date, Narration, Chq./Ref.No., Value Dt, Withdrawal Amt., Deposit Amt., Closing Balance", expected: "date 0, debit 4, credit 5", assertion: "Reference and value-date columns are not taken as date or money", severity: "critical", assert: "hard",
    run: () => same(guessMapping(["Date", "Narration", "Chq./Ref.No.", "Value Dt", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"]), { date: 0, merchant: 1, debit: 4, credit: 5, balance: 6 }) },
  { point: "Columns", kind: "deep invalid", input: "Date, Description, Debit Card No, Amount", expected: "amount 3; card number not a debit column", assertion: "'Debit card' is not a money-out column", severity: "critical", assert: "hard",
    run: () => same(guessMapping(["Date", "Description", "Debit Card No", "Amount"]), { date: 0, merchant: 1, amount: 3 }) },
  { point: "Columns", kind: "boundary high", input: "Date, Remarks, Amount, Dr/Cr", expected: "amount 2, drcr 3", assertion: "A separate Dr/Cr column is found", severity: "high", assert: "hard",
    run: () => same(guessMapping(["Date", "Remarks", "Amount", "Dr/Cr"]), { date: 0, merchant: 1, amount: 2, drcr: 3 }) },
  { point: "Columns", kind: "boundary low", input: "Header at row 40 (index 39)", expected: "Found at 39", assertion: "The last row of the search window still counts", severity: "high", assert: "hard",
    run: () => findHeader([...Array.from({ length: 39 }, () => ["x"]), BANK]) === 39 },
  { point: "Columns", kind: "garbage", input: "Header row of blanks", expected: "No columns mapped", assertion: "Nothing is guessed from empty headers", severity: "high", assert: "hard", run: () => same(guessMapping(["", "", ""]), {}) },

  /* ---------------------------------------------------------------- Statement kind */
  { point: "Statement kind", kind: "deep valid", input: "'HDFC Bank Credit Card Statement'", expected: "credit", assertion: "Card statements are recognised", severity: "high", assert: "hard", run: () => guessStatementKind("HDFC Bank Credit Card Statement") === "credit" },
  { point: "Statement kind", kind: "boundary high", input: "Only 'Minimum Amount Due 500' in the text", expected: "credit", assertion: "Card-only wording marks a card statement", severity: "high", assert: "hard", run: () => guessStatementKind("Minimum Amount Due 500") === "credit" },
  { point: "Statement kind", kind: "deep invalid", input: "'Debit card transactions' on a savings statement", expected: "bank", assertion: "A debit card is a bank account, not a credit card", severity: "high", assert: "hard", run: () => guessStatementKind("Savings account. Debit card transactions") === "bank" },
  { point: "Statement kind", kind: "boundary low", input: "'CREDITCARD' (no space)", expected: "credit", assertion: "Tolerates missing spaces", severity: "low", assert: "hard", run: () => guessStatementKind("CREDITCARD") === "credit" },
  { point: "Statement kind", kind: "garbage", input: "No text (scanned PDF)", expected: "bank (user can change)", assertion: "Defaults safely; ATM lines still skipped", severity: "low", assert: "hard", run: () => guessStatementKind("") === "bank" },

  /* ---------------------------------------------------------------- PDF row assembly */
  { point: "PDF rows", kind: "deep valid", input: "Narration wrapped onto a second line with no date or amount", expected: "Joined into one narration", assertion: "Wrapped text continues the line above, not a new row", severity: "high", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("01/11/2026", 40, 686), t("UPI/1/SWIGGY/", 110, 686), n("412.00", WD, 686), n("9,588.00", BAL, 686), t("swiggy@axl", 110, 672)]).rows; return r.length === 2 && r[1]![1] === "UPI/1/SWIGGY/ swiggy@axl" && r[1]![2] === "412.00"; } },
  { point: "PDF rows", kind: "deep valid", input: "Right-aligned deposit 85,000.00 under 'Deposit Amt.'", expected: "Placed in the deposit column, withdrawal blank", assertion: "Numbers go to the column whose right edge they share", severity: "critical", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("02/11/2026", 40, 686), t("SALARY", 110, 686), n("85,000.00", DEP, 686)]).rows; return r[1]![2] === "" && r[1]![3] === "85,000.00"; } },
  { point: "PDF rows", kind: "deep invalid", input: "A 'Total' line with an amount and no date", expected: "Dropped", assertion: "Totals are never imported or glued onto a row", severity: "critical", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("01/11/2026", 40, 686), t("ZEPTO", 110, 686), n("99.00", WD, 686), t("Total", 110, 672), n("99.00", WD, 672)]).rows; return r.length === 2 && r[1]![1] === "ZEPTO"; } },
  { point: "PDF rows", kind: "boundary high", input: "Items 1.5pt and 1pt off the line's height", expected: "Same row", assertion: "Small baseline shifts (within 2.5pt) stay on one line", severity: "high", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("01/11/2026", 40, 686), t("ZEPTO", 110, 687.5), n("99.00", WD, 685)]).rows; return r.length === 2 && r[1]![1] === "ZEPTO" && r[1]![2] === "99.00"; } },
  { point: "PDF rows", kind: "boundary low", input: "Text pieces 0.5pt apart vs 1pt apart", expected: "'AB' joined; 'ZEP TO' spaced", assertion: "Touching pieces join without a space; a visible gap gets one", severity: "low", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("01/11/2026", 40, 686), t("ZEP", 110, 686, 1, 15), t("TO", 126, 686, 1, 10), n("99.00", WD, 686), t("02/11/2026", 40, 672), t("A", 110, 672, 1, 5), t("B", 115.5, 672, 1, 5), n("1.00", WD, 672)]).rows; return r[1]![1] === "ZEP TO" && r[2]![1] === "AB"; } },
  { point: "PDF rows", kind: "deep valid", input: "Page 2 repeats the header; its row is 1,00,000.00", expected: "Header dropped; amount in withdrawal", assertion: "Repeated headers are not rows; lakh amounts stay whole", severity: "high", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(1), t("01/11/2026", 40, 686), t("ZEPTO", 110, 686), n("99.00", WD, 686), ...PDF_HEAD(2), t("02/11/2026", 40, 686, 2), t("BLINKIT", 110, 686, 2), n("1,00,000.00", WD, 686, 2)]).rows; return r.length === 3 && r[2]![1] === "BLINKIT" && r[2]![2] === "1,00,000.00"; } },
  { point: "PDF rows", kind: "garbage", input: "Footer lines 'Page 1 of 2' and 'Opening Balance 1000' after a row", expected: "Not added to the narration", assertion: "Page furniture never becomes part of a merchant", severity: "low", assert: "hard",
    run: () => { const r = itemsToRows([...PDF_HEAD(), t("01/11/2026", 40, 686), t("ZEPTO", 110, 686), n("99.00", WD, 686), t("Page 1 of 2", 110, 672), t("Opening Balance 1000", 110, 660)]).rows; return r[1]![1] === "ZEPTO"; } },

  /* ---------------------------------------------------------------- Category (soft) */
  { point: "Category", kind: "deep valid", input: "BLINKIT COMMERCE", expected: "quick commerce", assertion: "10-minute delivery apps are quick commerce", severity: "low", assert: "soft", run: () => autoCategory("BLINKIT COMMERCE") === "quick commerce" },
  { point: "Category", kind: "boundary high", input: "FLIPKART MINUTES", expected: "quick commerce (not shopping)", assertion: "The quick-commerce arm beats the parent's shopping category", severity: "low", assert: "soft", run: () => autoCategory("FLIPKART MINUTES") === "quick commerce" },
  { point: "Category", kind: "boundary low", input: "'BB NOW' vs 'BIGBASKET'", expected: "quick commerce vs groceries", assertion: "Same brand, different service", severity: "low", assert: "soft", run: () => autoCategory("BB NOW") === "quick commerce" && autoCategory("BIGBASKET") === "groceries" },
  { point: "Category", kind: "deep valid", input: "DOMINOS PIZZA", expected: "food & delivery", assertion: "Food chains are food", severity: "low", assert: "soft", run: () => autoCategory("DOMINOS PIZZA") === "food & delivery" },
  { point: "Category", kind: "garbage", input: "'olaelectric'", expected: "other", assertion: "'ola' must stand alone to mean a cab", severity: "low", assert: "soft", run: () => autoCategory("olaelectric") === "other" },

  /* ---------------------------------------------------------------- Card refunds and reversals */
  { point: "Card refunds", kind: "deep valid", input: "Card statement, 'AMAZON REFUND' 1299 (positive = spend)", expected: "Skipped as incoming", assertion: "A refund is money back, even without a Cr marker", severity: "critical", assert: "hard",
    run: () => { const p = single("AMAZON REFUND", "1299", { negativeIsSpend: false, kind: "credit" }); return p.rows.length === 0 && p.skippedIncoming === 1; } },
  { point: "Card refunds", kind: "deep valid", input: "Card statement, 'FUEL SURCHARGE REVERSAL' 25", expected: "Skipped as incoming", assertion: "Reversals are not spending", severity: "critical", assert: "hard",
    run: () => single("FUEL SURCHARGE REVERSAL", "25", { negativeIsSpend: false, kind: "credit" }).skippedIncoming === 1 },
  { point: "Card refunds", kind: "boundary high", input: "Card statement, 'MYNTRA' -1299 when positive is spend", expected: "Skipped as incoming", assertion: "A negative card line is a credit back", severity: "critical", assert: "hard",
    run: () => single("MYNTRA", "-1299", { negativeIsSpend: false, kind: "credit" }).rows.length === 0 },
  { point: "Card refunds", kind: "deep invalid", input: "Card with Debit/Credit columns: refund 1299 in Credit, purchase 1299 in Debit", expected: "Only the purchase imported (Credit card)", assertion: "A refund never doubles or cancels a purchase silently", severity: "critical", assert: "hard",
    run: () => { const p = imp([["Date", "Transaction Details", "Debit", "Credit"], ["2026-11-01", "AMAZON REFUND", "", "1299"], ["2026-11-02", "AMAZON", "1299", ""]], { kind: "credit" }); return p.rows.length === 1 && p.rows[0]!.amount === "1299" && p.rows[0]!.payment === "Credit card" && p.skippedIncoming === 1; } },

  /* ---------------------------------------------------------------- Large files */
  { point: "Large file", kind: "boundary high", input: "3001 spend lines", expected: "All 3001 parsed; last is ₹3001", assertion: "The parser never silently drops lines (the 3000 limit is the server's)", severity: "high", assert: "hard",
    run: () => { const r: Cell[][] = [AMT]; for (let i = 1; i <= 3001; i++) r.push(["2026-11-01", `Shop ${i}`, `-${i}`]); const p = imp(r); return p.rows.length === 3001 && p.rows[3000]!.amount === "3001"; } },
  { point: "Large file", kind: "garbage", input: "Header then 3000 blank lines", expected: "0 rows, 3000 counted blank, no errors", assertion: "Blank tails are counted, not reported as errors", severity: "low", assert: "hard",
    run: () => { const p = imp([AMT, ...Array.from({ length: 3000 }, () => ["", "", ""])]); return p.rows.length === 0 && p.skippedBlank === 3000 && p.errors.length === 0; } },

  /* ---------------------------------------------------------------- Indian numbers and Dr/Cr */
  { point: "Indian numbers", kind: "deep valid", input: "Withdrawal '1,00,000.00'", expected: "Kept as 1,00,000.00 = 1,00,00,000 paise", assertion: "Lakh grouping is read as one lakh, not 100", severity: "critical", assert: "hard",
    run: () => bank("IKEA", "1,00,000.00").rows[0]?.amount === "1,00,000.00" && toPaise("1,00,000.00") === 10000000 },
  { point: "Indian numbers", kind: "boundary high", input: "'10,00,00,000' (₹10 crore)", expected: "10,00,00,00,000 paise", assertion: "Crore grouping is exact", severity: "critical", assert: "hard", run: () => toPaise("10,00,00,000") === 10000000000 },
  { point: "Indian numbers", kind: "deep valid", input: "'1,23,456.78 Dr' when positive is spend", expected: "₹1,23,456.78 spend, Dr removed", assertion: "The Dr marker is stripped before the amount is kept", severity: "critical", assert: "hard",
    run: () => single("Croma", "1,23,456.78 Dr", { negativeIsSpend: false }).rows[0]?.amount === "1,23,456.78" },
  { point: "Indian numbers", kind: "deep invalid", input: "'1,23,456.78 Cr' when negative is spend", expected: "Skipped as incoming", assertion: "A Cr lakh amount is never spending", severity: "critical", assert: "hard",
    run: () => { const p = single("Croma", "1,23,456.78 Cr"); return p.rows.length === 0 && p.skippedIncoming === 1; } },
  { point: "Indian numbers", kind: "boundary low", input: "'500 cr.' (lower case, trailing dot)", expected: "Skipped as incoming", assertion: "Marker matching ignores case and a trailing dot", severity: "critical", assert: "hard", run: () => single("Croma", "500 cr.").rows.length === 0 },
  { point: "Indian numbers", kind: "boundary high", input: "'-500 Dr' when positive is spend", expected: "₹500 spend", assertion: "An explicit Dr beats the minus sign", severity: "critical", assert: "hard",
    run: () => single("Croma", "-500 Dr", { negativeIsSpend: false }).rows[0]?.amount === "500" },
  { point: "Indian numbers", kind: "boundary low", input: "'(500)' when negative is spend", expected: "₹500 spend", assertion: "Accounting brackets mean negative", severity: "critical", assert: "hard", run: () => single("Croma", "(500)").rows[0]?.amount === "500" },

  /* ---------------------------------------------------------------- Dates and time (import specifics) */
  { point: "Dates", kind: "deep valid", input: "'01.11.2026' (dots)", expected: "2026-11-01", assertion: "Dotted day-first dates", severity: "high", assert: "hard", run: () => parseImportDate("01.11.2026") === "2026-11-01" },
  { point: "Dates", kind: "deep invalid", input: "'11/31/2026' (US order)", expected: "Rejected", assertion: "Month-first dates are not guessed; month 31 is impossible", severity: "high", assert: "hard", run: () => parseImportDate("11/31/2026") === null },
  { point: "Dates", kind: "boundary high", input: "'01-Nov-2026 10:30 AM'", expected: "2026-11-01", assertion: "A 12-hour time suffix is ignored", severity: "high", assert: "hard", run: () => parseImportDate("01-Nov-2026 10:30 AM") === "2026-11-01" },
  { point: "Time", kind: "boundary low", input: "Time column '9:05', '24:00', '23:59:59'", expected: "09:05, none, 23:59", assertion: "Valid times are padded; impossible ones dropped, never shifted", severity: "high", assert: "hard",
    run: () => same(imp([["Date", "Description", "Amount", "Time"], ["2026-11-01", "Zepto", "-5", "9:05"], ["2026-11-01", "Zepto", "-5", "24:00"], ["2026-11-01", "Zepto", "-5", "23:59:59"]]).rows.map((r) => r.time ?? null), ["09:05", null, "23:59"]) },
];
