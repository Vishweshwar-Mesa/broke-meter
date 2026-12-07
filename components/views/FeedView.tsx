"use client";
/** Feed (spec §7.5): newest first, search, category/payment chips, show excluded, read-only detail sheet. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { G, prefersReducedMotion } from "@/components/motion/gsap";
import { LONG_PRESS_MS, presets } from "@/lib/motion";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { formatCur } from "@/lib/currency";
import { afterCountAs, COUNT_AS_LABEL, countAsOf, saveCountAs, type CountAs } from "@/components/data/countAs";
import { useToast } from "@/components/ui/Toast";
import { Avatar, Badge, CategoryChip, CategoryDot, Chip, MoneyText, Switch, cx } from "@/components/ui/primitives";
import { categoryColorKey } from "@/lib/categories";
import { feedOrder } from "@/lib/aggregations";
import { categoryLabel } from "@/lib/categories";
import { PAYMENT_TYPES, paymentAccount, paymentAccounts, paymentType, type PaymentType } from "@/lib/payments";
import { shortDate } from "@/lib/dates";
import type { Model, Txn } from "@/lib/model";
import { linkSplits } from "@/lib/rules";
import { buildPeople } from "@/lib/people";
import { SplitEditor } from "@/components/splits/SplitEditor";

const PAGE = 30;

export function FeedView({
  model,
  category,
  onCategory,
  writesOn = false,
  userName = "Vishu",
  today,
  refresh,
  onEdit,
  payType = null,
  onPayType,
  openRow = null,
  onOpened,
  initialQuery = "",
  canFlagOneTime = false,
}: {
  /** Signed-in owner or account: may mark a transaction as one-time (app only). */
  canFlagOneTime?: boolean;
  /** Pre-filled search (from the header search). */
  initialQuery?: string;
  /** Open this transaction's detail on arrival (from Flags). */
  openRow?: number | null;
  onOpened?: () => void;
  /** Owner: filter by Cash / UPI / Credit card / Debit card / … (set from Overview → Paid with). */
  payType?: PaymentType | null;
  onPayType?: (t: PaymentType | null) => void;
  /** Accounts whose data lives in the app: edit/delete an expense. */
  onEdit?: (t: Txn) => void;
  model: Model;
  category: string | null;
  onCategory: (c: string | null) => void;
  writesOn?: boolean;
  userName?: string;
  today?: string;
  refresh?: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [splitTxn, setSplitTxn] = useState<Txn | null>(null);
  const people = useMemo(() => buildPeople(model.splits, userName), [model, userName]);
  const links = useMemo(() => linkSplits(model), [model]);
  const [q, setQ] = useState(initialQuery);
  const [payment, setPayment] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Txn | null>(null);
  useEffect(() => {
    if (openRow === null) return;
    const t = model.txns.find((x) => x.row === openRow);
    if (t) {
      if (t.excluded) setShowExcluded(true);
      setOpen(t);
    }
    onOpened?.();
  }, [openRow, model, onOpened]);
  const [peek, setPeek] = useState<Txn | null>(null);

  const all = useMemo(() => feedOrder(model.txns), [model]);
  const categories = useMemo(() => [...new Set(all.filter((t) => !t.excluded).map((t) => t.category || "other"))].sort(), [all]);
  const [localType, setLocalType] = useState<PaymentType | null>(null);
  const type = onPayType ? payType : localType;
  const setType = (t: PaymentType | null) => {
    (onPayType ?? setLocalType)(t);
    setPayment(null);
    setLimit(PAGE);
  };
  const typeCounts = useMemo(() => {
    const m = new Map<PaymentType, number>();
    for (const t of all) if (showExcluded || !t.excluded) m.set(paymentType(t.payment), (m.get(paymentType(t.payment)) ?? 0) + 1);
    return PAYMENT_TYPES.filter((x) => m.has(x.id)).map((x) => ({ ...x, count: m.get(x.id)! }));
  }, [all, showExcluded]);
  // Accounts inside the chosen type (e.g. Credit card → HSBC Credit ·1111, Axis Credit ·3333).
  const payments = useMemo(() => (type ? paymentAccounts(all.filter((t) => paymentType(t.payment) === type).map((t) => t.payment)) : []), [all, type]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all.filter(
      (t) =>
        (showExcluded || !t.excluded) &&
        (!category || (t.category || "other") === category) &&
        (!type || paymentType(t.payment) === type) &&
        (!payment || paymentAccount(t.payment).key === payment) &&
        (!needle || `${t.merchant} ${t.notes} ${t.rawMerchant} ${t.category}`.toLowerCase().includes(needle)),
    );
  }, [all, q, category, type, payment, showExcluded]);

  return (
    <div className="flex flex-col gap-3" data-view="feed">
      <input
        type="search"
        aria-label="Search transactions"
        placeholder="Search merchant or notes"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setLimit(PAGE);
        }}
        className="h-12 rounded-[12px] border border-border bg-card px-4 text-t15 outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-accent"
      />
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Filter by category">
        <Chip active={!category} onClick={() => onCategory(null)}>
          All
        </Chip>
        {categories.map((c) => (
          <CategoryChip key={c} category={c} active={category === c} onClick={() => onCategory(category === c ? null : c)} />
        ))}
      </div>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Filter by how you paid">
        <Chip active={!type} onClick={() => setType(null)}>
          Any payment
        </Chip>
        {typeCounts.map((t) => (
          <Chip key={t.id} active={type === t.id} onClick={() => setType(type === t.id ? null : t.id)}>
            {t.label} · {t.count}
          </Chip>
        ))}
      </div>
      {type && payments.length > 1 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Filter by account">
          {payments.map((p) => (
            <Chip key={p.key} active={payment === p.key} onClick={() => setPayment(payment === p.key ? null : p.key)}>
              {p.label} · {p.count}
            </Chip>
          ))}
        </div>
      )}
      <label className="flex items-center justify-end gap-2 px-1 text-t13 text-muted">
        Show transfers and family
        <Switch checked={showExcluded} onChange={setShowExcluded} label="Show transfers and family" />
      </label>

      {filtered.length === 0 ? (
        <section className="rounded-[22px] surface px-4">
          <p className="py-6 text-center text-t13 text-muted">No transactions match.</p>
        </section>
      ) : (
        // Grouped by day, each day its own card with a total (owner, 7 Dec: premium, easy to scan).
        dayGroups(filtered.slice(0, limit)).map((g) => (
          <section key={g.key} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between px-1 pt-1">
              <h3 className="text-t13 font-semibold text-muted">{g.label}</h3>
              <MoneyText p={g.totalP} className="text-t12 text-muted" />
            </div>
            <ul className="rounded-[22px] surface px-3">
              {g.rows.map((t) => (
                <FeedRow key={t.row} t={t} onOpen={() => setOpen(t)} onPeek={setPeek} />
              ))}
            </ul>
          </section>
        ))
      )}
      {filtered.length > limit && (
        <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="min-h-[44px] rounded-[12px] border border-border text-t14 text-accent active:scale-[0.97]">
          Load more ({filtered.length - limit} left)
        </button>
      )}
      {open && (
        <TxnDetail
          t={open}
          model={model}
          onClose={() => setOpen(null)}
          sheetBased={!onEdit}
          onCountAs={canFlagOneTime && (!open.excluded || open.excluded === "family") && refresh ? async (next) => {
            const t = open;
            const before = countAsOf(t);
            if (!(await saveCountAs(t, next))) return false;
            setOpen(null);
            await refresh();
            const perMerchant = next === "regular" || next === "family" || before === "regular" || before === "family";
            toast(`${perMerchant && t.merchant ? `Every ${t.merchant} payment` : t.merchant || "Payment"} now counts as ${COUNT_AS_LABEL[next]}`, "default", {
              label: "Undo",
              run: () => void saveCountAs(afterCountAs(t, next), before).then((ok) => {
                if (ok) void refresh?.();
                else toast("Couldn't undo. Change it on the payment again.", "error");
              }),
            });
            return true;
          } : undefined}
          onEdit={
            onEdit
              ? () => {
                  onEdit(open);
                  setOpen(null);
                }
              : undefined
          }
          onSplit={
            writesOn && !open.excluded && today && refresh
              ? () => {
                  setSplitTxn(open);
                  setOpen(null);
                }
              : undefined
          }
        />
      )}
      {splitTxn && today && refresh && (
        <SplitEditor
          txn={splitTxn}
          existing={model.splits.filter((s) => links.get(s.row)?.row === splitTxn.row)}
          people={people}
          userName={userName}
          today={today}
          refresh={refresh}
          onClose={() => setSplitTxn(null)}
        />
      )}
      {peek && <Peek t={peek} onClose={() => setPeek(null)} />}
    </div>
  );
}

/** Long-press (≥450 ms, little movement) shows a quick peek until release; a normal tap opens the full sheet. */
function useLongPress(onLong: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef({ x: 0, y: 0 });
  const fired = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    fired,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        fired.current = false;
        start.current = { x: e.clientX, y: e.clientY };
        clear();
        timer.current = setTimeout(() => {
          fired.current = true;
          onLong();
        }, LONG_PRESS_MS);
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) >= 10) clear();
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onContextMenu: (e: React.MouseEvent) => fired.current && e.preventDefault(),
    },
  };
}

/** Today / Yesterday / "Mon, 10 Nov" headers with that day's counted total. */
function dayGroups(rows: Txn[]): Array<{ key: string; label: string; totalP: number; rows: Txn[] }> {
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const yest = new Date(Date.now() + 330 * 60_000 - 86_400_000).toISOString().slice(0, 10);
  const out: Array<{ key: string; label: string; totalP: number; rows: Txn[] }> = [];
  for (const t of rows) {
    const key = t.date ?? "none";
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      const label = !t.date ? "No date" : t.date === today ? "Today" : t.date === yest ? "Yesterday" : new Date(t.date + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
      g = { key, label, totalP: 0, rows: [] };
      out.push(g);
    }
    g.rows.push(t);
    if (!t.excluded) g.totalP += t.mineP;
  }
  return out;
}

function FeedRow({ t, onOpen, onPeek }: { t: Txn; onOpen: () => void; onPeek: (t: Txn) => void }) {
  const excluded = !!t.excluded;
  const lp = useLongPress(() => onPeek(t));
  return (
    <li className="border-t border-border first:border-t-0">
      <button
        type="button"
        data-feed-row
        {...lp.handlers}
        onClick={() => {
          if (lp.fired.current) {
            lp.fired.current = false;
            return;
          }
          onOpen();
        }}
        className={cx("flex min-h-[60px] w-full items-center gap-3 py-3 text-left", excluded && "opacity-45")}>
        <Avatar label={t.merchant || t.rawMerchant || "?"} tint={categoryColorKey(t.category || "other")} />
        <div className="min-w-0 flex-1">
          <p className={cx("truncate text-t15", excluded && "line-through")}>{t.merchant || t.rawMerchant || "Unknown"}</p>
          <p className="truncate text-t12 text-muted">
            {t.category ? categoryLabel(t.category) : "No category"}
            {` · ${paymentLabel(t.payment)}`}
          </p>
          <div className="mt-1 flex flex-wrap gap-1 empty:hidden">
            {t.isSplit && <Badge tone="accent">Split</Badge>}
            {t.flags.includes("attribution_pending") && <Badge tone="flag">Pending</Badge>}
            {(t.flags.includes("unverified_order") || t.flags.includes("unknown_payment")) && <Badge tone="flag">Unverified</Badge>}
            {excluded && <Badge>{t.excluded === "family" ? "Family" : "Transfer"}</Badge>}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <MoneyText p={excluded ? t.amountP : t.mineP} className={cx("text-t15 font-medium", excluded && "line-through")} />
          {t.fx && <span className="block text-right text-t12 text-muted">≈ from {formatCur(t.fx.minor / 100, t.fx.cur)}</span>}
          {t.oneTime && <span className="block text-right text-t11 font-semibold text-accent">One-time</span>}
          {t.regular && !t.oneTime && <span className="block text-right text-t11 font-semibold text-accent">Regular</span>}
          {t.isSplit && !excluded && (
            <p className="text-t11 text-muted">
              of <MoneyText p={t.amountP} />
            </p>
          )}
        </div>
      </button>
    </li>
  );
}

/** Notes without the machine time tags ("[time 12:00 transaction IST]", "[no time: …]"). */
const plainNotes = (n: string) => n.replace(/\[(?:no )?time[^\]]*\]/gi, "").replace(/\s{2,}/g, " ").trim();

function TxnDetail({ t, model, onClose, onSplit, onEdit, onCountAs, sheetBased }: { t: Txn; model: Model; onClose: () => void; onSplit?: () => void; onEdit?: () => void; onCountAs?: (next: CountAs) => Promise<boolean>; sheetBased: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const cur = countAsOf(t);
  const links = linkSplits(model);
  const linked = model.splits.filter((s) => links.get(s.row)?.row === t.row);
  const notes = plainNotes(t.notes);
  const facts: Array<[string, React.ReactNode]> = [
    ["Date", t.date ? shortDate(t.date) : "No readable date"],
    ["Paid from", paymentLabel(t.payment)],
    ["Category", t.category ? categoryLabel(t.category) : "—"],
  ];
  if (t.isSplit) facts.push(["Split with", t.splitWith || "—"], ["Bill total", <MoneyText key="b" p={t.amountP} />]);
  if (t.fx) facts.push(["Paid in", <span key="fx">{formatCur(t.fx.minor / 100, t.fx.cur)} <span className="text-muted">(rate of {t.fx.rateDate})</span></span>]);
  if (notes) facts.push(["Notes", notes]);
  // Sheet-only detail, collapsed: useful when fixing a row with your assistant, noise otherwise.
  const more: Array<[string, React.ReactNode]> = sheetBased
    ? [
        ["Sheet row", String(t.row)],
        ...(t.payment && t.payment !== paymentLabel(t.payment) ? [["Payment as written", t.payment] as [string, React.ReactNode]] : []),
        ...(t.rawMerchant && t.rawMerchant !== t.merchant ? [["Merchant as written", t.rawMerchant] as [string, React.ReactNode]] : []),
        ...(t.attribution ? [["Attribution", t.attribution] as [string, React.ReactNode]] : []),
        ...(t.isSplit ? [["To get back", <MoneyText key="k" p={t.recoverableP} />], ["Got back", <MoneyText key="l" p={t.recoveredP} />], ["Status", t.recoveryStatus || "—"]] as Array<[string, React.ReactNode]> : []),
        ...(notes !== t.notes && t.notes ? [["Notes as written", t.notes] as [string, React.ReactNode]] : []),
      ]
    : [];
  const merchant = t.merchant || "this merchant";
  const OPTIONS: Array<[CountAs, string, string]> = [
    ["normal", "Normal", "Everyday spending."],
    ["one_time", "One-time", "Just this payment. Counts against your monthly total, not its category, and stays out of your daily average."],
    ["regular", "Regular", `Every ${merchant} payment. Counts in its category budget, stays out of your daily average.`],
    ["family", "Family", `Every ${merchant} payment. Not your spending or budget; balances still include it.`],
  ];
  return (
    <BottomSheet open onClose={onClose} title={t.merchant || "Transaction"}>
      <div>
        <MoneyText p={t.excluded ? t.amountP : t.mineP} className="block text-t28 font-semibold" />
        <p className="text-t13 text-muted">
          {t.excluded === "family" ? "Paid for family" : t.excluded ? "Transfer, not spending" : t.isSplit ? "Your share" : "Counted as your spending"}
        </p>
      </div>
      {onCountAs ? (
        <div className="mt-3 rounded-[12px] border border-border bg-card p-3">
          <span className="block text-t15 font-medium">Count this as</span>
          <div role="radiogroup" aria-label="Count this as" className="mt-2 grid grid-cols-4 rounded-[10px] border border-border bg-canvas p-0.5">
            {OPTIONS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={cur === k}
                disabled={busy}
                onClick={async () => {
                  if (cur === k) return;
                  setBusy(true);
                  setErr(!(await onCountAs(k)));
                  setBusy(false);
                }}
                className={cx("min-h-[40px] rounded-[8px] text-t13", cur === k ? "bg-accent font-semibold text-canvas" : "text-muted")}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-t12 text-muted">{OPTIONS.find(([k]) => k === cur)![2]} Saved in the app only.</p>
          {err && <p className="mt-1 text-t12 text-bad">Couldn&apos;t save. Try again.</p>}
        </div>
      ) : cur !== "normal" ? (
        <p className="mt-3 text-t13 text-muted">Counted as {OPTIONS.find(([k]) => k === cur)![1].toLowerCase()}.</p>
      ) : null}
      <dl className="mt-3 flex flex-col">
        {facts.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 border-t border-border py-2.5 text-t14 first:border-t-0">
            <dt className="shrink-0 text-muted">{k}</dt>
            <dd className="min-w-0 break-words text-right">{v}</dd>
          </div>
        ))}
      </dl>
      {more.length > 0 && (
        <details className="mt-2 text-t13">
          <summary className="min-h-[40px] cursor-pointer py-2 text-muted">More from your sheet</summary>
          <dl className="flex flex-col">
            {more.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 border-t border-border py-2 first:border-t-0">
                <dt className="shrink-0 text-muted">{k}</dt>
                <dd className="min-w-0 break-words text-right">{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {linked.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 label">Split with</h3>
          <ul className="flex flex-col gap-1 text-t14">
            {linked.map((s) => (
              <li key={s.row} className="flex justify-between gap-3">
                <span>{s.name || "Unnamed"}</span>
                <span className="text-muted">
                  <MoneyText p={s.settledP} /> of <MoneyText p={s.shareP} /> · {s.statusLabel || "—"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {onSplit && (
        <button type="button" onClick={onSplit} className="mt-4 min-h-[48px] w-full rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
          {linked.length ? "Edit split" : "Split this bill"}
        </button>
      )}
      {onEdit ? (
        <button type="button" onClick={onEdit} className="mt-4 min-h-[48px] w-full rounded-[12px] border border-border px-4 text-t15 font-medium active:scale-[0.97]">
          Edit or delete
        </button>
      ) : sheetBased ? (
        <p className="mt-4 text-t12 text-muted">This payment comes from your Google Sheet. Change it there; splitting only adds rows to your Splits tab.</p>
      ) : null}
    </BottomSheet>
  );
}

/** Quick peek: scale/blur-in card; closes on release anywhere. */
function Peek({ t, onClose }: { t: Txn; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current && !prefersReducedMotion()) presets.peekIn(G, ref.current);
  }, []);
  useEffect(() => {
    const up = () => onClose();
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [onClose]);
  return (
    <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-canvas/60 px-6" aria-hidden="true">
      <div ref={ref} className="w-full max-w-sm rounded-[16px] border border-border bg-raised p-4">
        <p className="text-t17 font-semibold">{t.merchant || "Transaction"}</p>
        <p className="mt-1 text-t13 text-muted">
          {t.date ? shortDate(t.date) : "No date"} · {t.category || "other"}
        </p>
        <MoneyText p={t.excluded ? t.amountP : t.mineP} className="mt-3 block text-t28 font-semibold" />
        {t.notes && <p className="mt-2 text-t13 text-muted">{t.notes}</p>}
        {t.attribution && <p className="mt-1 text-t12 text-muted">{t.attribution}</p>}
      </div>
    </div>
  );
}

/** Row label: the account, or "Account not shown (reason)". */
function paymentLabel(raw: string): string {
  const a = paymentAccount(raw);
  return a.reason ? `${a.label} (${a.reason})` : a.label;
}
