"use client";
/** Status pill = payment button when writes are on; a plain label otherwise. */
import type { SplitRow } from "@/lib/model";
import { Check, StatusBadge, statusClasses, statusText } from "@/components/ui/primitives";

export function StatusPill({ row, writesOn, onPay }: { row: SplitRow; writesOn: boolean; onPay: (r: SplitRow) => void }) {
  if (!writesOn) return <StatusBadge status={row.statusKey} label={row.statusLabel} />;
  const text = statusText(row.statusKey, row.statusLabel);
  return (
    <button type="button" data-status-pill onClick={() => onPay(row)} aria-label={`Status: ${text.toLowerCase()}. Change payment`} className={`${statusClasses(row.statusKey)} active:scale-[0.97]`}>
      {row.statusKey === "paid" && <Check />}
      {text}
    </button>
  );
}
