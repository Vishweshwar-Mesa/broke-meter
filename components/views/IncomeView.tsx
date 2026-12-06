"use client";
/**
 * Accounts → Money in (owner, 17 Nov 2026: "it's not exactly income, it's deposits or incoming amounts
 * and income"). Everything that came in each month, grouped: Income (earnings, what budgets count),
 * Refunds (taken off spending), Paybacks, Transfers in, Cashback, Other deposits. The headline is all
 * money in; earnings are shown on their own with last month and the 3-month average.
 * Owner: from the sheet's Income tab. Accounts: added by hand or approved from a statement.
 */
import { useMemo, useState } from "react";
import { Card, MoneyText, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { categoryLabel } from "@/lib/categories";
import { addMonths, monthKey, monthLabel, monthStart, shortDate, type ISODate } from "@/lib/dates";
import { MONEY_IN_GROUPS, type Model, type MoneyInGroup } from "@/lib/model";
import { IncomeSheet } from "./BudgetView";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };

export function IncomeView({ model, today, isApp, refresh }: { model: Model; today: ISODate; isApp: boolean; refresh: () => Promise<unknown> }) {
  const toast = useToast();
  const thisMonth = monthKey(today);
  const [month, setMonth] = useState(thisMonth);
  const [adding, setAdding] = useState(false);
  const [busyRow, setBusyRow] = useState<number | null>(null);
  const [q, setQ] = useState("");

  const months = useMemo(() => {
    const all = new Map<string, number>();
    const earn = new Map<string, number>();
    for (const i of model.moneyIn) {
      if (!i.date) continue;
      const k = monthKey(i.date);
      all.set(k, (all.get(k) ?? 0) + i.amountP);
      if (i.group === "income") earn.set(k, (earn.get(k) ?? 0) + i.amountP);
    }
    return { all, earn };
  }, [model]);
  const firstMonth = useMemo(() => [...months.all.keys(), thisMonth].sort()[0]!, [months, thisMonth]);
  // Searching looks across every month (who paid you, type, or amount); otherwise the chosen month.
  const needle = q.trim().toLowerCase().replace(/[₹,]/g, "");
  const rows = useMemo(
    () =>
      model.moneyIn
        .filter((i) => (needle ? `${i.from} ${i.type} ${(i.amountP / 100).toFixed(2)} ${Math.round(i.amountP / 100)}`.toLowerCase().includes(needle) : i.date && monthKey(i.date) === month))
        .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")),
    [model, month, needle],
  );
  const totalP = months.all.get(month) ?? 0;
  const earnP = months.earn.get(month) ?? 0;
  const prev = monthKey(addMonths(monthStart(month), -1));
  const prevEarnP = months.earn.get(prev) ?? 0;
  const avg3P = useMemo(() => {
    const ks = [1, 2, 3].map((n) => monthKey(addMonths(monthStart(month), -n)));
    return Math.round(ks.reduce((s, k) => s + (months.earn.get(k) ?? 0), 0) / 3);
  }, [months, month]);
  const groups = useMemo(() => {
    const m = new Map<MoneyInGroup, typeof rows>();
    for (const r of rows) m.set(r.group, [...(m.get(r.group) ?? []), r]);
    return MONEY_IN_GROUPS.filter((g) => m.has(g.id)).map((g) => ({ ...g, rows: m.get(g.id)!, p: m.get(g.id)!.reduce((s, r) => s + r.amountP, 0) }));
  }, [rows]);
  // Last 6 months: total money in, with the earnings part darker.
  const six = useMemo(() => [5, 4, 3, 2, 1, 0].map((n) => monthKey(addMonths(monthStart(month), -n))).map((k) => ({ k, p: months.all.get(k) ?? 0, e: months.earn.get(k) ?? 0 })), [months, month]);
  const maxSix = Math.max(1, ...six.map((x) => x.p));

  async function remove(row: number) {
    setBusyRow(row);
    const r = await fetch("/api/income", { method: "DELETE", headers: H, body: JSON.stringify({ row }) }).catch(() => null);
    setBusyRow(null);
    if (r?.ok) {
      toast("Income removed");
      await refresh();
    } else toast("Couldn't remove it. Try again.", "error");
  }

  return (
    <div className="flex flex-col gap-3" data-view="income">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="Previous month" disabled={month <= firstMonth} onClick={() => setMonth(prev)} className="h-11 w-11 rounded-full text-t20 text-muted disabled:opacity-30">
          ‹
        </button>
        <p className="text-t15 font-semibold">
          {monthLabel(month)}
          {month === thisMonth ? " · this month" : ""}
        </p>
        <button type="button" aria-label="Next month" disabled={month >= thisMonth} onClick={() => setMonth(monthKey(addMonths(monthStart(month), 1)))} className="h-11 w-11 rounded-full text-t20 text-muted disabled:opacity-30">
          ›
        </button>
      </div>

      <section className="surface rounded-[20px] p-4">
        <p className="label">Money in</p>
        <MoneyText p={totalP} className="money-hero mt-1 block text-t36 font-semibold leading-[40px]" />
        <p className="text-t13 text-muted">
          of which income <MoneyText p={earnP} className="text-text" /> · last month <MoneyText p={prevEarnP} /> · 3-month avg <MoneyText p={avg3P} />
        </p>
        <div className="mt-3 flex h-16 items-end gap-1.5" aria-label="Money in over the last 6 months">
          {six.map((x) => (
            <button key={x.k} type="button" onClick={() => setMonth(x.k)} aria-label={`${monthLabel(x.k)}: ${x.p / 100} rupees in, ${x.e / 100} of it income`} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <span className="flex w-full flex-col justify-end overflow-hidden rounded-t-[4px]" style={{ height: `${Math.max(x.p ? 6 : 2, (x.p / maxSix) * 44)}px` }}>
                <span className={cx("w-full", x.k === month ? "bg-accent/40" : "bg-accent/20")} style={{ flex: Math.max(0, x.p - x.e) }} />
                <span className={cx("w-full", x.k === month ? "bg-accent" : "bg-accent/55")} style={{ flex: x.e || (x.p ? 0 : 1) }} />
              </span>
              <span className={cx("text-t11", x.k === month ? "text-text" : "text-muted")}>{monthLabel(x.k).slice(0, 3)}</span>
            </button>
          ))}
        </div>
        <p className="mt-1 text-t11 text-muted">Darker part of each bar = income (earnings).</p>
        {isApp && (
          <button type="button" onClick={() => setAdding(true)} className="mt-3 h-11 w-full rounded-[12px] border border-border text-t14 font-medium active:scale-[0.98]">
            + Add income
          </button>
        )}
      </section>

      <input
        type="search"
        aria-label="Search money in"
        placeholder="Search who paid you, type or amount"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="h-12 rounded-[12px] border border-border bg-card px-4 text-t15 outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-accent"
      />
      {needle && <p className="-mt-1 text-t12 text-muted">{rows.length ? `${rows.length} found across all months` : `Nothing matches “${q.trim()}”`}</p>}
      {groups.length ? (
        groups.map((g) => (
          <Card key={g.id} title={g.label} action={<MoneyText p={g.p} className="text-t14 font-semibold" />}>
            <p className="-mt-1 mb-1 text-t12 text-muted">{g.hint}</p>
            <ul className="text-t14">
              {g.rows.map((i) => (
                <li key={i.row} className="flex min-h-[44px] items-center justify-between gap-3 border-t border-border py-1.5 first:border-t-0">
                  <span className="min-w-0">
                    <span className="block truncate">
                      {i.from || categoryLabel(i.type)}
                      {i.from && g.id !== "payback" && g.id !== "refund" ? <span className="text-muted"> · {categoryLabel(i.type)}</span> : null}
                    </span>
                    {i.date && <span className="block text-t12 text-muted">{shortDate(i.date)}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <MoneyText p={i.amountP} className={g.id === "income" ? "text-good" : undefined} />
                    {isApp && (
                      <button type="button" aria-label="Remove this entry" disabled={busyRow === i.row} onClick={() => void remove(i.row)} className="flex h-11 w-9 items-center justify-center text-muted disabled:opacity-40">
                        ×
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))
      ) : (
        <Card>
          <p className="text-t13 text-muted">
            {isApp ? "Nothing came in this month. Add your salary or pocket money, or upload a statement (salary and refunds are offered for you to tick)." : "Nothing in your sheet's Income tab this month."}
          </p>
        </Card>
      )}

      {adding && <IncomeSheet today={today} onClose={() => setAdding(false)} onSaved={refresh} />}
    </div>
  );
}
