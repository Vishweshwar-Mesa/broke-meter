"use client";
/**
 * Splitwise-style bills: one line per bill; tap to open it and see everyone in it. People with several
 * rows on the same bill show as "×n shares" (a share = one Splits row; amounts stay exactly as Instinct
 * split them — the app never changes E).
 */
import { useMemo, useState } from "react";
import { UnlockPrompt } from "@/components/ui/Unlock";
import { useToast } from "@/components/ui/Toast";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { DirectionAmount, MoneyText, cx, statusClasses } from "@/components/ui/primitives";
import type { SplitEvent } from "@/lib/aggregations";
import type { ISODate } from "@/lib/dates";
import type { SplitRow, Txn } from "@/lib/model";
import type { Group as SplitGroup } from "@/lib/groups";
import { formatMoney } from "@/lib/money";

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export function billProgress(e: SplitEvent) {
  const paid = e.rows.filter((r) => r.statusKey === "paid" || r.writtenOff || (r.outstandingP === 0 && r.shareP > 0)).length;
  return { paid, total: e.rows.length, settled: paid === e.rows.length };
}

export function BillRow({ bill, onOpen }: { bill: SplitEvent; onOpen: () => void }) {
  const { paid, total, settled } = billProgress(bill);
  const d = bill.date as ISODate | null;
  return (
    <li className="border-t border-border first:border-t-0">
      <button type="button" data-event-card onClick={onOpen} className="flex min-h-[64px] w-full items-center gap-3 py-3 text-left active:scale-[0.99]">
        <span aria-hidden="true" className="flex w-11 shrink-0 flex-col items-center rounded-[10px] bg-raised py-1 leading-tight">
          <span className="text-t10 font-medium text-muted">{d ? MON[Number(d.slice(5, 7)) - 1] : "—"}</span>
          <span className="text-t17 font-semibold">{d ? Number(d.slice(8)) : ""}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-t15 font-medium">{bill.title}</span>
          <span className="block text-t12 text-muted">
            {total} {total === 1 ? "share" : "shares"} · {settled ? "all paid" : `${paid} of ${total} paid`}
            {bill.unnamedCount > 0 ? ` · ${bill.unnamedCount} need${bill.unnamedCount === 1 ? "s" : ""} a name` : ""}
          </span>
        </span>
        <span className="shrink-0 text-right">
          {settled ? (
            <span className="text-t13 text-muted">{bill.rows.some((r) => r.writtenOff) ? "written off" : "settled"}</span>
          ) : (
            <>
              <span className="block text-t11 text-muted">{bill.direction === "owed_to_me" ? "you're owed" : "you owe"}</span>
              <DirectionAmount p={bill.outstandingP} direction={bill.direction} className="text-t15 font-semibold" />
            </>
          )}
        </span>
        <span aria-hidden="true" className="text-muted">
          ›
        </span>
      </button>
    </li>
  );
}

type Group = { key: string; name: string; rows: SplitRow[]; owedP: number; shareP: number; status: "paid" | "partially paid" | "pending" };

function groupPeople(rows: SplitRow[]): Group[] {
  const map = new Map<string, Group>();
  for (const r of rows) {
    const key = r.unnamed ? "__unnamed" : r.personKey || `row${r.row}`;
    const g = map.get(key) ?? { key, name: r.unnamed ? "Not named yet" : r.personName || r.name, rows: [], owedP: 0, shareP: 0, status: "pending" as const };
    g.rows.push(r);
    g.owedP += r.outstandingP;
    g.shareP += r.shareP;
    map.set(key, g);
  }
  for (const g of map.values()) {
    const paid = g.rows.filter((r) => r.statusKey === "paid" || r.writtenOff).length;
    const any = g.rows.some((r) => r.settledP > 0);
    g.status = paid === g.rows.length ? "paid" : any ? "partially paid" : "pending";
  }
  return [...map.values()].sort((a, b) => Number(a.key === "__unnamed") - Number(b.key === "__unnamed") || b.owedP - a.owedP || a.name.localeCompare(b.name));
}

export function BillSheet({
  bill,
  txn,
  onClose,
  writesOn,
  renderRow,
  refresh,
  onSettle,
  onEdit,
  splitGroups = [],
  onGroup,
}: {
  bill: SplitEvent | null;
  txn: Txn | null;
  onClose: () => void;
  writesOn: boolean;
  renderRow: (r: SplitEvent["rows"][number]) => React.ReactNode;
  refresh: () => Promise<unknown>;
  onSettle: (title: string, rows: SplitRow[]) => void;
  onEdit?: () => void;
  splitGroups?: SplitGroup[];
  onGroup?: (groupId: string | null) => Promise<"ok" | "unlock" | string>;
}) {
  const groups = useMemo(() => (bill ? groupPeople(bill.rows) : []), [bill]);
  const [open, setOpen] = useState<string | null>(null);
  const [confirmWo, setConfirmWo] = useState(false);
  const [needUnlock, setNeedUnlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [groupUnlock, setGroupUnlock] = useState<string | null | undefined>(undefined);
  const toast = useToast();
  if (!bill) return null;
  const writtenOff = bill.rows.some((r) => r.writtenOff);
  const openRows = bill.rows.filter((r) => r.statusKey !== "paid" && !r.writtenOff);

  async function writeOff(undo: boolean) {
    if (!bill) return;
    setBusy(true);
    try {
      const rows = undo ? bill.rows.filter((r) => r.writtenOff).map((r) => r.row) : openRows.map((r) => r.row);
      const r = await fetch("/api/splits/writeoff", { method: "POST", headers: { "Content-Type": "application/json", "x-broke-meter": "1" }, body: JSON.stringify({ rows, undo }) });
      if (r.status === 401) {
        setNeedUnlock(true);
        return;
      }
      const b = (await r.json().catch(() => ({}))) as { message?: string };
      if (!r.ok) {
        toast(b.message ?? "Couldn't save that.", "error");
        return;
      }
      toast(undo ? "Write-off undone." : "Written off in the app. Your sheet is unchanged.");
      setConfirmWo(false);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  const owed = bill.direction === "owed_to_me";
  const billTotalP = txn?.amountP ?? 0;
  const shares = bill.rows.map((r) => r.shareP);
  const equal = shares.every((s) => s === shares[0]);
  const { paid, total } = billProgress(bill);
  return (
    <BottomSheet open onClose={onClose} title={bill.title}>
      <div className="rounded-[12px] border border-border bg-card p-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-t13 text-muted">{owed ? "You paid the bill" : "Someone else paid"}</span>
          {billTotalP > 0 && <MoneyText p={billTotalP} className="text-t15 font-semibold" />}
        </div>
        {txn?.isSplit && txn.hisShareP > 0 && (
          <p className="mt-1 text-t13 text-muted">
            Your share <MoneyText p={txn.hisShareP} />
          </p>
        )}
        <p className="mt-1 text-t13 text-muted">
          {total} {total === 1 ? "share" : "shares"}
          {equal && shares[0] ? ` of ${formatMoney(shares[0])}` : ""} · {paid} of {total} paid
        </p>
        <p className="mt-2 text-t15">
          {owed ? "Still owed to you " : "You still owe "}
          <DirectionAmount p={bill.outstandingP} direction={bill.direction} className="font-semibold" />
        </p>
      </div>

      {(onGroup || splitGroups.length > 0) && (
        <label className="mt-3 flex items-center justify-between gap-3 rounded-[12px] border border-border bg-card px-3 py-2 text-t13 text-muted">
          Group
          <select
            value={splitGroups.find((g) => g.bills.includes(bill.key))?.id ?? ""}
            disabled={!writesOn || !onGroup}
            onChange={async (e) => {
              const id = e.target.value || null;
              const r = await onGroup!(id);
              if (r === "unlock") setGroupUnlock(id);
              else if (r !== "ok") toast(r, "error");
            }}
            className="min-h-[36px] rounded-[10px] border border-border bg-raised px-2 text-t14 text-text"
          >
            <option value="">No group</option>
            {splitGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {groupUnlock !== undefined && (
        <div className="mt-2">
          <UnlockPrompt
            reason="Enter the passcode to change groups."
            onUnlocked={async () => {
              const id = groupUnlock;
              setGroupUnlock(undefined);
              await onGroup?.(id);
            }}
          />
        </div>
      )}
      {writesOn && onEdit && (
        <button type="button" onClick={onEdit} className="mt-3 min-h-[44px] w-full rounded-[12px] border border-border text-t14 font-medium active:scale-[0.97]">
          Edit split (people, amounts, method)
        </button>
      )}
      {writesOn && bill.rows.some((r) => !r.writtenOff) && (
        <div className="mt-3">
          <PrimaryButtonInline onClick={() => onSettle(bill.title, bill.rows)}>
            Record payment for this bill
          </PrimaryButtonInline>
        </div>
      )}
      {!writesOn && (
        <p className="mt-3 rounded-[12px] border border-border bg-card p-3 text-t13 text-muted">
          View only: writes are switched off, so names and payments can&apos;t be changed yet.
        </p>
      )}

      <ul className="mt-3 flex flex-col gap-2" aria-label="People in this bill">
        {groups.map((g) => {
          const isOpen = open === g.key;
          return (
            <li key={g.key} className="rounded-[12px] border border-border bg-card">
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : g.key)} className="flex min-h-[56px] w-full items-center gap-3 px-3 py-2 text-left">
                <span aria-hidden="true" className={cx("flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-t14 font-semibold", g.key === "__unnamed" ? "border border-dashed border-flag text-flag" : "bg-raised")}>
                  {g.key === "__unnamed" ? "?" : g.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cx("block truncate text-t15", g.key === "__unnamed" && "text-flag")}>{g.name}</span>
                  <span className="block text-t12 text-muted">
                    {g.rows.length > 1 ? `×${g.rows.length} shares · ` : ""}share <MoneyText p={g.shareP} />
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  {g.status === "paid" ? (
                    <span className={statusClasses("paid")}>{g.rows.every((r) => r.writtenOff) ? "Written off" : "Paid"}</span>
                  ) : (
                    <>
                      <span className="block text-t11 text-muted">{owed ? "owes you" : "you owe"}</span>
                      <DirectionAmount p={g.owedP} direction={bill.direction} className="text-t15 font-semibold" />
                    </>
                  )}
                </span>
              </button>
              {isOpen && (
                <div className="px-3 pb-2">
                  <ul>{g.rows.map((r) => renderRow(r as SplitEvent["rows"][number]))}</ul>
                  {writesOn && g.key !== "__unnamed" && (
                    <button type="button" onClick={() => onSettle(g.name, g.rows)} className="mt-2 min-h-[44px] w-full rounded-[12px] border border-accent/60 text-t14 font-medium text-accent active:scale-[0.97]">
                      Record payment from {g.name}
                      {g.rows.length > 1 ? ` (${g.rows.length} shares)` : ""}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-4">
        {needUnlock ? (
          <UnlockPrompt
            reason="Enter the passcode to change this bill."
            onUnlocked={() => {
              setNeedUnlock(false);
              void writeOff(writtenOff);
            }}
          />
        ) : writtenOff ? (
          <button type="button" disabled={busy} onClick={() => writeOff(true)} className="min-h-[44px] w-full rounded-[12px] border border-border text-t14 text-muted active:scale-[0.97] disabled:opacity-50">
            Undo write-off
          </button>
        ) : openRows.length > 0 && bill.direction === "owed_to_me" ? (
          confirmWo ? (
            <div className="rounded-[12px] border border-flag/50 bg-flag/10 p-3">
              <p className="text-t13">
                Write off <DirectionAmount p={bill.outstandingP} direction={bill.direction} /> from {openRows.length} {openRows.length === 1 ? "share" : "shares"}? It moves to Settled bills and leaves
                “Others owe me”. Only this app changes; your sheet and Instinct are untouched. You can undo it.
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setConfirmWo(false)} className="min-h-[44px] rounded-[12px] border border-border text-t14">
                  Cancel
                </button>
                <button type="button" disabled={busy} onClick={() => writeOff(false)} className="min-h-[44px] rounded-[12px] bg-flag text-t14 font-semibold text-canvas disabled:opacity-50">
                  {busy ? "Saving…" : "Write off"}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmWo(true)} className="min-h-[44px] w-full rounded-[12px] border border-border text-t14 text-muted active:scale-[0.97]">
              Write off this bill (won&apos;t be paid back)
            </button>
          )
        ) : null}
      </div>
      {bill.unnamedCount > 0 && writesOn && (
        <p className="mt-3 text-t12 text-muted">
          Tip: open “Not named yet” and tap “+ Add name”. If one person took more than one share, set Shares to give their name to several rows.
        </p>
      )}
    </BottomSheet>
  );
}


function PrimaryButtonInline({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="min-h-[48px] w-full rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
      {children}
    </button>
  );
}
