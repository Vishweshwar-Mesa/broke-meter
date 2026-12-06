"use client";
/** Person page (Splitwise "friend"): their balance both ways, every bill with them, and Record payment. */
import { UpiPanel } from "./UpiPanel";
import { useMemo, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { DirectionAmount, MoneyText, cx, statusClasses } from "@/components/ui/primitives";
import { CURRENCIES, convert, formatCur, rateLabel, type Cur, type FxTable } from "@/lib/currency";
import type { SplitEvent } from "@/lib/aggregations";
import { shortDate } from "@/lib/dates";
import type { SplitRow } from "@/lib/model";
import type { PersonBalance } from "@/lib/rules";

type Row = SplitEvent["rows"][number];

export function PersonSheet({
  person,
  rows,
  events,
  writesOn,
  onClose,
  onRecord,
  renderRow,
  me = null,
  onSaved,
  cur = "INR",
  fx = null,
  onCurrency,
}: {
  /** This person's currency (default INR); shown next to the rupee figures, converted at the latest ECB rate. */
  cur?: Cur;
  fx?: FxTable | null;
  onCurrency?: (c: Cur) => void;
  /** The signed-in account (for UPI settle-up). */
  me?: { name: string; upi: string | null } | null;
  onSaved?: () => Promise<unknown>;
  person: PersonBalance;
  rows: Row[];
  events: SplitEvent[];
  writesOn: boolean;
  onClose: () => void;
  onRecord: (title: string, rows: SplitRow[]) => void;
  renderRow: (r: Row) => React.ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const bills = useMemo(() => {
    const mine = new Set(rows.map((r) => r.row));
    return events
      .map((e) => ({ e, rows: rows.filter((r) => e.rows.some((x) => x.row === r.row)) }))
      .filter((b) => b.rows.length > 0 && b.rows.some((r) => mine.has(r.row)))
      .sort((a, b) => (b.e.date ?? "").localeCompare(a.e.date ?? ""));
  }, [rows, events]);
  const owedRows = rows.filter((r) => r.direction === "owed_to_me" && !r.writtenOff);
  const oweRows = rows.filter((r) => r.direction === "i_owe" && !r.writtenOff);
  const label = person.netP > 0 ? "owes you overall" : person.netP < 0 ? "you owe overall" : "all square";

  return (
    <BottomSheet open onClose={onClose} title={person.name}>
      <div className="rounded-[12px] border border-border bg-card p-3">
        <MoneyText p={Math.abs(person.netP)} className={cx("block text-t28 font-semibold", person.netP > 0 ? "text-accent" : person.netP < 0 ? "text-bad" : "text-muted")} />
        {cur !== "INR" && convert(Math.abs(person.netP), "INR", cur, fx, fx?.latest ?? null) !== null && (
          <p className="money text-t15 text-text">≈ {formatCur(convert(Math.abs(person.netP), "INR", cur, fx, fx?.latest ?? null)! / 100, cur)}</p>
        )}
        <p className="text-t13 text-muted">{label}</p>
        <p className="mt-1 text-t13 text-muted">
          they owe you <MoneyText p={person.theyOweMeP} /> · you owe them <MoneyText p={person.iOweThemP} />
        </p>
        {onCurrency && (
          <label className="mt-2 flex items-center justify-between gap-3 text-t13 text-muted">
            {person.name.split(" ")[0]}&apos;s currency
            <select value={cur} onChange={(e) => onCurrency(e.target.value as Cur)} className="h-9 rounded-[10px] border border-border bg-raised px-2 text-t13 text-text">
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>
          </label>
        )}
        {cur !== "INR" && <p className="mt-1 text-t12 text-muted">Payments you record for {person.name.split(" ")[0]} can be typed in {cur}; your sheet keeps rupees ({rateLabel(cur, "INR", fx, fx?.latest ?? null) ?? "rate unavailable"}).</p>}
      </div>

      {writesOn && (owedRows.length > 0 || oweRows.length > 0) && (
        <div className="mt-3 grid gap-2">
          {owedRows.length > 0 && (
            <button type="button" onClick={() => onRecord(person.name, owedRows)} className="min-h-[48px] rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
              Record payment from {person.name}
            </button>
          )}
          {oweRows.length > 0 && (
            <button type="button" onClick={() => onRecord(person.name, oweRows)} className="min-h-[48px] rounded-[12px] border border-bad/60 px-4 text-t15 font-semibold text-bad active:scale-[0.97]">
              Record payment to {person.name}
            </button>
          )}
          <p className="text-t12 text-muted">A part payment is applied to the oldest bills first.</p>
        </div>
      )}

      <UpiPanel personKey={person.key} name={person.name} theyOweMeP={Math.max(0, person.netP)} iOweThemP={Math.max(0, -person.netP)} me={me} onSaved={onSaved ?? (async () => {})} />

      <h3 className="mb-2 mt-4 label">Bills with {person.name}</h3>
      <ul className="flex flex-col gap-2">
        {bills.map(({ e, rows: br }) => {
          const owedP = br.reduce((a, r) => a + r.outstandingP, 0);
          const done = br.every((r) => r.statusKey === "paid" || r.writtenOff || r.outstandingP === 0);
          const isOpen = open === e.key;
          return (
            <li key={e.key} className="rounded-[12px] border border-border bg-card">
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : e.key)} className="flex min-h-[56px] w-full items-center gap-3 px-3 py-2 text-left">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-t15">{e.title}</span>
                  <span className="block text-t12 text-muted">
                    {e.date ? shortDate(e.date) : "No date"} · {br.length > 1 ? `×${br.length} shares` : "1 share"} · {e.direction === "owed_to_me" ? "owes you" : "you owe"}
                  </span>
                </span>
                {done ? (
                  <span className={statusClasses("paid")}>{br.every((r) => r.writtenOff) ? "Written off" : "Paid"}</span>
                ) : (
                  <DirectionAmount p={owedP} direction={e.direction} className="text-t15 font-semibold" />
                )}
              </button>
              {isOpen && (
                <div className="px-3 pb-2">
                  <ul>{br.map((r) => renderRow(r))}</ul>
                  {writesOn && !done && (
                    <button type="button" onClick={() => onRecord(`${person.name} · ${e.title}`, br)} className="mt-2 min-h-[44px] w-full rounded-[12px] border border-accent/60 text-t14 font-medium text-accent active:scale-[0.97]">
                      Record payment for this bill
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </BottomSheet>
  );
}
