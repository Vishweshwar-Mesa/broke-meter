/**
 * One-time spends (owner, 1 Dec): a transaction flagged "one-time" (a laptop, a flight home) keeps its category and
 * still counts in total spend and balances, but is left out of trend charts, averages and budget suggestions, and
 * is listed in its own card. Flags live in the app only (never the sheet), keyed by row identity so a reused row
 * number never inherits a flag.
 */
import type { Model, Txn } from "./model";

/** Row + date + merchant + amount: changes if the sheet row is replaced by a different expense. */
export function txnIdentity(t: Pick<Txn, "row" | "date" | "merchant" | "amountP" | "amountRaw">): string {
  return [t.row, t.date ?? "", t.merchant.trim().toLowerCase().slice(0, 60), t.amountRaw || t.amountP].join("|");
}

export const ONE_TIME_ID = /^\d{1,7}\|(?:\d{4}-\d{2}-\d{2})?\|[^\n]{0,60}\|[^\n]{1,40}$/;

/** Marks flagged rows `oneTime: true`. Pure. */
export function applyOneTime(model: Model, ids: ReadonlySet<string>): Model {
  if (!ids.size) return model;
  return { ...model, txns: model.txns.map((t) => (ids.has(txnIdentity(t)) ? { ...t, oneTime: true } : t)) };
}

export function updateOneTime(current: string[], ids: string[], undo: boolean): string[] {
  const set = new Set(current);
  for (const id of ids) {
    if (undo) set.delete(id);
    else set.add(id);
  }
  return [...set].sort().slice(-2000);
}

/** Rows that shape trends and averages: counted spending that isn't one-time. */
export const forTrends = (t: Txn) => !t.oneTime;
