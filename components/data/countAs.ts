/**
 * "Count this as" (owner, 7 Dec): one choice per payment, saved app-only through POST /api/onetime.
 * One-time is per payment; regular and family are per merchant. Keeps the two consistent (e.g. Regular clears a
 * one-time flag on that payment). Shared by the transaction sheet and voice commands.
 */
import { txnIdentity } from "@/lib/oneTime";
import type { Txn } from "@/lib/model";

export type CountAs = "normal" | "one_time" | "regular" | "family";
export const countAsOf = (t: Pick<Txn, "family" | "oneTime" | "regular">): CountAs => (t.family ? "family" : t.oneTime ? "one_time" : t.regular ? "regular" : "normal");

const post = (body: unknown) =>
  fetch("/api/onetime", { method: "POST", headers: { "Content-Type": "application/json", "x-broke-meter": "1" }, body: JSON.stringify(body) })
    .then((r) => r.ok)
    .catch(() => false);

export async function saveCountAs(t: Txn, next: CountAs): Promise<boolean> {
  const id = txnIdentity(t);
  const steps: unknown[] = [];
  if (next === "one_time") {
    if (t.family) steps.push({ merchant: t.merchant, kind: null });
    steps.push({ ids: [id], undo: false });
  } else if (next === "normal") {
    if (t.oneTime) steps.push({ ids: [id], undo: true });
    if (t.family || t.regular) steps.push({ merchant: t.merchant, kind: null });
  } else {
    if (!t.merchant.trim()) return false;
    if (t.oneTime) steps.push({ ids: [id], undo: true });
    steps.push({ merchant: t.merchant, kind: next });
  }
  for (const b of steps) if (!(await post(b))) return false;
  return true;
}

/** The payment as it stands after `next` was saved (so Undo can save the old choice back). */
export function afterCountAs(t: Txn, next: CountAs): Txn {
  if (next === "one_time") return { ...t, oneTime: true, family: false };
  if (next === "normal") return { ...t, oneTime: false, regular: false, family: false };
  if (next === "regular") return { ...t, oneTime: false, regular: true, family: false };
  return { ...t, oneTime: false, regular: false, family: true };
}

export const COUNT_AS_LABEL: Record<CountAs, string> = { normal: "normal", one_time: "one-time", regular: "regular", family: "family" };
