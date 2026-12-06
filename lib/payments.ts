/**
 * Payment method (Transactions E, written by Instinct from bank alert emails) → the owner's account.
 * Owner: 2 banks (HSBC, Axis), each with UPI, a debit card and a credit card. Cards are keyed by their
 * last 4 digits; UPI by bank (so "UPI autopay (…@okaxis)" joins Axis UPI). Anything whose alert doesn't
 * name the account (BBPS bill pay, MB/IB net banking, Apple card on file, plain UPI autopay, no alert)
 * goes to one "Account not shown" bucket that keeps the reason.
 */
export type PaymentAccount = {
  key: string;
  label: string;
  bank: string | null;
  kind: "credit" | "debit" | "upi" | "netbanking" | "bill" | "cash" | "card" | "unknown";
  /** Why the account isn't known (only for the "not shown" bucket). */
  reason?: string;
};

const BANKS: Array<[RegExp, string]> = [
  [/\bhsbc\b/i, "HSBC"],
  [/\baxis\b|@ok?axis|@axl\b/i, "Axis"],
  [/\bhdfc\b/i, "HDFC"],
  [/\bicici\b/i, "ICICI"],
  [/\bsbi\b/i, "SBI"],
  [/\bkotak\b/i, "Kotak"],
  // Other users' banks (eval finding, 25 Nov: the assistant brief tells them to write "<bank> <method> ·last4").
  [/\bidfc\b/i, "IDFC First"],
  [/\byes\s*bank\b/i, "Yes Bank"],
  [/\bindusind\b/i, "IndusInd"],
  [/\bbank of baroda\b|\bbob\b/i, "Bank of Baroda"],
  [/\bpnb\b|punjab national/i, "PNB"],
  [/\bcanara\b/i, "Canara"],
  [/\bunion bank\b/i, "Union Bank"],
  [/\bau\s*(?:small finance|bank)\b/i, "AU"],
  [/\brbl\b/i, "RBL"],
  [/\bfederal\b/i, "Federal"],
  [/\bstandard chartered\b|\bscb\b/i, "Standard Chartered"],
  [/\bciti\b/i, "Citi"],
  [/\bamex\b|american express/i, "Amex"],
  [/\bpaytm\b/i, "Paytm"],
  [/\bairtel\b/i, "Airtel"],
];

const NOT_SHOWN = "Account not shown";

/** The bank named in a text ("Axis Savings" → "Axis"), or null. */
export function bankIn(text: string): string | null {
  return BANKS.find(([re]) => re.test(text))?.[1] ?? null;
}

export function paymentAccount(raw: string): PaymentAccount {
  const p = raw.trim();
  const notShown = (reason: string, kind: PaymentAccount["kind"] = "unknown"): PaymentAccount => ({ key: "not-shown", label: NOT_SHOWN, bank: null, kind, reason });
  if (!p || /^unknown/i.test(p)) return notShown("no bank alert email");
  // "non-cash offset" is not cash (owner, 3 Dec: a settled-by-change payback was added to Cash).
  if (/\bnon[-\s]?cash\b/i.test(p)) return notShown("non-cash");
  if (/\bcash\b/i.test(p)) return { key: "cash", label: "Cash", bank: null, kind: "cash" };
  // Banks the app doesn't list, named the way the brief asks ("Equitas UPI", "Jana Savings ·1234"): the leading
  // name before the method is the bank. Payment apps are not banks (eval finding, 25 Nov).
  const named = /^([A-Z][A-Za-z&.]+(?:\s+[A-Z][A-Za-z&.]+)?)\s+(?:upi|debit card|credit card|savings|current|account|a\/c)\b/i.exec(p)?.[1] ?? null;
  const generic = named && /^(?:unknown|plain|paid|via|by|gpay|google pay|phonepe|bhim|cred|amazon pay|mobikwik|freecharge|whatsapp|upi|card|debit|credit|bank|my)\b/i.test(named);
  const bank = BANKS.find(([re]) => re.test(p))?.[1] ?? (named && !generic ? named : null);
  const last4 = /(?:x{2}|\*{2}|card|a\/c|·)\s*(\d{4})\b/i.exec(p)?.[1] ?? null;
  // "HSBC Credit ·4417" (the app's own label, also written by Instinct) is the credit card too.
  if ((/credit\s*card/i.test(p) || (/\bcredit\b/i.test(p) && last4)) && bank) return { key: `${bank}:credit:${last4 ?? ""}`, label: `${bank} Credit${last4 ? ` ·${last4}` : ""}`, bank, kind: "credit" };
  if (/debit\s*card/i.test(p) && bank) return { key: `${bank}:debit:${last4 ?? ""}`, label: `${bank} Debit${last4 ? ` ·${last4}` : ""}`, bank, kind: "debit" };
  if (/\bupi\b/i.test(p) && bank) return { key: `${bank}:upi`, label: `${bank} UPI`, bank, kind: "upi" };
  if (/\bbbps\b/i.test(p)) return notShown("bill payment (BBPS)", "bill");
  // A bank account named without a method ("HDFC Savings ·1234", "IDFC First account", IMPS/NEFT): that bank.
  if (bank && /\b(savings|current|a\/c|account|imps|neft|rtgs)\b/i.test(p)) return { key: `${bank}:netbanking`, label: `${bank} account${last4 ? ` ·${last4}` : ""}`, bank, kind: "netbanking" };
  if (/\bmb\s*\/\s*ib\b|net\s*banking/i.test(p)) return bank ? { key: `${bank}:netbanking`, label: `${bank} Net banking`, bank, kind: "netbanking" } : notShown("net banking", "netbanking");
  if (/card on file/i.test(p)) return { key: "card-unknown", label: "Card (type not shown)", bank: null, kind: "card", reason: p.replace(/^card on file with/i, "card saved with").trim() };
  if (/credit\s*card/i.test(p)) return { key: `credit:${last4 ?? ""}`, label: `Credit card${last4 ? ` ·${last4}` : ""}`, bank: null, kind: "credit" };
  if (/debit\s*card|\b(pos|ecom)\b/i.test(p)) return { key: `debit:${last4 ?? ""}`, label: `Debit card${last4 ? ` ·${last4}` : ""}`, bank: null, kind: "debit" };
  // Plain UPI with no bank named: say exactly that (it is often a normal payment, not autopay).
  if (/\bupi\b/i.test(p)) return notShown(/autopay|mandate|e-?mandate/i.test(p) ? "UPI autopay" : "UPI, bank not shown", "upi");
  return notShown(p);
}

/** Accounts present in the data, most-used first; "Account not shown" always last. */
export function paymentAccounts(payments: string[]): Array<PaymentAccount & { count: number }> {
  const map = new Map<string, PaymentAccount & { count: number }>();
  for (const raw of payments) {
    const a = paymentAccount(raw);
    const e = map.get(a.key) ?? { ...a, reason: undefined, count: 0 };
    e.count++;
    map.set(a.key, e);
  }
  return [...map.values()].sort((a, b) => Number(a.key === "not-shown") - Number(b.key === "not-shown") || b.count - a.count || a.label.localeCompare(b.label));
}

/* ------------------------------------------------------------------ Payment types (owner: Cash, UPI, Cards) */

export type PaymentType = "cash" | "upi" | "credit" | "debit" | "card" | "bank" | "unknown";
export const PAYMENT_TYPES: Array<{ id: PaymentType; label: string; group: string }> = [
  { id: "upi", label: "UPI", group: "UPI" },
  { id: "credit", label: "Credit card", group: "Cards" },
  { id: "debit", label: "Debit card", group: "Cards" },
  { id: "card", label: "Card (type not shown)", group: "Cards" },
  { id: "cash", label: "Cash", group: "Cash" },
  { id: "bank", label: "Net banking & bills", group: "Other" },
  { id: "unknown", label: "Not shown", group: "Other" },
];

/** Cash, UPI, credit card, debit card, card of unknown type, net banking & bills, or not shown. */
export function paymentType(raw: string): PaymentType {
  const k = paymentAccount(raw).kind;
  if (k === "netbanking" || k === "bill") return "bank";
  return k;
}

export function paymentTypeLabel(t: PaymentType): string {
  return PAYMENT_TYPES.find((x) => x.id === t)!.label;
}

/** Spend (and count) per payment type over the given rows, in the fixed type order, empty types left out. */
export function paymentTypeTotals(rows: Array<{ payment: string; p: number }>): Array<{ id: PaymentType; label: string; p: number; count: number }> {
  const m = new Map<PaymentType, { p: number; count: number }>();
  for (const r of rows) {
    const t = paymentType(r.payment);
    const e = m.get(t) ?? { p: 0, count: 0 };
    e.p += r.p;
    e.count++;
    m.set(t, e);
  }
  return PAYMENT_TYPES.filter((t) => m.has(t.id)).map((t) => ({ id: t.id, label: t.label, ...m.get(t.id)! }));
}
