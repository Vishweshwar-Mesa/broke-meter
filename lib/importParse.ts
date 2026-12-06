/**
 * Turns a spreadsheet (CSV or Excel rows, parsed in the browser) into expenses to import.
 * Works with the Broke Meter template (Transactions tab) and common Indian bank-statement exports:
 * finds the header row, guesses which column is which (the user can change it), keeps only money
 * going OUT (credits/refunds/salary are skipped and counted), and never converts foreign amounts.
 * Pure and tested; nothing here is guessed silently — every skipped line is counted with a reason.
 */
import { parseDateCell, type ISODate } from "./dates";
import { toPaise } from "./money";

export type Cell = string | number | boolean | Date | null | undefined;
export type Field = "date" | "amount" | "debit" | "credit" | "drcr" | "balance" | "merchant" | "category" | "notes" | "payment" | "time";
export type Mapping = Partial<Record<Field, number>>;
export type ImportRow = { date: ISODate; amount: string; merchant: string; category: string; notes: string; payment: string; time?: string };
export type Parsed = {
  rows: ImportRow[];
  /** Per row: the category came from this user's learned rules. */
  learned: boolean[];
  skippedIncoming: number;
  /**
   * Money in the user may want to keep, offered for approval: salary (counts as income) and refunds or
   * reversals (taken off spending, like the sheet's Income "refund" rows). Cashback is neither.
   */
  income: Array<{ date: ISODate; amount: string; from: string; kind: "salary" | "refund" }>;
  skippedBlank: number;
  skippedCash: number;
  errors: Array<{ line: number; reason: string }>;
  /** The statement's last closing balance (bank statements with a Balance column), offered for Accounts. */
  closing?: { date: ISODate; balanceP: number };
};

/** A stable key for a merchant, used for learned rules: "SWIGGY LIMITED" / "Swiggy" → "swiggy". */
export function merchantKey(merchant: string): string {
  const words = merchant
    .toLowerCase()
    .replace(/[^a-z\s&]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/^(limited|ltd|pvt|private|india|technologies|technology|tech|services|solutions|payments?|retail|stores?|the|and|co|inc|llp)$/.test(w));
  return words.slice(0, 3).join(" ").slice(0, 80);
}

/** Why a row should be looked at before importing (owner's import gate). Empty = imports with the rest. */
export function reviewReasons(r: ImportRow, opts: { duplicate?: boolean; learned?: boolean } = {}): string[] {
  const out: string[] = [];
  const p = toPaise(r.amount);
  if (Number.isNaN(p)) out.push("Foreign amount");
  else if (p >= 10_000_00) out.push("Large amount");
  if (r.category === "other" && !opts.learned) out.push("No category");
  if (opts.duplicate) out.push("Same date, amount and place as another line");
  return out;
}
/** What the statement is for: a bank account (UPI / debit card / net banking lines) or a credit card. */
export type StatementKind = "bank" | "credit";

/** How a statement line was paid, from the bank's narration (owner: Cash, UPI, Cards). */
export function paymentFromNarration(narration: string, kind: StatementKind): string {
  if (kind === "credit") return "Credit card";
  const s = narration.toLowerCase();
  if (/\bupi\b|upi\/|@ok|@ybl|@axl|@ibl|@paytm/.test(s)) return "UPI";
  if (/^(pos|ecom)\b|\bpos\b|debit card|\bdc\b|card no|visa|rupay|mastercard/.test(s)) return "Debit card";
  if (/\b(neft|imps|rtgs|nach|ach|bbps|billpay|bill pay|mb\/ib|net ?banking|ib )\b/.test(s)) return "Net banking";
  return "";
}

/** Salary credits as banks write them: "SALARY NOV", "SAL CR", "NEFT … SALARY", "PAYROLL", "SAL/ACME". */
const SALARY = /\bsal(ary)?\b|\bsal\s*cr\b|payroll|\bsalaries\b|\bstipend\b/i;
function salaryPayer(narration: string): string {
  const words = narration
    .split(/[\s/|-]+/)
    .filter((w) => /[A-Za-z]{2,}/.test(w) && !/\d{4,}/.test(w))
    .filter((w) => !/^(neft|imps|rtgs|ach|nach|sal|salary|salaries|cr|credit|payroll|stipend|by|from|transfer|inb|upi|for|the|of|month|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)$/i.test(w));
  return words.slice(0, 4).join(" ").slice(0, 80);
}

const CASH_WITHDRAWAL = /\batm\b|cash wdl|cash withdrawal|\bnwd\b|\bawd\b/i;

export const FIELD_LABELS: Record<Field, string> = {
  date: "Date",
  amount: "Amount",
  debit: "Withdrawal / debit",
  credit: "Deposit / credit",
  drcr: "Dr / Cr",
  balance: "Closing balance",
  merchant: "Description / merchant",
  category: "Category",
  notes: "Notes",
  payment: "Paid with",
  time: "Time",
};

const HEADER_HINTS: Array<[Field, RegExp]> = [
  ["date", /^(txn |transaction |value |posting )?date\b|^date$/i],
  ["debit", /withdrawal|debit(?! card)|\bdr\b amount|paid out|money out/i],
  ["credit", /deposit|credit(?! card)|\bcr\b amount|paid in|money in/i],
  ["drcr", /^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|debit\s*\/\s*credit)$/i],
  ["balance", /balance/i],
  ["amount", /amount|inr|₹|value$/i],
  ["merchant", /merchant|description|narration|particulars|details|remarks|payee|transaction details/i],
  ["category", /^category/i],
  ["notes", /^notes?$/i],
  ["payment", /payment method|paid with|^payment$|mode/i],
  ["time", /^time$|txn time|transaction time/i],
];

const norm = (c: Cell) => (c instanceof Date ? "" : String(c ?? "").trim());

/** First row (of the first 40) that looks like a header: at least a date column and an amount-ish column. */
export function findHeader(rows: Cell[][]): number {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const m = guessMapping(rows[i]!.map(norm));
    if (m.date !== undefined && (m.amount !== undefined || m.debit !== undefined) && m.merchant !== undefined) return i;
  }
  return -1;
}

export function guessMapping(header: string[]): Mapping {
  const m: Mapping = {};
  header.forEach((h, i) => {
    if (!h) return;
    for (const [field, re] of HEADER_HINTS) {
      if (m[field] === undefined && re.test(h)) {
        // "Amount" shouldn't steal a column already claimed as debit/credit, and vice versa.
        if (field === "amount" && (m.debit === i || m.credit === i)) continue;
        if ((field === "debit" || field === "credit") && m.amount === i) continue;
        m[field] = i;
        break;
      }
    }
  });
  if (m.debit !== undefined && m.amount !== undefined && m.amount === m.debit) delete m.amount;
  return m;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** Dates as Indian banks write them: 2026-11-05, 05/11/2026, 05-11-26, 05-Nov-2026, 5 Nov 26, Excel dates. */
export function parseImportDate(c: Cell): ISODate | null {
  if (c instanceof Date) {
    if (Number.isNaN(c.getTime())) return null;
    return `${c.getUTCFullYear()}-${String(c.getUTCMonth() + 1).padStart(2, "0")}-${String(c.getUTCDate()).padStart(2, "0")}`; // spreadsheet dates are wall-clock
  }
  const s = norm(c).replace(/\s+\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?$/i, "");
  const direct = parseDateCell(s);
  if (direct) return direct;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/.exec(s);
  if (m) return parseDateCell(`${m[1]}/${m[2]}/20${m[3]}`);
  m = /^(\d{1,2})[\s/-]([A-Za-z]{3,4})[a-z]*[\s/,-]+(\d{2}|\d{4})$/.exec(s);
  if (m && MONTHS[m[2]!.toLowerCase()]) {
    const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
    return parseDateCell(`${m[1]}/${MONTHS[m[2]!.toLowerCase()]}/${y}`);
  }
  return null;
}

/** Bank narration → a readable merchant: "UPI/533412345678/SWIGGY LIMITED/swiggy@axl/Payment" → "SWIGGY LIMITED". */
export function cleanMerchant(raw: string): string {
  // Card swipes: "POS 4111XXXX DECATHLON BLR" / "ECOM 5244XX1234 AMAZON" → the merchant after the masked card number.
  const s = raw.replace(/\s+/g, " ").trim().replace(/^(pos|ecom)\s+[\dx*]{4,}\s+/i, "");
  if (!/[/|]|^(upi|pos|imps|neft|ach|nach|rtgs|ecom)\b/i.test(s)) return s.slice(0, 120);
  const parts = s.split(/[/|]|(?<=\b(?:UPI|POS|IMPS|NEFT|ACH|NACH))-/i).map((p) => p.trim());
  const good = parts.find((p) => /[A-Za-z]{3,}/.test(p) && !/^(upi|pos|imps|neft|ach|nach|rtgs|ecom|mb|ib|dr|cr|payment|pay|paid|txn|ref|na|null|p2m|p2a|collect)$/i.test(p) && !/@/.test(p));
  return (good ?? s).slice(0, 120);
}

/** Category from well-known merchants only; anything else is "other" (editable later). */
const AUTO: Array<[RegExp, string]> = [
  [/uber\s*one|swiggy\s*one|zomato\s*gold|amazon\s*prime/i, "subscriptions"], // memberships before the ride/food rules
  [/swiggy instamart|instamart|zepto|blinkit|grofers|flipkart minutes|bb ?now|swish/i, "quick commerce"],
  [/bigbasket|big basket|jiomart|dmart|milkbasket|more supermarket|ratnadeep/i, "groceries"],
  [/swiggy|zomato|eatsure|dominos|domino's|mcdonald|kfc|pizza hut|burger king|faasos|box8|eatfit/i, "food & delivery"],
  [/uber|ola\b|olacabs|rapido|namma yatri|blusmart|metro|irctc|redbus|fastag|parking/i, "local travel"],
  [/indigo|air india|vistara|akasa|spicejet|makemytrip|goibibo|cleartrip|yatra|airbnb|oyo|booking\.com/i, "travel"],
  [/netflix|spotify|prime video|amazon prime|hotstar|jiocinema|youtube premium|apple\.com\/bill|icloud|google one|chatgpt|openai|claude|anthropic|notion/i, "subscriptions"],
  [/amazon|flipkart|myntra|ajio|nykaa|meesho|decathlon|ikea|croma|reliance digital|tata cliq/i, "shopping"],
  [/bookmyshow|pvr|inox|district|steam|playstation/i, "entertainment"],
  [/apollo|pharmeasy|1mg|netmeds|medplus|practo|cult\.?fit|cultfit|hospital|clinic/i, "health"],
  [/urban company|salon|spa\b|lakme/i, "personal care"],
];
export function autoCategory(merchant: string): string {
  for (const [re, c] of AUTO) if (re.test(merchant)) return c;
  return "other";
}

const REFUND_WORDS = /\b(refund|refunded|reversal|reversed|rev)\b/i;
const CREDIT_WORDS = /\b(cr|credit|refund|reversal|cashback|salary|interest|deposit)\b/i;

/**
 * Rows after the header → expenses. With one Amount column, `negativeIsSpend` says which sign means
 * money out (bank exports differ); a "Cr"/"Dr" marker in the cell or a Dr/Cr column always wins.
 */
export function toImportRows(rows: Cell[][], headerIdx: number, m: Mapping, opts: { negativeIsSpend: boolean; kind?: StatementKind; rules?: Record<string, string> }): Parsed {
  const out: Parsed = { rows: [], learned: [], skippedIncoming: 0, income: [], skippedBlank: 0, skippedCash: 0, errors: [] };
  const kind = opts.kind ?? "bank";
  const balances: Array<{ date: ISODate; balanceP: number; i: number }> = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i]!;
    const line = i + 1;
    const get = (f: Field) => (m[f] === undefined ? null : r[m[f]!]);
    if (r.every((c) => norm(c) === "" && !(c instanceof Date))) {
      out.skippedBlank++;
      continue;
    }
    const date = parseImportDate(get("date") ?? null);
    if (!date) {
      out.errors.push({ line, reason: `Couldn't read the date "${norm(get("date") ?? "")}"` });
      continue;
    }
    // Closing balance on this line (any direction): "1,23,456.78", "500.00 Cr", "200 Dr" (overdrawn).
    if (m.balance !== undefined) {
      const raw = norm(get("balance"));
      const dr = /dr\.?$/i.test(raw);
      const p = toPaise(raw.replace(/\s*(cr|dr)\.?$/i, "").trim());
      if (raw && !Number.isNaN(p)) balances.push({ date, balanceP: dr ? -Math.abs(p) : p, i });
    }
    // Amount and direction.
    let amountText = "";
    let incoming = false;
    let explicitDr = false; // an explicit debit marker: the narration's words can't turn it into income
    if (m.debit !== undefined || m.credit !== undefined) {
      const debit = norm(get("debit")).replace(/^-|^\(|\)$/g, "").trim(); // "-500" in a Withdrawal column is still ₹500 out
      const credit = norm(get("credit"));
      if (debit && toPaise(debit) !== 0) amountText = debit;
      else if (credit && toPaise(credit) !== 0) incoming = true;
      else if (debit || credit) incoming = true; // a zero line
    } else {
      const raw = norm(get("amount"));
      const marker = norm(get("drcr"));
      // "500 Cr", "500CR", "500 cr." — with or without a space after the number.
      const crInCell = /(?:\d|\b)cr\.?$/i.test(raw);
      const drInCell = /(?:\d|\b)dr\.?$/i.test(raw);
      const value = raw.replace(/\s*(cr|dr)\.?$/i, "").trim();
      const neg = /^-|^\(.*\)$/.test(value);
      amountText = value.replace(/^-|^\(|\)$/g, "").trim();
      // Type columns say "Dr"/"Cr", "Debit"/"Credit" or just "D"/"C".
      const markerCr = /^(cr|credit|c)\b/i.test(marker), markerDr = /^(dr|debit|d)\b/i.test(marker);
      if (markerCr || crInCell) incoming = true;
      else if (markerDr || drInCell) {
        incoming = false;
        explicitDr = true;
      }
      else if (value && toPaise(amountText) !== 0 && !Number.isNaN(toPaise(amountText))) incoming = opts.negativeIsSpend ? !neg : neg;
    }
    if (incoming) {
      out.skippedIncoming++;
      const narration = norm(get("merchant"));
      const amt = m.debit !== undefined || m.credit !== undefined ? norm(get("credit")) : norm(get("amount")).replace(/^-|^\(|\)$|\s*cr\.?$/gi, "").trim();
      const okAmt = !!amt && !Number.isNaN(toPaise(amt)) && toPaise(amt) > 0;
      if (okAmt && SALARY.test(narration)) out.income.push({ date, amount: amt, from: salaryPayer(narration), kind: "salary" });
      else if (okAmt && REFUND_WORDS.test(narration)) out.income.push({ date, amount: amt, from: cleanMerchant(narration).slice(0, 80), kind: "refund" });
      continue;
    }
    if (!amountText) {
      out.errors.push({ line, reason: "No amount" });
      continue;
    }
    const merchantRaw = norm(get("merchant"));
    if (!merchantRaw) {
      out.errors.push({ line, reason: "No description" });
      continue;
    }
    if (!explicitDr && m.debit === undefined && m.amount !== undefined && CREDIT_WORDS.test(merchantRaw) && /refund|reversal|cashback|salary/i.test(merchantRaw)) {
      out.skippedIncoming++;
      if (REFUND_WORDS.test(merchantRaw)) out.income.push({ date, amount: amountText, from: cleanMerchant(merchantRaw).slice(0, 80), kind: "refund" });
      continue;
    }
    // Taking cash out of an ATM moves money into cash; the spending is the cash purchases (added by hand).
    if (kind === "bank" && CASH_WITHDRAWAL.test(merchantRaw)) {
      out.skippedCash++;
      continue;
    }
    const merchant = cleanMerchant(merchantRaw);
    const cat = norm(get("category")).toLowerCase();
    const rule = !cat ? opts.rules?.[merchantKey(merchant)] : undefined;
    out.learned.push(!!rule);
    const t = norm(get("time"));
    const tm = /^([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?$/.exec(t);
    const time = tm ? `${tm[1]!.padStart(2, "0")}:${tm[2]}` : undefined;
    out.rows.push({
      date,
      amount: amountText,
      merchant,
      category: cat || rule || autoCategory(merchantRaw),
      notes: [norm(get("notes")), merchant !== merchantRaw ? merchantRaw.slice(0, 200) : ""].filter(Boolean).join(" · ").slice(0, 380),
      payment: (norm(get("payment")) || paymentFromNarration(merchantRaw, kind)).slice(0, 80),
      ...(time ? { time } : {}),
    });
  }
  if (balances.length) {
    // Newest date wins; on that date, the last line in the statement's own order (files can run either way).
    const descending = balances[0]!.date > balances[balances.length - 1]!.date;
    const maxDate = balances.reduce((m, b) => (b.date > m ? b.date : m), balances[0]!.date);
    const onDay = balances.filter((b) => b.date === maxDate);
    const pick = descending ? onDay[0]! : onDay[onDay.length - 1]!;
    out.closing = { date: pick.date, balanceP: pick.balanceP };
  }
  return out;
}

/** Minimal RFC-4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
