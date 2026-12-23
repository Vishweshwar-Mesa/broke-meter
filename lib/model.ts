/**
 * Parsing: raw doGet rows → typed model. Never throws on a malformed row; problems become DataIssues
 * ("Data quality"). Reading rules that only need one row (spec §6 rules 1–3, 6, 7, 9, 10, 14) are
 * applied here; cross-row rules live in rules.ts.
 */
import { alertTime, effectiveTime, paidBySomeoneElse, parseBalancesTab, refsIn, type Account, type Ledger } from "./accounts";
import { BROTHERS, TRANSFERS, isKnownCategory, subcategoryOf } from "./categories";
import { parseDateCell, type ISODate } from "./dates";
import { TX, SP } from "./layout";
import { toPaise } from "./money";
import { convert, parseForeign, ratesOn, type Cur, type FxTable } from "./currency";
import type { RawSheet, RawRow } from "./schema";
import { isPlaceholderName, nameKey, normLower, normText } from "./text";

export type Direction = "owed_to_me" | "i_owe";
export type SplitStatus = "pending" | "partially paid" | "paid";

export type TxnFlag =
  | "attribution_pending"
  | "unverified_order"
  | "unknown_payment"
  | "missing_share"
  | "bad_date"
  | "bad_amount"
  | "unknown_category";

export type Txn = {
  row: number;
  date: ISODate | null;
  amountP: number;
  merchant: string;
  category: string; // lowercased, trimmed, aliases applied
  /** e.g. "cabs" under local travel (from the sheet, else derived from the merchant); null if the category has none. */
  subcategory: string | null;
  payment: string;
  notes: string;
  isSplit: boolean;
  splitWith: string;
  hisShareP: number;
  recoverableP: number;
  recoveredP: number;
  recoveryStatus: string;
  rawMerchant: string;
  attribution: string;
  /** null = counted; otherwise why it is not spending. */
  /** "family": tagged in the app as paid for family (lib/spendTags.ts), not my spending. */
  excluded: null | "transfer" | "brother" | "family";
  /** My counted amount (rule 3); 0 when excluded or malformed. */
  mineP: number;
  /** The raw amount text when B isn't a rupee amount (e.g. "USD 23.60"): never converted, counted as missing INR. "" otherwise. */
  amountRaw: string;
  /** A foreign amount converted to INR at that day's ECB rate (owner, 25 Nov); amountP is then the INR value. */
  fx?: { cur: Cur; minor: number; rateDate: ISODate };
  /** Flagged one-time in the app (lib/oneTime.ts): counts in totals, left out of trends and averages. */
  oneTime?: boolean;
  /** Merchant tagged "regular" in the app: counts in totals and its budget line, left out of the daily pace. */
  regular?: boolean;
  /** Merchant tagged "family" in the app: paid for family, not my spending (excluded = "family"). */
  family?: boolean;
  flags: TxnFlag[];
};

export type SplitRow = {
  row: number;
  /** Values as read (A–K), used to build the `expected` snapshot for writes. */
  v: unknown[];
  formula: { B: boolean; F: boolean; G: boolean; K: boolean };
  date: ISODate | null;
  name: string;
  unnamed: boolean;
  description: string;
  direction: Direction;
  shareP: number;
  settledP: number;
  balanceP: number;
  /** Balance floored at 0 (rule 5). */
  outstandingP: number;
  linkRow: number | null;
  /** Column I: free-text note for this share. */
  note: string;
  paidBy: string;
  /** Stored K as written (trimmed); `statusKey` is the normalised form or null when unrecognised. */
  statusLabel: string;
  statusKey: SplitStatus | null;
  /** Normalised person key for netting (rule 15): B on owed-to-me rows, J on "i owe" rows. */
  personKey: string;
  personName: string;
  malformed: boolean;
  /** Written off in the app (owner decision; app state only, the sheet is untouched). Outstanding is 0. */
  writtenOff?: boolean;
  /** K = "removed": the person was taken off the split in the app (E = 0). Hidden from bills, people and totals. */
  removed: boolean;
};

export type Payback = { row: number; date: ISODate | null; amountP: number; note: string; from: string };
/** Income rows of type "refund": subtracted from consumption (owner decision). txnRow = matched Transactions row, if any. */
/** Money coming in that counts as income for budgets: everything in Income except paybacks and refunds. */
export type IncomeEntry = { row: number; date: ISODate | null; amountP: number; type: string; from: string };

/**
 * Money in (owner, 17 Nov: "it's not exactly income, it's deposits or incoming amounts and income").
 * Every Income-tab row lands in one group; rows that aren't mine are dropped.
 */
export type MoneyInGroup = "income" | "refund" | "payback" | "transfer" | "cashback" | "other";
export const MONEY_IN_GROUPS: Array<{ id: MoneyInGroup; label: string; hint: string }> = [
  { id: "income", label: "Income", hint: "Salary, freelance, interest, rent, pocket money: counts in your budget" },
  { id: "refund", label: "Refunds", hint: "Taken off your spending" },
  { id: "payback", label: "Paybacks", hint: "Friends paying back their share of a split" },
  { id: "transfer", label: "Transfers in", hint: "Your own money moving between accounts, cash deposits" },
  { id: "cashback", label: "Cashback & rewards", hint: "Not income, not a refund" },
  { id: "other", label: "Other deposits", hint: "Money in that isn't labelled as one of the above" },
];
export type MoneyIn = { row: number; date: ISODate | null; amountP: number; type: string; from: string; group: MoneyInGroup };

/** The group for an Income-tab type, or null when it isn't mine (never shown). */
export function moneyInGroup(type: string): MoneyInGroup | null {
  const t = type.toLowerCase();
  if (/exclud|not mine/.test(t)) return null;
  if (/payback|split recovery/.test(t)) return "payback";
  if (/refund|reversal|reversed/.test(t)) return "refund";
  if (/cash[\s-]*back|reward/.test(t)) return "cashback";
  if (/self[\s-]*transfer|transfer[\s-]*(?:from|to)[\s-]*self|own[\s-]*a\/?c(?:count)?\b|cash[\s-]*deposit|transfer in|internal transfer/.test(t)) return "transfer";
  if (/salary|stipend|payroll|freelance|consult|interest|rent|pocket money|allowance|bonus|dividend|business|^other$|^income$/.test(t)) return "income";
  return "other";
}

export type Refund = { row: number; date: ISODate | null; amountP: number; note: string; txnRow: number | null };

export type IncomeLayout = { date: number; amount: number; type: number; note: number | null; from: number | null; txnRow: number | null; account?: number | null } | null;

export type IssueKind =
  | "malformed_row"
  | "bad_date"
  | "unknown_category"
  | "split_missing_share"
  | "split_missing_paid_by"
  | "direction_mismatch"
  | "status_mismatch"
  | "balance_mismatch"
  | "unnamed"
  | "out_of_sync"
  | "unlinked_split"
  | "split_without_rows"
  | "possible_same_person"
  | "j_variant"
  | "income_layout_unknown"
  | "tab_missing";

export type DataIssue = {
  kind: IssueKind;
  tab: "Transactions" | "Splits" | "Income";
  row?: number;
  message: string;
  amountP?: number;
};

export type Model = {
  fetchedAt: string;
  writesEnabled: boolean;
  userKey: string;
  txns: Txn[];
  splits: SplitRow[];
  paybacks: Payback[];
  refunds: Refund[];
  /** Salary, pocket money, freelance… (not paybacks, refunds or transfers between your own accounts). */
  income: IncomeEntry[];
  /** Every incoming row, grouped (income, refunds, paybacks, transfers in, cashback, other deposits). */
  moneyIn: MoneyIn[];
  /** Balances from the sheet's optional Balances tab (kept by Instinct). */
  sheetAccounts: Account[];
  /** Every payment out (all Transactions rows, including someone else's and transfers: the money still left
   *  the account) and every deposit whose Income row names the account. Used only to move balances. */
  ledger: Ledger;
  incomeLayout: IncomeLayout;
  pendingMirror: Array<{ row: number; at: string; F: number }>;
  missing: { transactions: boolean; income: boolean; splits: boolean };
  /** Single-row issues found while parsing; cross-row ones are added by rules.ts. */
  issues: DataIssue[];
};

/* ------------------------------------------------------------------ Transactions */

/** Category spellings the sheet uses that mean a known category (owner: "food" = food & delivery). */
export const CATEGORY_ALIASES: Record<string, string> = { food: "food & delivery", transport: "local travel" };

/**
 * Category as written → canonical category (+ optional explicit subcategory). Accepts aliases and the
 * forms "local travel - cabs", "local travel > cabs", "local travel / cabs".
 */
export function parseCategory(v: unknown): { category: string; sub: string | null } {
  const c = normLower(v);
  const m = /^(.+?)\s*(?:>|›|\s-\s|\/)\s*(.+)$/.exec(c);
  if (m) {
    const base = CATEGORY_ALIASES[m[1]] ?? m[1];
    // "local travel - cabs", "food & delivery - ice cream": a subcategory under any known category.
    if (isKnownCategory(base)) return { category: base, sub: m[2] };
  }
  // A known subcategory written on its own (owner, 17 Nov: "ice cream" is a food subcategory).
  if (SUB_ONLY[c]) return { category: SUB_ONLY[c], sub: c };
  return { category: CATEGORY_ALIASES[c] ?? c, sub: null };
}
const SUB_ONLY: Record<string, string> = { "ice cream": "food & delivery", cabs: "local travel" };

export function canonicalCategory(v: unknown): string {
  return parseCategory(v).category;
}

export function parseTxn(r: RawRow, issues: DataIssue[], fx?: FxTable | null): Txn {
  const v = r.v ?? [];
  const at = (i: number) => v[i];
  const flags: TxnFlag[] = [];
  const date = parseDateCell(at(TX.date));
  if (!date) {
    flags.push("bad_date");
    issues.push({ kind: "bad_date", tab: "Transactions", row: r.row, message: `Unparseable date "${normText(at(TX.date))}"` });
  }
  let amountP = toPaise(at(TX.amount));
  // A foreign amount ("USD 23.60") is converted at the ECB rate for its date when rates are loaded; without a rate
  // it stays out of totals as before ("No INR amount").
  let fxInfo: Txn["fx"];
  if (Number.isNaN(amountP) && fx && date) {
    const f = parseForeign(at(TX.amount));
    const inr = f ? convert(f.minor, f.cur, "INR", fx, date) : null;
    const day = f ? ratesOn(fx, date) : null;
    if (f && inr !== null && day) {
      amountP = inr;
      fxInfo = { cur: f.cur, minor: f.minor, rateDate: day.date };
    }
  }
  const amountRaw = Number.isNaN(amountP) ? normText(at(TX.amount)) : "";
  if (Number.isNaN(amountP)) {
    flags.push("bad_amount");
    issues.push({ kind: "malformed_row", tab: "Transactions", row: r.row, message: `Unparseable amount "${normText(at(TX.amount))}"` });
    amountP = 0;
  }
  const { category, sub: explicitSub } = parseCategory(at(TX.category));
  const attribution = normText(at(TX.attribution));
  const attrL = attribution.toLowerCase();
  const payment = normText(at(TX.payment));

  // Rules 1, 2, 6: exclusions.
  let excluded: Txn["excluded"] = null;
  if (category === TRANSFERS) excluded = "transfer";
  // Any category starting with "excluded" ("excluded (brother's)", "excluded - paid by Meera") is not my spending.
  else if (category === BROTHERS || /^excluded\b/.test(category) || attrL.includes("excluded")) excluded = "brother";

  if (category && !isKnownCategory(category)) {
    flags.push("unknown_category");
    issues.push({ kind: "unknown_category", tab: "Transactions", row: r.row, message: `Unknown category "${category}" (still counted)` });
  }
  // Rule 6: attribution flags.
  if (attrL.startsWith("attribution pending")) flags.push("attribution_pending");
  if (attrL.includes("no order email") || attrL.includes("unverified")) flags.push("unverified_order");
  // Rule 7: unknown payment source.
  if (payment.toLowerCase().startsWith("unknown")) flags.push("unknown_payment");

  // Rule 3: mine.
  const isSplit = normLower(at(TX.split)) === "y";
  // J = my share. 0 with K (recoverable) = the full amount means "paid entirely for someone else" (owner, 19 Nov:
  // the ₹4,616 Domino's order was all Ananya's). A blank, or a bare 0, is a missing share (counted in full, flagged).
  const shareCell = at(TX.hisShare);
  let hisShareP = toPaise(shareCell);
  // Unreadable text ("abc") is not a typed zero: it's a missing share (eval finding, 25 Nov).
  const shareGiven = shareCell !== null && shareCell !== undefined && String(shareCell).trim() !== "" && !Number.isNaN(hisShareP);
  if (Number.isNaN(hisShareP)) hisShareP = 0;
  let mineP = amountP;
  if (isSplit) {
    // A 0 counts only when the row confirms it: everything is recoverable (K = the full amount).
    const zeroConfirmed = shareGiven && hisShareP === 0 && amountP > 0 && toPaise(at(TX.recoverable)) === amountP;
    // A share above the bill is a typo, never more spending than was paid (eval finding, 25 Nov).
    if ((hisShareP > 0 && hisShareP <= amountP) || zeroConfirmed) mineP = hisShareP;
    else {
      flags.push("missing_share");
      issues.push({ kind: "split_missing_share", tab: "Transactions", row: r.row, message: "Split row missing his share (counted in full)", amountP });
    }
  }
  if (excluded) mineP = 0;
  // A foreign or unreadable amount is never counted as rupees, even when a split share is typed (eval finding).
  if (flags.includes("bad_amount")) mineP = 0;

  const p = (i: number) => {
    const x = toPaise(at(i));
    return Number.isNaN(x) ? 0 : x;
  };
  return {
    row: r.row,
    date,
    amountP,
    merchant: normText(at(TX.merchant)),
    category,
    subcategory: subcategoryOf(category, normText(at(TX.merchant)), normText(at(TX.rawMerchant)), explicitSub),
    payment,
    notes: normText(at(TX.notes)),
    isSplit,
    splitWith: normText(at(TX.splitWith)),
    hisShareP,
    recoverableP: p(TX.recoverable),
    recoveredP: p(TX.recovered),
    recoveryStatus: normText(at(TX.recoveryStatus)),
    rawMerchant: normText(at(TX.rawMerchant)),
    attribution,
    excluded,
    mineP,
    amountRaw,
    ...(fxInfo ? { fx: fxInfo } : {}),
    flags,
  };
}

/* ------------------------------------------------------------------ Splits */

export function isIOwe(d: unknown): boolean {
  return normLower(d) === "i owe";
}

function statusKeyOf(k: unknown): SplitStatus | null {
  const s = normLower(k);
  return s === "pending" || s === "partially paid" || s === "paid" ? s : null;
}

export function parseSplit(r: RawRow & { f?: SplitRow["formula"] }, userKey: string, issues: DataIssue[]): SplitRow {
  const v = r.v ?? [];
  const at = (i: number) => v[i];
  let malformed = false;
  const amt = (i: number, label: string) => {
    const x = toPaise(at(i));
    if (Number.isNaN(x)) {
      malformed = true;
      issues.push({ kind: "malformed_row", tab: "Splits", row: r.row, message: `Unparseable ${label} "${normText(at(i))}"` });
      return 0;
    }
    return x;
  };
  const shareP = amt(SP.share, "share (E)");
  const settledP = amt(SP.settled, "settled (F)");
  const balanceP = amt(SP.balance, "balance (G)");
  const direction: Direction = isIOwe(at(SP.direction)) ? "i_owe" : "owed_to_me";
  const name = normText(at(SP.name));
  const paidBy = normText(at(SP.paidBy));
  const unnamed = isPlaceholderName(name);
  const linkRaw = at(SP.link);
  const linkNum = typeof linkRaw === "number" ? linkRaw : /^\d+$/.test(normText(linkRaw)) ? Number(normText(linkRaw)) : NaN;

  // Rule 15 key: B on owed-to-me rows, J on "i owe" rows (falls back to B when J is blank or me).
  let personName = name;
  if (direction === "i_owe" && paidBy && nameKey(paidBy) !== userKey && !isPlaceholderName(paidBy)) personName = paidBy;
  const personUnnamed = isPlaceholderName(personName);

  const statusLabel = normText(at(SP.status));
  const removed = normLower(statusLabel) === "removed";
  const row: SplitRow = {
    row: r.row,
    v,
    formula: r.f ?? { B: false, F: false, G: false, K: false },
    date: parseDateCell(at(SP.date)),
    name,
    unnamed,
    description: normText(at(SP.description)),
    direction,
    shareP,
    settledP,
    balanceP,
    outstandingP: Math.max(0, balanceP),
    linkRow: Number.isInteger(linkNum) && linkNum >= 2 ? linkNum : null,
    note: normText(at(SP.note)),
    paidBy,
    statusLabel,
    statusKey: statusKeyOf(statusLabel),
    personKey: personUnnamed ? "" : nameKey(personName),
    personName: personUnnamed ? "" : personName,
    malformed,
    removed,
  };

  // Rule 9 cross-checks (direction stays as D says).
  const jKey = nameKey(paidBy);
  if (direction === "i_owe" && (jKey === "" || jKey === userKey)) {
    issues.push({ kind: "direction_mismatch", tab: "Splits", row: r.row, message: `"i owe" row but paid-by (J) is ${jKey ? "me" : "blank"}`, amountP: row.outstandingP });
  }
  if (direction === "owed_to_me" && jKey !== "" && jKey !== userKey) {
    issues.push({ kind: "direction_mismatch", tab: "Splits", row: r.row, message: `Owed-to-me row but paid-by (J) is "${paidBy}" (maybe should be "i owe")`, amountP: row.outstandingP });
  }
  if (direction === "owed_to_me" && jKey === "") {
    issues.push({ kind: "split_missing_paid_by", tab: "Splits", row: r.row, message: "Split row missing paid-by (J)" });
  }
  // Rule 10 status/balance cross-checks (stored label stays).
  if (!malformed && !removed) {
    for (const m of statusMismatches(row)) issues.push({ kind: m.kind, tab: "Splits", row: r.row, message: m.message, amountP: row.outstandingP });
  }
  // Rule 14.
  if (unnamed) issues.push({ kind: "unnamed", tab: "Splits", row: r.row, message: "Needs a name", amountP: row.outstandingP });
  return row;
}

/** Rule 10: does the stored K agree with F and G, and is G = E − F (±1 paisa)? */
export function statusMismatches(s: Pick<SplitRow, "shareP" | "settledP" | "balanceP" | "statusKey" | "statusLabel">): Array<{ kind: "status_mismatch" | "balance_mismatch"; message: string }> {
  const out: Array<{ kind: "status_mismatch" | "balance_mismatch"; message: string }> = [];
  const { shareP: e, settledP: f, balanceP: g, statusKey: k } = s;
  if (Math.abs(g - (e - f)) > 1) out.push({ kind: "balance_mismatch", message: "Balance (G) is not share (E) − settled (F)" });
  if (k === null) out.push({ kind: "status_mismatch", message: `Unrecognised status "${s.statusLabel}"` });
  else if (k === "paid" && g !== 0) out.push({ kind: "status_mismatch", message: "Marked paid but balance is not 0" });
  else if (k === "pending" && !(f === 0 && g > 0)) out.push({ kind: "status_mismatch", message: "Marked pending but settled/balance disagree" });
  else if (k === "partially paid" && !(f > 0 && g > 0)) out.push({ kind: "status_mismatch", message: "Marked partially paid but settled/balance disagree" });
  return out;
}

/* ------------------------------------------------------------------ Income */

/** Discover the Income layout from its header. Ambiguous or missing columns → null (never guess). */
export function discoverIncomeLayout(header: unknown[]): IncomeLayout {
  const h = header.map((x) => normLower(x));
  const find = (re: RegExp) => {
    const hits = h.map((x, i) => (re.test(x) ? i : -1)).filter((i) => i >= 0);
    return hits.length === 1 ? hits[0] : hits.length === 0 ? -1 : -2;
  };
  const date = find(/\bdate\b/);
  const amount = find(/\bamount\b|\binr\b|₹/);
  const type = find(/\btype\b|\bcategory\b|\bkind\b/);
  const note = find(/\bnotes?\b|\bdescription\b|\bdetails?\b|\bremarks?\b/);
  const from = find(/^from\b|\bpayer\b|\bperson\b/);
  const txnRow = find(/transactions? row/);
  // Which of my accounts it went into ("Account", "To account", "Credited to", "Bank"): optional, used for balances.
  const account = find(/^(?:to |into |credited to |received in )?(?:account|bank|a\/c)\b/);
  if (date < 0 || amount < 0 || type < 0) return null;
  return { date, amount, type, note: note >= 0 ? note : null, from: from >= 0 ? from : null, txnRow: txnRow >= 0 ? txnRow : null, account: account >= 0 ? account : null };
}

export const PAYBACK_TYPE = "payback (split recovery)";

/** Rule 12: Income is read only for "Recent paybacks"; never totalled into spend. */
export function parsePaybacks(income: RawSheet["income"], layout: IncomeLayout): Payback[] {
  if (!layout) return [];
  const out: Payback[] = [];
  for (const r of income.rows) {
    const v = r.v ?? [];
    if (normLower(v[layout.type]) !== PAYBACK_TYPE) continue;
    const amountP = toPaise(v[layout.amount]);
    out.push({
      row: r.row,
      date: parseDateCell(v[layout.date]),
      amountP: Number.isNaN(amountP) ? 0 : amountP,
      note: layout.note === null ? "" : normText(v[layout.note]),
      from: layout.from === null ? "" : normText(v[layout.from]),
    });
  }
  return out.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.row - a.row);
}

export const REFUND_TYPE = "refund";

/** Refund rows from Income (positive amounts, paise). Never part of any spend total except as a subtraction. */
export function parseRefunds(income: RawSheet["income"], layout: IncomeLayout): Refund[] {
  if (!layout) return [];
  const out: Refund[] = [];
  for (const r of income.rows) {
    const v = r.v ?? [];
    if (normLower(v[layout.type]) !== REFUND_TYPE) continue;
    const amountP = Math.abs(toPaise(v[layout.amount]));
    const link = layout.txnRow === null ? NaN : Number(normText(v[layout.txnRow]));
    out.push({
      row: r.row,
      date: parseDateCell(v[layout.date]),
      amountP: Number.isNaN(amountP) ? 0 : amountP,
      note: layout.note === null ? "" : normText(v[layout.note]),
      txnRow: Number.isInteger(link) && link >= 2 ? link : null,
    });
  }
  return out;
}

export function parseMoneyIn(income: RawSheet["income"], layout: IncomeLayout): MoneyIn[] {
  if (!layout) return [];
  const out: MoneyIn[] = [];
  for (const r of income.rows) {
    const v = r.v ?? [];
    const type = normLower(v[layout.type]);
    if (!type) continue;
    const group = moneyInGroup(type);
    if (!group) continue;
    const amountP = Math.abs(toPaise(v[layout.amount]));
    if (Number.isNaN(amountP) || amountP === 0) continue;
    out.push({ row: r.row, date: parseDateCell(v[layout.date]), amountP, type, from: layout.from === null ? "" : normText(v[layout.from]), group });
  }
  return out;
}

/** Earnings only (the "Income" group): what budgets count as money you earned. */
export function parseIncome(income: RawSheet["income"], layout: IncomeLayout): IncomeEntry[] {
  return parseMoneyIn(income, layout)
    .filter((m) => m.group === "income")
    .map(({ row, date, amountP, type, from }) => ({ row, date, amountP, type, from }));
}

/* ------------------------------------------------------------------ Whole sheet */

export function parseSheet(raw: RawSheet, opts: { userName?: string; fx?: FxTable | null } = {}): Model {
  const userKey = nameKey(opts.userName || "Vishu");
  const issues: DataIssue[] = [];
  const parsedTxns = (raw.transactions ?? []).map((r) => parseTxn(r, issues, opts.fx));
  // Owner (17 Nov): "anything that's not mine should not be seen on the app". Rows marked as someone
  // else's (brother's, cousin's, "excluded - not mine") are dropped here, so no view, total, flag or
  // notification ever shows them. Transfers between my own accounts stay (they are mine, just not spending).
  const notMine = new Set(parsedTxns.filter((t) => t.excluded === "brother").map((t) => t.row));
  const txns = parsedTxns.filter((t) => !notMine.has(t.row));
  for (let i = issues.length - 1; i >= 0; i--) if (issues[i]!.tab === "Transactions" && issues[i]!.row !== undefined && notMine.has(issues[i]!.row!)) issues.splice(i, 1);
  // Rows removed from a split (K = "removed") stay in the sheet but are not part of any bill or balance.
  const splits = (raw.splits ?? []).map((r) => parseSplit(r, userKey, issues)).filter((s) => !s.removed);
  const incomeLayout = raw.incomeMissing ? null : discoverIncomeLayout(raw.income?.header ?? []);
  if (!raw.incomeMissing && !incomeLayout && (raw.income?.rows?.length ?? 0) > 0) {
    issues.push({ kind: "income_layout_unknown", tab: "Income", message: "Income columns could not be identified from the header; paybacks hidden" });
  }
  const missing = { transactions: !!raw.transactionsMissing, income: !!raw.incomeMissing, splits: !!raw.splitsMissing };
  for (const [tab, isMissing] of [["Transactions", missing.transactions], ["Income", missing.income], ["Splits", missing.splits]] as const) {
    if (isMissing) issues.push({ kind: "tab_missing", tab, message: `The ${tab} tab is missing` });
  }
  return {
    fetchedAt: raw.fetchedAt,
    writesEnabled: !!raw.writesEnabled,
    userKey,
    txns,
    splits,
    paybacks: parsePaybacks(raw.income ?? { header: [], rows: [] }, incomeLayout),
    refunds: parseRefunds(raw.income ?? { header: [], rows: [] }, incomeLayout).filter((r) => r.txnRow === null || !notMine.has(r.txnRow)),
    income: parseIncome(raw.income ?? { header: [], rows: [] }, incomeLayout),
    moneyIn: parseMoneyIn(raw.income ?? { header: [], rows: [] }, incomeLayout),
    sheetAccounts: parseBalancesTab(raw.balances),
    ledger: {
      // Every Transactions row (someone else's share and transfers included: the money still left the account).
      out: parsedTxns
        .filter((t) => t.amountRaw || (t.amountP !== 0 && !Number.isNaN(t.amountP)))
        // Paid by someone else: no account of mine moved (owner data, 23 Dec).
        .filter((t) => !paidBySomeoneElse(t.payment, t.attribution))
        .map((t) => {
          const text = [t.merchant, t.rawMerchant && t.rawMerchant !== t.merchant ? t.rawMerchant : "", t.notes].filter(Boolean).join(" | ").slice(0, 700);
          return {
            row: t.row,
            date: t.date,
            amountP: t.amountRaw ? 0 : t.amountP,
            payment: t.payment,
            merchant: t.merchant,
            effTime: effectiveTime(t.notes),
            alertTime: alertTime(t.notes),
            text,
            transfer: t.excluded === "transfer" || /^transfers?$/.test(t.category),
            ...(notMine.has(t.row) ? { notMine: true } : {}),
            foreign: !!t.amountRaw,
            ...(t.fx ? { fx: { cur: t.fx.cur, minor: t.fx.minor } } : {}),
            refs: refsIn(text),
          };
        }),
      // Every Income row, signed; the receiving account may be unknown (then it stays unallocated).
      in: !incomeLayout
        ? []
        : (raw.income?.rows ?? []).flatMap((r): Ledger["in"] => {
            const v = r.v ?? [];
            const account = incomeLayout.account == null ? "" : normText(v[incomeLayout.account]);
            const amountP = toPaise(v[incomeLayout.amount]);
            const rawAmt = normText(v[incomeLayout.amount]);
            // A foreign amount ("USD 50.00") is kept as foreign so Balances lists it (eval finding, 25 Nov); blank/0 rows are skipped.
            const incDate = parseDateCell(v[incomeLayout.date]);
            const f = Number.isNaN(amountP) ? parseForeign(rawAmt) : null;
            const inr = f && opts.fx ? convert(f.minor, f.cur, "INR", opts.fx, incDate) : null;
            if (inr !== null) return [{ row: r.row, date: incDate, amountP: inr, account, effTime: effectiveTime(incomeLayout.note === null ? "" : normText(v[incomeLayout.note])), text: rawAmt, refs: [], type: normText(v[incomeLayout.type]), linked: incomeLayout.txnRow !== null && normText(v[incomeLayout.txnRow]) !== "", fx: { cur: f!.cur, minor: f!.minor } }];
            const foreign = Number.isNaN(amountP) && /[a-z]{3}\s*[\d.,]+|[$€£¥]/i.test(rawAmt);
            if (!foreign && (Number.isNaN(amountP) || amountP === 0)) return [];
            const note = incomeLayout.note === null ? "" : normText(v[incomeLayout.note]);
            const from = incomeLayout.from === null ? "" : normText(v[incomeLayout.from]);
            const text = [from || normText(v[incomeLayout.type]), note].filter(Boolean).join(" | ").slice(0, 600);
            const type = normText(v[incomeLayout.type]);
            const linked = incomeLayout.txnRow !== null && normText(v[incomeLayout.txnRow]) !== "";
            return [{ row: r.row, date: parseDateCell(v[incomeLayout.date]), amountP: foreign ? 0 : amountP, account, effTime: effectiveTime(note), text, refs: refsIn(text), type, linked, ...(foreign ? { foreign: true } : {}) }];
          }),
    },
    incomeLayout,
    pendingMirror: raw.pendingMirror ?? [],
    missing,
    issues,
  };
}
