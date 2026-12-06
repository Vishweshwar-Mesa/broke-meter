/**
 * Payments across several shares (a bill, one person in a bill, or a person across bills).
 * Pure: turns "Pending / Part payment of ₹X / Paid" into an absolute settled amount (F') per Splits row.
 * Part payments fill the oldest shares first (by expense date, then sheet row). Written-off rows are skipped.
 * Each resulting change is applied as a normal single-row set_paid (W2), so all write rules still hold.
 */
import type { SplitRow } from "./model";

export type PaymentMode = { kind: "pending" } | { kind: "paid" } | { kind: "add"; amountP: number };
export type RowChange = { row: number; fromP: number; toP: number; shareP: number };

export function orderOldestFirst<T extends Pick<SplitRow, "date" | "row">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.row - b.row);
}

/**
 * Returns the per-row changes (only rows whose F changes) plus totals. `overflowP` is any part of an
 * "add" amount that exceeds what's still owed (not applied anywhere).
 */
export function planPayment(rows: Array<Pick<SplitRow, "row" | "date" | "shareP" | "settledP" | "writtenOff">>, mode: PaymentMode) {
  const live = orderOldestFirst(rows.filter((r) => !r.writtenOff && r.shareP > 0));
  const owedP = live.reduce((a, r) => a + Math.max(0, r.shareP - r.settledP), 0);
  const targets = new Map<number, number>();
  let overflowP = 0;
  if (mode.kind === "pending") for (const r of live) targets.set(r.row, 0);
  else if (mode.kind === "paid") for (const r of live) targets.set(r.row, r.shareP);
  else {
    let left = Math.max(0, Math.round(mode.amountP));
    for (const r of live) {
      const room = Math.max(0, r.shareP - r.settledP);
      const take = Math.min(room, left);
      targets.set(r.row, r.settledP + take);
      left -= take;
    }
    overflowP = left;
  }
  const changes: RowChange[] = live
    .map((r) => ({ row: r.row, fromP: r.settledP, toP: Math.min(r.shareP, Math.max(0, targets.get(r.row) ?? r.settledP)), shareP: r.shareP }))
    .filter((c) => c.toP !== c.fromP);
  const receivedP = changes.reduce((a, c) => a + (c.toP - c.fromP), 0);
  return { changes, owedP, receivedP, overflowP, remainingP: owedP - Math.max(0, receivedP) };
}
