/**
 * Subscriptions (spec §6 rule 8, §7.4). Known list matched on merchant C or raw merchant N
 * (case-insensitive, never on amount), plus detection of unknown recurring charges.
 */
import { addMonths, addYears, diffDays, type ISODate } from "./dates";
import type { Txn } from "./model";
import { normLower } from "./text";

export type Cadence = "monthly" | "yearly";

export const KNOWN_SUBS: Array<{ id: string; name: string; cadence: Cadence; match: RegExp; expectedP?: number; notes?: boolean }> = [
  // AppleCare+ plans (owner, 7 Dec): one per device, told apart by the device named in the merchant or notes
  // ("Apple – AppleCare+ Watch", "… (Mom's iPhone)"). Notes are searched for these only.
  { id: "applecare-mom", name: "AppleCare+ (Mom's iPhone)", cadence: "monthly", match: /apple\s*care.*\b(mom|mum|mother|amma)\b|\b(mom|mum|mother|amma)\b.*apple\s*care/, expectedP: 139900, notes: true },
  { id: "applecare-watch", name: "AppleCare+ (Watch)", cadence: "monthly", match: /apple\s*care.*\bwatch\b|\bwatch\b.*apple\s*care/, expectedP: 44900, notes: true },
  { id: "applecare", name: "AppleCare+", cadence: "monthly", match: /apple\s*care/, notes: true },
  { id: "icloud", name: "iCloud+", cadence: "monthly", match: /icloud/, expectedP: 7500 },
  { id: "uber-one", name: "Uber One", cadence: "monthly", match: /uber\s*one/, expectedP: 14900 },
  { id: "claude", name: "Claude", cadence: "monthly", match: /claude|anthropic/ }, // ≈ USD 23.60, INR varies
  { id: "prime", name: "Amazon Prime", cadence: "yearly", match: /amazon\s*prime|prime\s*(membership|annual)/, expectedP: 149900 },
  { id: "netflix", name: "Netflix", cadence: "monthly", match: /netflix/, expectedP: 64900 },
];

export type SubStatus = "active" | "due_soon" | "overdue";

export type Subscription = {
  id: string;
  name: string;
  cadence: Cadence;
  confirmed: boolean;
  lastDate: ISODate;
  lastP: number;
  monthlyP: number;
  nextDate: ISODate;
  daysUntil: number;
  status: SubStatus;
  charges: number;
  /** Bank fees on the last charge (forex markup + GST on a foreign subscription), included in lastP. */
  feeP?: number;
  /** Paid for family (merchant tagged "family"): listed, but not in my subscription totals. */
  family?: boolean;
};

const OVERDUE_GRACE_DAYS = 3;

function nextOf(d: ISODate, c: Cadence): ISODate {
  return c === "monthly" ? addMonths(d, 1) : addYears(d, 1);
}

function statusOf(daysUntil: number): SubStatus {
  if (daysUntil < -OVERDUE_GRACE_DAYS) return "overdue";
  if (daysUntil <= 7) return "due_soon";
  return "active";
}

/**
 * A bank's fee row about a charge ("HSBC forex markup + IGST (Claude charge)"): never the subscription's price
 * itself (owner, 7 Dec: Claude showed ₹52.20 a month because the fee row was the newest "Claude" row).
 */
export const FEE_ROW = /\b(mark-?up|forex|fx fee|foreign currency|igst|cgst|sgst|gst|surcharge|conversion fee|cross[- ]?currency)\b/;
export const isFeeRow = (t: Pick<Txn, "merchant" | "rawMerchant">) => FEE_ROW.test(`${normLower(t.merchant)} ${normLower(t.rawMerchant)}`);

function build(id: string, name: string, cadence: Cadence, confirmed: boolean, all: Txn[], today: ISODate): Subscription {
  const fees = all.filter(isFeeRow);
  const charges = all.filter((t) => !isFeeRow(t));
  const sorted = [...(charges.length ? charges : all)].sort((a, b) => a.date!.localeCompare(b.date!));
  const base = sorted[sorted.length - 1]!;
  // Fees on the last charge: dated that day up to 3 days later.
  const feeP = charges.length ? fees.filter((f) => f.date! >= base.date! && diffDays(base.date!, f.date!) <= 3).reduce((a, f) => a + f.amountP, 0) : 0;
  const last = { ...base, amountP: base.amountP + feeP };
  const nextDate = nextOf(last.date!, cadence);
  const daysUntil = diffDays(today, nextDate);
  return {
    id,
    name,
    cadence,
    confirmed,
    lastDate: last.date!,
    lastP: last.amountP,
    monthlyP: cadence === "monthly" ? last.amountP : Math.round(last.amountP / 12),
    nextDate,
    daysUntil,
    status: statusOf(daysUntil),
    charges: sorted.length,
    ...(feeP > 0 ? { feeP } : {}),
    ...(last.family ? { family: true } : {}),
  };
}

const usable = (t: Txn) => !!t.date && t.amountP > 0 && t.excluded !== "transfer";

export function matchKnown(t: Txn): (typeof KNOWN_SUBS)[number] | undefined {
  const hay = `${normLower(t.merchant)} | ${normLower(t.rawMerchant)}`;
  const withNotes = `${hay} | ${normLower(t.notes)}`;
  return KNOWN_SUBS.find((s) => s.match.test(s.notes ? withNotes : hay));
}

export function knownSubscriptions(txns: Txn[], today: ISODate): Subscription[] {
  const out: Subscription[] = [];
  for (const k of KNOWN_SUBS) {
    const charges = txns.filter((t) => usable(t) && matchKnown(t)?.id === k.id);
    if (charges.length) out.push(build(k.id, k.name, k.cadence, true, charges, today));
  }
  return out;
}

/**
 * Unknown recurring charges: same merchant (not a known sub), ≥2 charges whose consecutive gaps are
 * ~monthly (28–31 days) or ~yearly (358–372 days), amounts within 15% of each other.
 */
export function detectRecurring(txns: Txn[], today: ISODate): Subscription[] {
  const groups = new Map<string, Txn[]>();
  for (const t of txns) {
    if (!usable(t) || matchKnown(t) || t.excluded || isFeeRow(t)) continue;
    const k = normLower(t.merchant);
    if (!k) continue;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const out: Subscription[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const s = [...list].sort((a, b) => a.date!.localeCompare(b.date!));
    let cadence: Cadence | null = null;
    let ok = true;
    for (let i = 1; i < s.length; i++) {
      const gap = diffDays(s[i - 1].date!, s[i].date!);
      const c: Cadence | null = gap >= 28 && gap <= 31 ? "monthly" : gap >= 358 && gap <= 372 ? "yearly" : null;
      const lo = Math.min(s[i - 1].amountP, s[i].amountP), hi = Math.max(s[i - 1].amountP, s[i].amountP);
      if (!c || (cadence && c !== cadence) || hi > lo * 1.15) {
        ok = false;
        break;
      }
      cadence = c;
    }
    if (ok && cadence) out.push(build(`detected:${key}`, s[s.length - 1].merchant, cadence, false, s, today));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function subscriptionTotals(subs: Subscription[]): { monthlyP: number; annualP: number } {
  const confirmed = subs.filter((s) => s.confirmed && !s.family);
  const monthlyP = confirmed.reduce((a, s) => a + s.monthlyP, 0);
  const annualP = confirmed.reduce((a, s) => a + (s.cadence === "monthly" ? s.lastP * 12 : s.lastP), 0);
  return { monthlyP, annualP };
}
