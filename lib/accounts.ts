/**
 * Accounts and balances (owner, 17 Nov 2026: "a different module for Account balance").
 * Balances are typed by the user whenever they check them, or filled from an uploaded bank statement's
 * closing balance. Nothing is estimated: each balance shows how old it is. Amounts in paise.
 *  - bank / cash / wallet: money you have (can be negative for an overdrawn account).
 *  - credit: the card's outstanding dues (what you owe), entered as a positive amount.
 */
import { z } from "zod";
import { diffDays, type ISODate } from "./dates";
import { bankIn, paymentAccount } from "./payments";
import { toPaise } from "./money";
import { CUR_CODES, convert, isCur, parseForeign, type Cur, type FxTable } from "./currency";

export const ACCOUNT_KINDS = [
  { id: "bank", label: "Bank account" },
  { id: "cash", label: "Cash" },
  { id: "wallet", label: "Wallet / UPI Lite" },
  { id: "credit", label: "Credit card (dues)" },
] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number]["id"];

/** A balance older than this is shown as out of date. */
export const STALE_DAYS = 30;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const AccountSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().trim().min(1, "Name the account").max(40),
  kind: z.enum(["bank", "cash", "wallet", "credit"]),
  balanceP: z.number().int().min(-1e12).max(1e12),
  asOf: isoDate,
  source: z.enum(["manual", "statement", "sheet"]),
  /** Last Transactions row already included in this balance (payments in later rows are applied on top). */
  throughRow: z.number().int().min(1).max(1e7).optional(),
  /** Time of day the balance was taken (IST "HH:MM"). */
  asOfTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  /** "metadata" = an email/SMS alert time, not proof of when the balance took effect (can't order same-day events). */
  asOfTimeKind: z.enum(["effective", "metadata"]).optional(),
  /** Last Income row already reflected (checkpoint for the incoming stream, like throughRow for outgoing). */
  throughIncomeRow: z.number().int().min(1).max(1e7).optional(),
  /** Card / account ending, to recognise "HSBC4417 bill payment". */
  last4: z.string().regex(/^\d{4}$/).optional(),
  /** The account's currency (default INR). balanceP is in its minor units (cents for USD). Owner, 25 Nov. */
  currency: z.enum(CUR_CODES as unknown as [Cur, ...Cur[]]).optional(),
});
export type Account = z.infer<typeof AccountSchema>;

/**
 * Your answer for a movement on a balance's own date whose order couldn't be proven (owner, 19 Nov: "After 72,000,
 * I paid 19,000 of the bill"). Tied to that exact balance (account + its As of date): a newer balance makes it moot,
 * so nothing is replayed. after = it happened after the balance; false = it was already included.
 */
export const OrderingSchema = z.strictObject({
  key: z.string().min(1).max(60),
  asOf: isoDate,
  sheet: z.enum(["out", "in"]),
  row: z.number().int().min(1).max(1e7),
  after: z.boolean(),
  at: z.string().max(40),
});
export type Ordering = z.infer<typeof OrderingSchema>;

export const AccountsStateSchema = z
  .strictObject({
    version: z.literal(1),
    accounts: z.array(AccountSchema).max(30),
    updatedAt: z.string().max(40),
    orderings: z.array(OrderingSchema).max(300).optional(),
    /** People in Splits who use another currency (name key → currency); owner, 25 Nov. */
    people: z.record(z.string().max(60), z.enum(CUR_CODES as unknown as [Cur, ...Cur[]])).refine((r) => Object.keys(r).length <= 200, "Too many people").optional(),
  })
  .refine((s) => new Set(s.accounts.map((a) => a.id)).size === s.accounts.length, { message: "Duplicate account" })
  .refine((s) => s.accounts.every((a) => a.kind !== "credit" || a.balanceP >= 0), { message: "Card dues can't be negative" });
export type AccountsState = z.infer<typeof AccountsStateSchema>;

export const EMPTY_ACCOUNTS: AccountsState = { version: 1, accounts: [], updatedAt: "" };

export type AccountView = Account & { ageDays: number; stale: boolean; future: boolean };

/**
 * Totals kept apart (spec 19 Nov): money in bank accounts and wallets is the headline; physical cash in hand
 * and card dues are separate figures; net position (bank + cash − dues) is secondary and labelled as such.
 */
export function accountsSummary(state: AccountsState | null, today: ISODate, fx?: FxTable | null) {
  const list: AccountView[] = (state?.accounts ?? []).map((a) => {
    const ageDays = diffDays(a.asOf, today);
    return { ...a, ageDays: Math.max(0, ageDays), stale: ageDays > STALE_DAYS, future: ageDays < 0 };
  });
  // Totals are in INR: a foreign-currency account counts at today's (latest) rate; without a rate it's left out
  // of the totals and counted in `unconverted`.
  const inr = (a: AccountView): number | null => (!a.currency || a.currency === "INR" ? a.balanceP : convert(a.balanceP, a.currency, "INR", fx, today));
  const sum = (xs: AccountView[]) => xs.reduce((s, a) => s + (inr(a) ?? 0), 0);
  const bankP = sum(list.filter((a) => a.kind === "bank" || a.kind === "wallet"));
  const cashP = sum(list.filter((a) => a.kind === "cash"));
  const duesP = sum(list.filter((a) => a.kind === "credit"));
  const unconverted = list.filter((a) => inr(a) === null).length;
  const haveP = bankP + cashP;
  const order: Record<AccountKind, number> = { bank: 0, wallet: 1, cash: 2, credit: 3 };
  return {
    accounts: [...list].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name)),
    bankP,
    cashP,
    hasCash: list.some((a) => a.kind === "cash"),
    hasCards: list.some((a) => a.kind === "credit"),
    duesP,
    /** Secondary only: bank + cash − card dues. */
    netP: haveP - duesP,
    staleCount: list.filter((a) => a.stale).length,
    unconverted,
    oldestAsOf: list.reduce<ISODate | null>((m, a) => (!m || a.asOf < m ? a.asOf : m), null),
  };
}
export type AccountsSummary = ReturnType<typeof accountsSummary>;

/** A short, stable id from a name ("HDFC Savings" → "hdfc-savings"), unique among existing ids. */
export function accountId(name: string, taken: Iterable<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "account";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * Put a balance on an account (new or existing). A statement balance never overwrites a newer balance
 * the user typed; a typed balance always wins.
 */
export function setBalance(state: AccountsState, input: { id?: string; name: string; kind: AccountKind; balanceP: number; asOf: ISODate; source: Account["source"]; throughRow?: number; throughIncomeRow?: number; currency?: Cur }, now = new Date()): AccountsState {
  const existing = input.id ? state.accounts.find((a) => a.id === input.id) : undefined;
  if (existing && input.source === "statement" && existing.asOf > input.asOf) return state;
  const id = existing?.id ?? accountId(input.name, state.accounts.map((a) => a.id));
  const next: Account = { id, name: input.name.trim(), kind: input.kind, balanceP: input.balanceP, asOf: input.asOf, source: input.source, ...(input.throughRow ? { throughRow: input.throughRow } : {}), ...(input.throughIncomeRow ? { throughIncomeRow: input.throughIncomeRow } : {}), ...(existing?.last4 ? { last4: existing.last4 } : {}), ...((input.currency ?? existing?.currency) && (input.currency ?? existing?.currency) !== "INR" ? { currency: input.currency ?? existing!.currency } : {}) };
  const accounts = existing ? state.accounts.map((a) => (a.id === id ? next : a)) : [...state.accounts, next];
  return { version: 1, accounts, updatedAt: now.toISOString(), ...(state.orderings ? { orderings: state.orderings } : {}) };
}

export function removeAccount(state: AccountsState, id: string, now = new Date()): AccountsState {
  return { version: 1, accounts: state.accounts.filter((a) => a.id !== id), updatedAt: now.toISOString(), ...(state.orderings ? { orderings: state.orderings } : {}) };
}

/**
 * Accounts seen in your spending (Transactions "Paid with"), so Balances isn't empty on day one: one bank
 * account per bank (its UPI, debit card and net banking all draw from it), one per credit card, and cash.
 * Accounts you already added (same name) are left out. Most-used first.
 */
export function suggestAccounts(payments: string[], state: AccountsState | null): Array<{ name: string; kind: AccountKind; uses: number }> {
  const out = new Map<string, { name: string; kind: AccountKind; uses: number }>();
  for (const raw of payments) {
    const a = paymentAccount(raw);
    let s: { name: string; kind: AccountKind } | null = null;
    if (a.kind === "cash") s = { name: "Cash", kind: "cash" };
    else if (a.kind === "credit") s = { name: a.label.replace(" Credit", " credit card"), kind: "credit" };
    else if ((a.kind === "upi" || a.kind === "debit" || a.kind === "netbanking") && a.bank) s = { name: `${a.bank} bank account`, kind: "bank" };
    if (!s) continue;
    const k = s.name.toLowerCase();
    out.set(k, { ...s, uses: (out.get(k)?.uses ?? 0) + 1 });
  }
  // Already added (or in the sheet's Balances tab) under another name? Same type + same bank counts as the same
  // account ("HSBC credit card" covers the suggestion "HSBC credit card ·4417"; "Axis Savings" covers "Axis bank account"),
  // unless both carry different card endings.
  const existing = state?.accounts ?? [];
  const ending = (n: string) => /·\s*(\d{4})/.exec(n)?.[1] ?? null;
  const covered = (s: { name: string; kind: AccountKind }) =>
    existing.some((a) => {
      if (a.name.toLowerCase() === s.name.toLowerCase()) return true;
      if (a.kind !== s.kind) return false;
      const bank = s.name.split(" ")[0]!.toLowerCase();
      if (s.kind !== "cash" && !a.name.toLowerCase().split(/[\s·]+/).includes(bank)) return false;
      const e1 = ending(a.name), e2 = ending(s.name);
      return !e1 || !e2 || e1 === e2;
    });
  return [...out.values()].filter((s) => !covered(s)).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
}

/**
 * The sheet's Balances tab (kept by Instinct) → accounts. Columns are found by header name. Rows with a
 * foreign or unreadable balance, an unknown type or no date are skipped (never guessed).
 */
export function parseBalancesTab(tab: { header: unknown[]; rows: Array<{ row: number; v: unknown[] }> } | undefined): Account[] {
  if (!tab) return [];
  const h = tab.header.map((x) => String(x ?? "").trim().toLowerCase());
  const col = (re: RegExp) => h.findIndex((x) => re.test(x));
  const c = { name: col(/^account|^name/), kind: col(/^type|^kind/), bal: col(/balance|amount|due/), asOf: col(/as of|date|updated/), through: col(/through row|last row|up to row|upto row/), last4: col(/last ?4|ending/), source: col(/^source/), cur: col(/^currency|^ccy/) };
  if (c.name < 0 || c.kind < 0 || c.bal < 0 || c.asOf < 0) return [];
  const out: Account[] = [];
  const ids: string[] = [];
  for (const r of tab.rows) {
    const name = String(r.v[c.name] ?? "").trim().slice(0, 40);
    const kind = String(r.v[c.kind] ?? "").trim().toLowerCase();
    const raw = r.v[c.bal];
    // "Rs 69,185.89", "₹1,200", "INR 500", "Rs 61,804.48 owed", "200.00 Dr" (overdrawn). Foreign text is skipped.
    const text = String(raw ?? "").trim();
    const overdrawn = /\bdr\.?$/i.test(text);
    // A card statement "1,200.00 Cr" means the card is in credit (negative dues), not ₹1,200 owed (eval finding, 25 Nov).
    const inCredit = /\bcr\.?$/i.test(text);
    const cleaned = text.replace(/^(?:rs\.?|inr|₹)\s*/i, "").replace(/\s*(?:owed|due|outstanding|cr\.?|dr\.?)$/i, "").trim();
    // A foreign-currency account (owner, 25 Nov): "USD 1,200.50" in Balance, or a Currency column.
    const colCur = c.cur >= 0 ? String(r.v[c.cur] ?? "").trim().toUpperCase() : "";
    const foreignBal = typeof raw === "number" ? null : parseForeign(cleaned);
    const acctCur: Cur | undefined = foreignBal?.cur ?? (isCur(colCur) && colCur !== "INR" ? colCur : undefined);
    const parsed = foreignBal ? foreignBal.minor : typeof raw === "number" ? Math.round(raw * 100) : toPaise(cleaned);
    const balanceP = overdrawn && !Number.isNaN(parsed) ? -Math.abs(parsed) : parsed;
    const asOf = /^(\d{4}-\d{2}-\d{2})/.exec(String(r.v[c.asOf] ?? "").trim())?.[1];
    // A blank Balance cell is a missing figure, never ₹0 (eval finding, 25 Nov).
    if (typeof raw !== "number" && !text) continue;
    if (!name || !["bank", "cash", "wallet", "credit"].includes(kind) || Number.isNaN(balanceP) || !asOf) continue;
    const id = accountId(`sheet ${name}`, ids);
    ids.push(id);
    const through = c.through >= 0 ? Math.trunc(Number(String(r.v[c.through] ?? "").trim())) : NaN;
    const time = /^\d{4}-\d{2}-\d{2}[ T]([01]\d|2[0-3]):([0-5]\d)/.exec(String(r.v[c.asOf] ?? "").trim());
    const last4 = c.last4 >= 0 ? /(\d{4})\s*$/.exec(String(r.v[c.last4] ?? "").trim())?.[1] : undefined;
    out.push({
      id,
      name,
      kind: kind as AccountKind,
      balanceP: kind === "credit" ? (inCredit ? -Math.abs(balanceP) : Math.abs(balanceP)) : balanceP,
      asOf,
      source: "sheet",
      ...(acctCur ? { currency: acctCur } : {}),
      ...(Number.isFinite(through) && through >= 1 ? { throughRow: through } : {}),
      // A time from an alert/email is metadata, not proof of when the balance took effect.
      ...(time ? { asOfTime: `${time[1]}:${time[2]}`, asOfTimeKind: c.source >= 0 && /alert|email|sms|metadata|not transaction time/i.test(String(r.v[c.source] ?? "")) ? ("metadata" as const) : ("effective" as const) } : {}),
      ...(last4 ? { last4 } : {}),
    });
  }
  return out;
}

/** Same account? Names compared without case, spaces or punctuation ("Axis Savings" = "axis  savings."). */
export const accountKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * What you saved yourself, cleaned (audit 17 Nov): never a copy of a sheet balance (an earlier bug saved the
 * sheet's rows along with yours), and one entry per account name — the newest balance wins.
 */
export function storedOnly(state: AccountsState | null): AccountsState | null {
  if (!state) return null;
  const best = new Map<string, Account>();
  for (const a of state.accounts) {
    if (a.source === "sheet") continue;
    const k = accountKey(a.name);
    const cur = best.get(k);
    if (!cur || a.asOf >= cur.asOf) best.set(k, a);
  }
  const keep = new Set(best.values());
  return { ...state, accounts: state.accounts.filter((a) => keep.has(a)) };
}

/**
 * The list you see: your saved balances plus the sheet's Balances tab, one row per account. For the same
 * account, the newer balance wins; on the same date your typed balance wins.
 */
export function mergeSheetAccounts(state: AccountsState | null, sheet: Account[]): AccountsState | null {
  const base = storedOnly(state);
  if (!sheet.length) return base;
  const mine = new Map((base ?? EMPTY_ACCOUNTS).accounts.map((a) => [accountKey(a.name), a]));
  const fromSheet = new Map<string, Account>();
  for (const s of sheet) {
    const k = accountKey(s.name);
    const other = fromSheet.get(k);
    if (!other || s.asOf > other.asOf) fromSheet.set(k, s);
  }
  const winners = [...fromSheet.entries()].filter(([k, s]) => !mine.has(k) || s.asOf > mine.get(k)!.asOf);
  const sheetWins = new Set(winners.map(([k]) => k));
  return { ...(base ?? EMPTY_ACCOUNTS), accounts: [...(base ?? EMPTY_ACCOUNTS).accounts.filter((a) => !sheetWins.has(accountKey(a.name))), ...winners.map(([, s]) => s)] };
}

/* ------------------------------------------------------------------ Running balances (owner, 19 Nov 2026) */

/**
 * A running balance is a DERIVED view on top of a snapshot (typed, statement or the sheet's Balances tab); the
 * snapshot itself is never changed. Movements come from what the sheet records:
 *  - Transactions = money out of the account named in "Paid with", the FULL amount actually paid (including
 *    shares fronted for friends and rows excluded from my spending): a bank/wallet/cash balance goes down, a
 *    card's dues go up.
 *  - A card bill payment (a transfer row) has two legs: the paying account (from "Paid with") and the card it
 *    paid, only when the row names that card by its ending ("CRED (HSBC4417 bill payment)", "card xx6214").
 *    The paying bank never implies the card; an unnamed target stays unresolved.
 *  - Income = money in, signed (a negative reversal reduces the account), to the account its row names. Rows
 *    with no known receiving account stay unallocated and visible.
 * Timing per account: dated before the snapshot → already in it; after → applied; on the snapshot's date →
 * applied/excluded only when ordering is proven (an explicit row checkpoint, or both an effective payment time
 * and an effective snapshot time); otherwise shown as same-day uncertainty, never silently in or out. Alert,
 * email and SMS times are metadata, not effective times. A row's position never makes an older event "new".
 * Events with the same stable reference (UPI ref, order id) in the same direction count once.
 */
/** merchant = Transactions C, the row's name: a card settlement's target card is read from it only (never from notes). */
export type LedgerOut = { row: number; date: ISODate | null; amountP: number; payment: string; merchant?: string; notMine?: boolean; effTime?: string | null; alertTime?: string | null; text?: string; transfer?: boolean; foreign?: boolean; refs?: string[]; fx?: { cur: Cur; minor: number } };
/** type = Income D; linked = the "matched recovery (Transactions row)" column is filled. */
export type LedgerIn = { row: number; date: ISODate | null; amountP: number; account: string; effTime?: string | null; text?: string; refs?: string[]; type?: string; linked?: boolean; foreign?: boolean; fx?: { cur: Cur; minor: number } };
export type Ledger = { out: LedgerOut[]; in: LedgerIn[] };

/**
 * Someone else paid, so none of my accounts moved: "paid by Meera (not his account)" in Paid with, or a not-mine
 * note saying the other person paid directly ("for Radhika, she paid directly") or "user did not pay". Owner data, 23 Dec.
 */
export function paidBySomeoneElse(payment: string, attribution = ""): boolean {
  if (/\bnot (?:his|her|my) (?:own )?account\b|\bnot paid by (?:him|her|me)\b/i.test(payment ?? "")) return true;
  return /\bexcluded\b/i.test(attribution ?? "") && /\b(?:she|he|they) paid (?:it |for it )?directly\b|\bpaid directly by\b|\b(?:user|i|he|she|vishu) did(?: not|n't) pay\b/i.test(attribution ?? "");
}

/** Effective time from "[time 21:39 transaction IST]" / "[time 21:39 order IST]" only (not alert metadata). */
export function effectiveTime(notes: string): string | null {
  const m = /\[time\s+([01]\d|2[0-3]):([0-5]\d)\s+(?:transaction|order)\s+IST\]/i.exec(notes ?? "");
  return m ? `${m[1]}:${m[2]}` : null;
}
/** Alert/email time ("[alert 16:32 IST]"): shown, never used to order events. */
export function alertTime(notes: string): string | null {
  const m = /\[alert\s+([01]\d|2[0-3]):([0-5]\d)\b/i.exec(notes ?? "");
  return m ? `${m[1]}:${m[2]}` : null;
}
/** Kept for callers of the earlier API: effective time only. */
export const timeInNote = effectiveTime;

/** Stable references in a note: UPI/bank refs, UTR/RRN, CRED/merchant order ids. Lower-cased. */
export function refsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of (text ?? "").matchAll(/\b(?:upi\s*)?(?:ref(?:erence)?|utr|rrn)\s*(?:no\.?|#|:)?\s*((?=[a-z]*\d)[a-z0-9]{8,})/gi)) out.add(`ref:${m[1]!.toLowerCase()}`);
  for (const m of (text ?? "").matchAll(/\border\s*(?:id|no\.?|#|:)?\s*((?=[a-z]*\d)[a-z0-9]{8,})/gi)) out.add(`order:${m[1]!.toLowerCase()}`);
  return [...out];
}

export type SameDay = { row: number; stream: "out" | "in"; deltaP: number; label: string; time: string | null };
export type Movement = { startP: number; nowP: number; outP: number; outCount: number; inP: number; inCount: number; billP: number; billCount: number; sameDay: SameDay[]; sameDayP: number; confirmed: Array<SameDay & { after: boolean }>;
  /** Same-day movements with no time, counted as after a timed balance (owner, 3 Dec); "Already included" undoes one. */
  assumed: SameDay[] };
export type UnplacedWhy = "no_account" | "ambiguous" | "no_cash_baseline" | "card_unknown" | "source_unknown" | "foreign" | "receiving_unknown" | "no_date" | "duplicate_ref" | "possible_duplicate" | "pair_candidate" | "refund_unlinked" | "receiving_missing";
/** Something not applied to any balance, with the reason. stream = the tab its row is in ("out" Transactions, "in" Income). */
export type Unplaced = { row: number; stream: "out" | "in"; date: ISODate | null; amountP: number; label: string; why: UnplacedWhy; note?: string };

const endingOf0 = (n: string) => /(?:·|x{2,}|\*{2,}|ending|card)\s*(\d{4})\b/i.exec(n)?.[1] ?? null;
const endingOf = (n: string) => endingOf0(n);
const endingOfAcct = (a: Account) => a.last4 ?? endingOf0(a.name);

/** The one account a "Paid with" / Income account text belongs to, or why not. */
export function resolveAccount(accounts: Account[], text: string): { account: Account } | { why: "no_account" | "ambiguous" | "no_cash_baseline" } {
  const t = text.trim();
  if (!t) return { why: "no_account" };
  const exact = accounts.filter((a) => accountKey(a.name) === accountKey(t));
  if (exact.length === 1) return { account: exact[0]! };
  // A bare account ending that matches exactly one account of that bank ("HSBC 0091 credit" in an Income row means
  // money credited to the account ending 0091, not a credit card): that account (owner data, 1 Dec).
  const fours = [...t.matchAll(/(?:^|[^\d])(\d{4})(?![\d])/g)].map((m) => m[1]!);
  if (fours.length) {
    const tb = bankIn(t);
    const hit = accounts.filter((a) => { const e = endingOfAcct(a); return !!e && fours.includes(e) && (!tb || bankIn(a.name) === tb); });
    if (hit.length === 1) return { account: hit[0]! };
  }
  const pa = paymentAccount(t);
  let kind: AccountKind | null = null;
  if (pa.kind === "cash") kind = "cash";
  else if (pa.kind === "credit" || /credit\s*card/i.test(t) || (/\bcredit\b/i.test(t) && endingOf(t))) kind = "credit";
  else if ((pa.kind === "upi" || pa.kind === "debit" || pa.kind === "netbanking") && pa.bank) kind = "bank";
  else if (bankIn(t) && /\b(bank|savings?|salary|current|a\/c|account)\b/i.test(t)) kind = "bank";
  if (!kind) return { why: "no_account" };
  if (kind === "cash") {
    const c = accounts.filter((a) => a.kind === "cash");
    return c.length === 1 ? { account: c[0]! } : c.length ? { why: "ambiguous" } : { why: "no_cash_baseline" };
  }
  const bank = pa.bank ?? bankIn(t);
  if (!bank) return { why: "no_account" };
  let c = accounts.filter((a) => a.kind === kind && bankIn(a.name) === bank);
  const end = endingOf(t);
  if (c.length > 1 && end) c = c.filter((a) => endingOfAcct(a) === end);
  else if (end) c = c.filter((a) => !endingOfAcct(a) || endingOfAcct(a) === end);
  return c.length === 1 ? { account: c[0]! } : c.length > 1 ? { why: "ambiguous" } : { why: "no_account" };
}

/** The one account a payment or deposit belongs to, else null (ambiguous or unknown are never guessed). */
export function matchAccount(accounts: Account[], text: string): Account | null {
  const r = resolveAccount(accounts, text);
  return "account" in r ? r.account : null;
}

const BILL_PAYMENT = /\b(?:credit\s*card|card)\b[^.;|]{0,40}\b(?:bill|payment|dues)\b|\bbill\s*payment\b|\bCRED\b/i;

/**
 * The card a bill-payment transfer paid: only a card named by its ending in the row ("HSBC4417", "card xx6214",
 * "credit card 4417"). Never inferred from the paying bank or from "CRED". null = not a card bill payment.
 */
export function cardPaid(accounts: Account[], e: LedgerOut): Account | null | "unknown" {
  // The row's own name (Transactions C), never its notes: notes can mention a card only as a candidate.
  const text = e.merchant ?? e.text ?? "";
  if (!e.transfer || !BILL_PAYMENT.test(text)) return null;
  const ends = new Set<string>();
  for (const m of text.matchAll(/(?:credit\s*card|card|cc)\s*(?:no\.?\s*)?(?:x{2,}|\*{2,}|ending\s*(?:in\s*)?)?\s*(\d{4})\b/gi)) ends.add(m[1]!);
  for (const m of text.matchAll(/\b(?:hsbc|axis|hdfc|icici|sbi|kotak)\s?(\d{4})\b/gi)) ends.add(m[1]!);
  const byEnd = accounts.filter((a) => a.kind === "credit" && endingOfAcct(a) && ends.has(endingOfAcct(a)!));
  return byEnd.length === 1 ? byEnd[0]! : "unknown";
}

/** Lookup key for your same-day answers. */
export const orderingKey = (a: Pick<Account, "name" | "asOf">, sheet: "out" | "in", row: number) => `${accountKey(a.name)}|${a.asOf}|${sheet}|${row}`;

/** Before, after, or on the snapshot's date with unproven ordering. */
function timing(a: Account, e: { row: number; date: ISODate | null; effTime?: string | null; alertTime?: string | null }, stream: "out" | "in", told?: Map<string, boolean>): "before" | "after" | "same_day" | "assumed_after" {
  if (e.date! < a.asOf) return "before";
  // The checkpoint wins over dates: rows up to it are inside the snapshot even if dated later (INSTINCT §14:
  // "only applies rows after it"; eval finding, 25 Nov).
  const checkpoint = stream === "out" ? a.throughRow : a.throughIncomeRow;
  if (checkpoint && e.row <= checkpoint) return "before";
  if (e.date! > a.asOf) return "after";
  // Same minute proves nothing about the order (eval finding, 25 Nov): fall through to your answer / unknown.
  if (a.asOfTime && a.asOfTimeKind === "effective" && e.effTime && e.effTime !== a.asOfTime) return e.effTime > a.asOfTime ? "after" : "before";
  const yours = told?.get(orderingKey(a, stream, e.row)); // you said so
  if (yours !== undefined) return yours ? "after" : "before";
  // Owner decision (3 Dec): a same-day movement with no time of its own counts as AFTER a balance with a proven
  // (effective) time, e.g. HSBC 16:33. Alert/email-timed balances keep same-day order unknown (19 Nov spec).
  // A row carrying an alert/email time keeps the order unknown (that time is metadata, not proof either way).
  if (a.asOfTime && a.asOfTimeKind === "effective" && !e.effTime && !e.alertTime) return "assumed_after";
  return "same_day";
}

const labelOf = (text: string | undefined, fallback: string) => (text ?? "").split(/\s*\|\s*|\s*\[/)[0]!.slice(0, 60) || fallback;

/** Each account's running balance, its same-day uncertainty, and everything that couldn't be applied. */
// Income rows where no money reached an account: offsets ("non-cash offset (not a bank credit)") and settlements
// recorded in the app without a bank alert ("unconfirmed - no bank alert"). Owner, 3 Dec.
const NO_MONEY_MOVED = /\bnon[-\s]?cash\b|\boffset\b|not a bank credit|no bank (?:credit|receipt|alert)/i;

export function runningBalances(accounts: Account[], ledger: Ledger, orderings: Ordering[] = [], fx?: FxTable | null): { moves: Map<string, Movement>; unplaced: Unplaced[]; uncounted: { count: number; p: number } } {
  const moves = new Map<string, Movement>(accounts.map((a) => [a.id, { startP: a.balanceP, nowP: a.balanceP, outP: 0, outCount: 0, inP: 0, inCount: 0, billP: 0, billCount: 0, sameDay: [], sameDayP: 0, confirmed: [], assumed: [] }]));
  const told = new Map(orderings.map((o) => [`${o.key}|${o.asOf}|${o.sheet}|${o.row}`, o.after]));
  const oldest = accounts.reduce<string | null>((m, a) => (!m || a.asOf < m ? a.asOf : m), null);
  const relevant = (d: ISODate | null) => !d || (!!oldest && d >= oldest);
  const unplaced: Unplaced[] = [];
  const seen = new Set<string>(); // `${stream}|${accountId}|${ref}`

  /** Apply one leg to one account. kind: what the line shows. deltaP: change to balanceP (dues for a card). */
  // stream = direction of the money for this account (used to spot the same event twice); sheet = which tab the
  // row number belongs to (Transactions "out" / Income "in"), for that tab's checkpoint.
  const leg = (a: Account, e: { row: number; date: ISODate | null; effTime?: string | null; alertTime?: string | null; refs?: string[]; text?: string; fx?: { cur: Cur; minor: number } }, stream: "out" | "in", deltaInr: number, kind: "out" | "in" | "bill", label: string, sheet: "out" | "in" = stream): boolean => {
    // In the account's own currency: the original amount when it was paid in that currency, else converted from
    // INR at that day's rate (owner, 25 Nov). No rate → listed as foreign, never guessed.
    const cur = a.currency ?? "INR";
    const sign = deltaInr < 0 ? -1 : 1;
    const own = cur === "INR" ? deltaInr : e.fx && e.fx.cur === cur ? sign * e.fx.minor : convert(deltaInr, "INR", cur, fx, e.date);
    if (own === null) {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: sheet, date: e.date, amountP: Math.abs(deltaInr), label, why: "foreign", note: `No ${cur} rate for that day` });
      return false;
    }
    const deltaP = own;
    // The same event seen twice has the same reference AND amount. One bank credit split across several Income rows
    // (parts of one UPI credit, e.g. paybacks + a transfer) shares the reference with different amounts: each part
    // counts (owner data, 1 Dec).
    const refs = (e.refs ?? []).map((r) => `${r}|${Math.abs(deltaInr)}`);
    if (refs.some((r) => seen.has(`${stream}|${a.id}|${r}`))) {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: sheet, date: e.date, amountP: Math.abs(deltaP), label, why: "duplicate_ref" });
      return false;
    }
    for (const r of refs) seen.add(`${stream}|${a.id}|${r}`);
    const t = timing(a, e, sheet, told);
    const m = moves.get(a.id)!;
    const answer = told.get(orderingKey(a, sheet, e.row));
    if (answer !== undefined && e.date === a.asOf) m.confirmed.push({ row: e.row, stream: sheet, deltaP, label, time: e.effTime ?? null, after: answer });
    if (t === "before") return true;
    if (t === "same_day") {
      m.sameDay.push({ row: e.row, stream: sheet, deltaP, label, time: e.effTime ?? null });
      m.sameDayP += deltaP;
      return true;
    }
    if (t === "assumed_after") m.assumed.push({ row: e.row, stream: sheet, deltaP, label, time: null });
    m.nowP += deltaP;
    if (kind === "out") (m.outP += Math.abs(deltaP)), m.outCount++;
    else if (kind === "bill") (m.billP += Math.abs(deltaP)), m.billCount++;
    else (m.inP += deltaP * (a.kind === "credit" ? -1 : 1)), m.inCount++;
    return true;
  };

  const billLegs: Array<{ card: Account; date: ISODate; amountP: number; refs: string[] }> = [];
  const settlements: Array<{ e: LedgerOut; src: Account | null; card: Account | null; isBill: boolean }> = [];
  for (const e of ledger.out) {
    const label = labelOf(e.text, e.payment);
    if (e.foreign) {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: "out", date: e.date, amountP: 0, label, why: "foreign" });
      continue;
    }
    if (!e.amountP) continue;
    if (!e.date) {
      unplaced.push({ row: e.row, stream: "out", date: null, amountP: e.amountP, label, why: "no_date" });
      continue;
    }
    // Leg 1: the account that paid (the full amount actually paid, whatever share was mine).
    const src = resolveAccount(accounts, e.payment);
    const card = cardPaid(accounts, e);
    settlements.push({ e, src: "account" in src ? src.account : null, card: card && card !== "unknown" ? card : null, isBill: card !== null });
    if ("account" in src) leg(src.account, e, "out", src.account.kind === "credit" ? e.amountP : -e.amountP, "out", label);
    // A card settlement known only from the card side (statement credit): the card leg stands; the paying bank
    // is flagged, never guessed.
    // Someone else's row (not mine) with no known account: never listed (owner, 17 Nov: not-mine rows are never shown).
    else if (e.notMine && !card) continue;
    else if (relevant(e.date)) unplaced.push({ row: e.row, stream: "out", date: e.date, amountP: e.amountP, label, why: card && card !== "unknown" ? "source_unknown" : src.why });
    // Leg 2: a card bill payment also lowers the dues of the card it names.
    if (card === "unknown") {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: "out", date: e.date, amountP: e.amountP, label, why: "card_unknown" });
    } else if (card && !("account" in src && src.account === card)) {
      if (leg(card, e, "in", -e.amountP, "bill", label, "out")) billLegs.push({ card, date: e.date, amountP: e.amountP, refs: e.refs ?? [] });
    }
  }
  const arrived: Array<{ account: Account; amountP: number; date: ISODate }> = [];
  for (const e of ledger.in) {
    const label = labelOf(e.text, `Income row ${e.row}`);
    // No money moved: a settlement recorded as an offset ("non-cash offset (not a bank credit)"). Not added to any
    // balance and not listed as missing an account.
    if (NO_MONEY_MOVED.test(e.account)) continue;
    if (e.foreign) {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: "in", date: e.date, amountP: 0, label, why: "foreign" });
      continue;
    }
    if (!e.amountP) continue;
    if (!e.date) {
      unplaced.push({ row: e.row, stream: "in", date: null, amountP: e.amountP, label, why: "no_date" });
      continue;
    }
    const dst = resolveAccount(accounts, e.account);
    if (!("account" in dst)) {
      if (relevant(e.date)) unplaced.push({ row: e.row, stream: "in", date: e.date, amountP: e.amountP, label, why: dst.why === "no_account" ? "receiving_unknown" : dst.why });
      continue;
    }
    const a = dst.account;
    // Same event already applied from a bill payment (shared reference) is skipped inside leg(); a card credit
    // with the same amount near a bill payment but no shared reference is applied and flagged, never merged.
    const near = a.kind === "credit" && billLegs.some((b) => b.card === a && b.amountP === e.amountP && !b.refs.some((r) => (e.refs ?? []).includes(r)) && Math.abs(Date.parse(b.date) - Date.parse(e.date!)) <= 3 * 86400000);
    const applied = leg(a, e, "in", a.kind === "credit" ? -e.amountP : e.amountP, "in", label);
    arrived.push({ account: a, amountP: e.amountP, date: e.date });
    if (applied && near && relevant(e.date)) unplaced.push({ row: e.row, stream: "in", date: e.date, amountP: e.amountP, label, why: "possible_duplicate" });
    // A refund whose original purchase isn't linked stays visibly unlinked (cashback isn't a purchase refund).
    if (/refund|reversal/i.test(e.type ?? "") && !e.linked && e.amountP > 0 && relevant(e.date)) unplaced.push({ row: e.row, stream: "in", date: e.date, amountP: e.amountP, label, why: "refund_unlinked" });
  }
  // A move between my own pots (bank → other bank, ATM → cash, top-up → wallet) whose receiving side has no money-in
  // row within 3 days: the paying side moved, the receiving balance didn't. Listed, never guessed (eval finding, 25 Nov).
  for (const x of settlements) {
    const e = x.e;
    if (x.isBill || !e.transfer || !x.src || !e.date || !relevant(e.date)) continue;
    const text = `${e.merchant ?? ""} ${e.text ?? ""}`;
    const srcBank = bankIn(x.src.name);
    const target = /\batm\b|cash withdrawal/i.test(text)
      ? accounts.find((a) => a.kind === "cash")
      : /top[\s-]?up|load(?:ed)? wallet|add(?:ed)? money/i.test(text)
        ? accounts.find((a) => a.kind === "wallet")
        : accounts.find((a) => a !== x.src && a.kind === "bank" && !!bankIn(a.name) && bankIn(a.name) !== srcBank && new RegExp(`\\b(?:to|into)\\s+(?:my\\s+)?${bankIn(a.name)!.replace(/\s+/g, "\\s+")}`, "i").test(text));
    if (!target) continue;
    const got = arrived.some((g) => g.account === target && g.amountP === e.amountP && Math.abs(Date.parse(g.date) - Date.parse(e.date!)) <= 3 * 86400000);
    if (!got) unplaced.push({ row: e.row, stream: "out", date: e.date, amountP: e.amountP, label: labelOf(e.text, e.payment), why: "receiving_missing", note: `No money-in row for ${target.name}, so its balance hasn't moved` });
  }
  // Settlement pairs are never matched automatically: a bank-paid settlement with no named card next to a
  // card-side-only settlement (paying bank unknown) within 3 days is flagged as a candidate, whatever the amounts.
  const paidNoCard = settlements.filter((x) => x.isBill && x.src && !x.card);
  const cardNoSource = settlements.filter((x) => x.isBill && !x.src && x.card);
  for (const a of paidNoCard)
    for (const b of cardNoSource) {
      if (!a.e.date || !b.e.date || Math.abs(Date.parse(a.e.date) - Date.parse(b.e.date)) > 3 * 86400000) continue;
      if (!relevant(a.e.date) && !relevant(b.e.date)) continue;
      const diff = b.e.amountP - a.e.amountP;
      unplaced.push({ row: a.e.row, stream: "out", date: a.e.date, amountP: a.e.amountP, label: labelOf(a.e.text, a.e.payment), why: "pair_candidate", note: `Transactions row ${b.e.row} (${b.card!.name}) ${diff === 0 ? "same amount" : `differs by ${diff > 0 ? "+" : "−"}₹${Math.abs(diff) / 100}`}; not matched` });
    }
  const noAcct = unplaced.filter((u) => u.stream === "out" && (u.why === "no_account" || u.why === "ambiguous" || u.why === "no_cash_baseline"));
  return { moves, unplaced, uncounted: { count: noAcct.length, p: noAcct.reduce((s, u) => s + u.amountP, 0) } };
}

/** The accounts with their balances moved to now (for totals). */
export function withRunning(state: AccountsState | null, moves: Map<string, Movement>): AccountsState | null {
  if (!state) return null;
  return { ...state, accounts: state.accounts.map((a) => ({ ...a, balanceP: moves.get(a.id)?.nowP ?? a.balanceP })) };
}

/**
 * A balance you typed that looks like the same account as a NEWER sheet balance under another name (owner,
 * 23 Nov: typed "HSBC bank account" from 17 Nov vs the sheet's "HSBC Savings" from 23 Nov were counted twice,
 * and every "HSBC UPI" payment matched two accounts). Same type and bank, card/account endings not in
 * conflict. Only suggested, never merged on its own: two accounts at one bank are possible.
 */
export function typedLookalikes(stored: AccountsState | null, sheet: Account[]): Array<{ typed: Account; sheet: Account }> {
  const out: Array<{ typed: Account; sheet: Account }> = [];
  for (const t of storedOnly(stored)?.accounts ?? []) {
    const bank = bankIn(t.name);
    if (!bank && t.kind !== "cash") continue;
    for (const s of sheet) {
      if (s.kind !== t.kind || accountKey(s.name) === accountKey(t.name) || s.asOf < t.asOf) continue;
      if (t.kind !== "cash" && bankIn(s.name) !== bank) continue;
      const e1 = endingOfAcct(t), e2 = endingOfAcct(s);
      if (e1 && e2 && e1 !== e2) continue;
      out.push({ typed: t, sheet: s });
    }
  }
  return out;
}

/** Remove a typed balance and the same-day answers that belonged to it. */
export function removeTyped(state: AccountsState, id: string, now = new Date(), sheet: Account[] = []): AccountsState {
  const gone = state.accounts.find((a) => a.id === id);
  const next = removeAccount(state, id, now);
  if (!gone || !next.orderings) return next;
  const key = accountKey(gone.name);
  // A sheet balance with the same name and date shares these answers: keep them (eval finding, 25 Nov).
  if (sheet.some((s) => accountKey(s.name) === key && s.asOf === gone.asOf)) return next;
  return { ...next, orderings: next.orderings.filter((o) => !(o.key === key && o.asOf === gone.asOf)) };
}
