/**
 * Merchant tags (owner, 7 Dec): set once per merchant, applied to every payment from it, app only (never the sheet).
 *  - "regular": big but recurring spends that aren't a daily habit (a massage every few weeks). They count in totals
 *    and in their category's budget line, but stay out of the daily pace, averages and trend lines.
 *  - "family": paid by me for family (mom's AppleCare+). Not my spending: out of totals, budgets, averages and
 *    trends, listed in a Family card. Balances still move, because the money really left the account (the ledger
 *    is built from every sheet row before tags are applied).
 * One-time spends (lib/oneTime.ts) are per row; these are per merchant.
 */
import type { Model, Txn } from "./model";

export type MerchantKind = "regular" | "family";
export type MerchantTags = Record<string, MerchantKind>;
export const MERCHANT_KINDS = ["regular", "family"] as const;

/**
 * Same merchant = same letters and digits, ignoring case, spaces and punctuation ("YesMadam", "Yes Madam" and
 * "yes-madam" are one merchant; owner, 7 Dec). Capped so keys stay small.
 */
export function merchantKey(m: string): string {
  return m.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 80);
}

/** Tags rows by merchant. Transfers and rows already not mine are left alone. Pure. */
export function applyMerchantTags(model: Model, tags: Readonly<MerchantTags>): Model {
  if (!Object.keys(tags).length) return model;
  // Re-key stored tags so ones saved under an older key format still match.
  const byKey = new Map(Object.entries(tags).map(([k, v]) => [merchantKey(k), v] as const));
  return {
    ...model,
    txns: model.txns.map((t) => {
      const kind = t.excluded ? undefined : byKey.get(merchantKey(t.merchant));
      if (kind === "regular") return { ...t, regular: true };
      if (kind === "family") return { ...t, family: true, excluded: "family" as const, mineP: 0, oneTime: false, regular: false };
      return t;
    }),
  };
}

/** Set (kind) or clear (null) one merchant's tag. At most 200 merchants. */
export function updateMerchantTags(current: Readonly<MerchantTags>, merchant: string, kind: MerchantKind | null): MerchantTags {
  const next: MerchantTags = { ...current };
  const k = merchantKey(merchant);
  if (!k) return next;
  if (kind) next[k] = kind;
  else delete next[k];
  const keys = Object.keys(next).sort();
  return Object.fromEntries(keys.slice(-200).map((x) => [x, next[x]!]));
}

/** Everyday spending: what the daily pace, averages and trend lines are made of (not one-time, not regular). */
export const everyday = (t: Pick<Txn, "oneTime" | "regular">) => !t.oneTime && !t.regular;

/** Family payments in a period (for the Family card), newest first. */
export function familyRows(model: Model, start: string, end: string): Txn[] {
  return model.txns.filter((t) => t.excluded === "family" && t.date && t.date >= start && t.date <= end).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}
