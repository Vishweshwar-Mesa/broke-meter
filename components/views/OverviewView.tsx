"use client";
import { spendRate, type RateUnit } from "@/lib/spendRate";
import { useEffect, useMemo, useRef, useState } from "react";
import { HeroMoney } from "@/components/motion/CountUp";
import { useIntro } from "@/components/motion/gsap";
import { presets } from "@/lib/motion";
import { heatmapFor, heatmapMonths, overview, type Period } from "@/lib/aggregations";
import { shortDate, type ISODate } from "@/lib/dates";
import type { Model, Txn } from "@/lib/model";
import { Donut } from "@/components/charts/Donut";
import { Heatmap } from "@/components/charts/Heatmap";
import { Sparkline } from "@/components/charts/Sparkline";
import { SpendTimeline } from "@/components/charts/SpendTimeline";
import { Card, CategoryDot, MoneyText, cx } from "@/components/ui/primitives";
import type { PaymentType } from "@/lib/payments";
import { formatMoney } from "@/lib/money";
import { categoryColorKey } from "@/lib/categories";

/** Payment-type colours (category tokens, so they adapt to light/dark) and short legend labels. */
const PAY_COLOR: Record<string, string> = {
  upi: "color-mix(in srgb, var(--accent) 65%, white)",
  credit: "var(--cat-travel)",
  debit: "var(--cat-health)",
  card: "var(--cat-entertainment)",
  cash: "var(--cat-groceries)",
  bank: "var(--cat-shopping)",
  unknown: "var(--cat-other)",
};
const PAY_SHORT: Record<string, string> = { card: "Card (other)", bank: "Net banking", unknown: "Not shown" };

export function OverviewView({
  model,
  period,
  periods,
  today,
  onCategory,
  onPaymentType,
  budgetLeft,
  onBudget,
  onOpenTxn,
  onSplits,
  onAllPayments,
}: {
  model: Model;
  period: Period;
  periods: Period[];
  today: ISODate;
  onCategory: (c: string) => void;
  onPaymentType?: (t: PaymentType) => void;
  /** This month's budget status (null = no budget yet). */
  budgetLeft?: { leftP: number; limitP: number; perDayP: number; status: string } | null;
  onBudget?: () => void;
  /** Every tile leads somewhere (UX, 7 Dec): a payment, the splits lists, the feed. */
  onOpenTxn?: (row: number) => void;
  onSplits?: (section: "owed" | "owe") => void;
  onAllPayments?: () => void;
}) {
  const o = useMemo(() => overview(model, period, today), [model, period, today]);
  // Averages leave one-time and regular spends out (owner, 1 + 7 Dec); the hero total keeps them.
  const rate = useMemo(() => spendRate(o.totalP - o.oneTimeP - o.regularP, period, today), [o.totalP, o.oneTimeP, o.regularP, period, today]);
  const [unit, setUnitState] = useState<RateUnit>("day");
  useEffect(() => {
    try {
      const u = localStorage.getItem("bm.avgUnit");
      if (u === "day" || u === "week" || u === "month") setUnitState(u);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const setUnit = (u: RateUnit) => {
    setUnitState(u);
    try {
      localStorage.setItem("bm.avgUnit", u);
    } catch {
      /* storage unavailable */
    }
  };
  const [showAll, setShowAll] = useState(false);
  // Heatmap has its own month switcher; it follows the selected period until you move it.
  const months = useMemo(() => heatmapMonths(periods), [periods]);
  const followId = period.id === "last30" || period.id.startsWith("custom:") ? (months.find((m) => m.id === period.end.slice(0, 7)) ?? months[months.length - 1])?.id : period.id;
  const [heatId, setHeatId] = useState<string | null>(null);
  useEffect(() => setHeatId(null), [period.id]); // changing the top period re-syncs the heatmap
  const heatIdx = Math.max(0, months.findIndex((m) => m.id === (heatId ?? followId)));
  const heatMonth = months[heatIdx];
  const heatCells = useMemo(() => (heatMonth ? heatmapFor(model, heatMonth, today) : []), [model, heatMonth, today]);
  // Tap a day on the heatmap to see what was paid that day (UX, 7 Dec).
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => setDay(null), [heatMonth?.id]);
  const dayRows = useMemo(() => (day ? model.txns.filter((t) => t.date === day && !t.excluded && t.mineP > 0).sort((a, b) => b.mineP - a.mineP) : []), [model, day]);
  const top = showAll ? o.categories : o.categories.slice(0, 5);
  const more = o.categories.length - 5;
  const down = o.deltaP < 0;
  const root = useRef<HTMLDivElement>(null);
  const [timeline, setTimeline] = useState(false);
  useIntro(root, true, ["DrawSVGPlugin", "ScrollTrigger"], (g, el) => {
    presets.overviewIntro(g, el);
    presets.revealOnScroll(g, el);
  });

  return (
    <div ref={root} className="flex flex-col gap-3" data-view="overview">
      <SpendTimeline open={timeline} onClose={() => setTimeline(false)} model={model} today={today} />
      <section data-reveal className="hero-glow rounded-[28px] p-5">
        <div className="flex items-start justify-between gap-3">
          <p className="label">
            Spent · {period.label}
            {period.partial ? " so far" : ""}
          </p>
          {/* Tap the line to open the full timeline (stock-app style). */}
          <button type="button" onClick={() => setTimeline(true)} aria-label="Open spending timeline" className="-m-1 flex shrink-0 items-center gap-1 rounded-[10px] p-1 active:scale-95 hover:bg-raised">
            <Sparkline values={o.daily.map((d) => d.p)} width={88} height={28} />
            <span aria-hidden="true" className="text-t14 text-muted">›</span>
          </button>
        </div>
        <HeroMoney p={o.totalP} className="money-hero mt-2 block text-t44 leading-[48px]" />
        {/* Where it went, at a glance: one thin bar in the category pastels (tap a category below for detail). */}
        {o.grossP > 0 && o.categories.length > 0 && (
          <div className="mt-3 flex h-2 w-full gap-[3px]" aria-hidden="true">
            {o.categories.slice(0, 8).map((c) => (
              <span key={c.category} className="h-full rounded-full" style={{ flexGrow: Math.max(c.p, o.grossP * 0.015), background: categoryColorKey(c.category) ? `var(--cat-${categoryColorKey(c.category)})` : "var(--muted)" }} />
            ))}
          </div>
        )}
        {rate && o.totalP > 0 && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-t14">
              <span className="text-muted">{unit === "month" ? (rate.monthKind === "pace" ? "On pace for" : rate.monthKind === "actual" ? "Whole month" : "Avg") : "Avg"} </span>
              <MoneyText p={unit === "day" ? rate.perDayP : unit === "week" ? rate.perWeekP : rate.perMonthP} className="font-semibold" />
              <span className="text-muted">
                {" "}
                {unit === "day" ? "a day" : unit === "week" ? "a week" : rate.monthKind === "average" ? "a month" : "this month"}
              </span>
              <span className="block text-t12 text-muted">
                {unit === "month" && rate.monthKind === "pace" ? `at your average so far (${rate.days} ${rate.days === 1 ? "day" : "days"})` : `over ${rate.days} ${rate.days === 1 ? "day" : "days"}`}
                {o.oneTimeP > 0 || o.regularP > 0 ? ` · ${[o.oneTimeP > 0 && "one-time", o.regularP > 0 && "regular"].filter(Boolean).join(" and ")} spends left out` : ""}
              </span>
            </p>
            <div role="radiogroup" aria-label="Average per" className="flex rounded-[10px] border border-border bg-card p-0.5">
              {(["day", "week", "month"] as const).map((u) => (
                <button key={u} type="button" role="radio" aria-checked={unit === u} onClick={() => setUnit(u)} className={cx("min-h-[36px] min-w-[44px] rounded-[8px] px-2 text-t12 font-semibold", unit === u ? "bg-raised text-text" : "text-muted")}>
                  /{u}
                </button>
              ))}
            </div>
          </div>
        )}
        {o.refundsP > 0 && (
          <p className="mt-1 text-t12 text-muted">
            After <MoneyText p={o.refundsP} /> of refunds
          </p>
        )}
        {o.prevP > 0 && (
          <p className="mt-2 flex items-center gap-2 text-t13 text-muted">
            <span className={cx("money inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium", down ? "bg-good/15 text-good" : "bg-bad/15 text-bad")}>
              <span aria-hidden="true">{down ? "↓" : "↑"}</span>
              {o.deltaPct !== null ? `${Math.abs(o.deltaPct).toFixed(0)}%` : ""}
              <span className="sr-only">{down ? "less" : "more"} than</span>
            </span>
            <span>
              vs {o.previous.label} · <MoneyText p={o.prevP} />
            </span>
          </p>
        )}
      </section>

      {/* Bento (owner, 7 Dec: premium, not cluttered, still everything): the month at a glance in tiles. */}
      <div data-reveal className="grid grid-cols-2 gap-3">
        {budgetLeft && (
          <Tile
            wide
            onClick={onBudget}
            label="Left to spend this month"
            tone={budgetLeft.leftP < 0 ? "bad" : budgetLeft.status === "ahead" || budgetLeft.status === "near" ? "flag" : "accent"}
            value={budgetLeft.leftP >= 0 ? formatMoney(budgetLeft.leftP) : `${formatMoney(-budgetLeft.leftP)} over`}
            sub={budgetLeft.leftP > 0 && budgetLeft.perDayP > 0 ? `${formatMoney(budgetLeft.perDayP)} a day · of ${formatMoney(budgetLeft.limitP)}` : `of ${formatMoney(budgetLeft.limitP)}`}
          >
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
              <div className={cx("h-full rounded-full", budgetLeft.leftP < 0 ? "bg-bad" : budgetLeft.status === "near" || budgetLeft.status === "ahead" ? "bg-flag" : "bg-accent")} style={{ width: `${budgetLeft.limitP > 0 ? Math.min(100, Math.max(2, ((budgetLeft.limitP - budgetLeft.leftP) / budgetLeft.limitP) * 100)) : 0}%` }} />
            </div>
          </Tile>
        )}
        <Tile label="Owed to me" tone="accent" value={formatMoney(o.stats.owedToMeP)} sub="Outstanding, all time" onClick={onSplits && (() => onSplits("owed"))} />
        <Tile label="I owe" tone="bad" value={formatMoney(o.stats.iOweP)} sub="Outstanding, all time" onClick={onSplits && (() => onSplits("owe"))} />
        <Tile label="Biggest spend" value={o.stats.biggest ? formatMoney(o.stats.biggest.p) : "—"} sub={o.stats.biggest ? `${o.stats.biggest.merchant}${o.stats.biggest.date ? ` · ${shortDate(o.stats.biggest.date)}` : ""}` : undefined} onClick={o.stats.biggest && onOpenTxn ? () => onOpenTxn(o.stats.biggest!.row) : undefined} />
        <Tile label="Payments" value={String(o.stats.count)} sub="In this period · see all" onClick={onAllPayments} />
      </div>
      {o.stats.iOweNotIncludedP > 0 && (
        <p className="px-1 text-t13 text-muted">
          Your share of bills others paid (<MoneyText p={o.stats.iOweNotIncludedP} />) isn&apos;t counted in Spent until you pay them back.
        </p>
      )}

      <SpecialSpends o={o} onOpen={onOpenTxn} />

      <Card title="By category">
        {o.categories.length === 0 ? (
          <p className="text-t13 text-muted">No spending in this period.</p>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <div className="self-center">
              <Donut slices={o.categories} totalP={o.grossP} />
            </div>
            <ul className="flex min-w-0 flex-1 flex-col">
              {top.map((c) => (
                <li key={c.category} data-legend-row>
                  <button type="button" onClick={() => onCategory(c.category)} className="flex min-h-[44px] w-full items-center gap-2 text-left">
                    <CategoryDot category={c.category} />
                    <span className="min-w-0 flex-1 truncate text-t14 first-letter:uppercase">{c.category}</span>
                    <MoneyText p={c.p} className="text-t14" />
                    <span className="money w-10 text-right text-t12 text-muted">{c.pct.toFixed(0)}%</span>
                  </button>
                </li>
              ))}
              {o.refundsP > 0 && (
                <li className="flex min-h-[44px] items-center gap-2 border-t border-border">
                  <span aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-good" />
                  <span className="min-w-0 flex-1 truncate text-t14">Refunds</span>
                  <MoneyText p={-o.refundsP} className="text-t14 text-good" />
                  <span className="w-10" />
                </li>
              )}
              {more > 0 && (
                <li>
                  <button type="button" onClick={() => setShowAll((v) => !v)} className="min-h-[44px] text-t13 text-accent">
                    {showAll ? "Show fewer" : `${more} more`}
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}
      </Card>

      {o.paymentTypes.length > 0 && (
        <Card title="Paid with">
          {/* One split bar + a two-column legend (was one full row per type; owner: too big). */}
          <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
            {o.paymentTypes.map((t) => (
              <span key={t.id} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${o.grossP > 0 ? Math.max((t.p / o.grossP) * 100, 1) : 0}%`, background: PAY_COLOR[t.id] }} />
            ))}
          </div>
          <ul className="mt-2 grid grid-cols-2 gap-x-4">
            {o.paymentTypes.map((t) => {
              const pct = o.grossP > 0 ? (t.p / o.grossP) * 100 : 0;
              return (
                <li key={t.id} className="min-w-0">
                  <button type="button" onClick={() => onPaymentType?.(t.id)} aria-label={`${t.label}: ${t.count} payments, ${pct.toFixed(0)}%`} className="flex min-h-[44px] w-full items-center gap-2 text-left">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: PAY_COLOR[t.id] }} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-t12 text-muted">
                        {PAY_SHORT[t.id] ?? t.label} · {pct < 1 && pct > 0 ? "<1" : pct.toFixed(0)}%
                      </span>
                      <MoneyText p={t.p} className="block text-t14" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card
        title="Heatmap"
        reveal
        action={
          heatMonth && (
            <div className="flex items-center gap-1">
              <button type="button" aria-label="Previous month" disabled={heatIdx === 0} onClick={() => setHeatId(months[heatIdx - 1].id)} className="h-11 w-11 rounded-full text-t18 text-muted hover:text-text disabled:opacity-30">
                ‹
              </button>
              <span className="min-w-[88px] text-center text-t13 font-medium" aria-live="polite">
                {heatMonth.label}
              </span>
              <button type="button" aria-label="Next month" disabled={heatIdx >= months.length - 1} onClick={() => setHeatId(months[heatIdx + 1].id)} className="h-11 w-11 rounded-full text-t18 text-muted hover:text-text disabled:opacity-30">
                ›
              </button>
            </div>
          )
        }
      >
        {heatMonth ? (
          <>
            <Heatmap cells={heatCells} label={heatMonth.label} selected={day} onDay={(d) => setDay((x) => (x === d ? null : d))} />
            {day ? (
              <div className="mt-3 border-t border-border pt-2">
                <p className="flex items-center justify-between text-t13">
                  <span className="font-semibold">{shortDate(day)}</span>
                  <MoneyText p={dayRows.reduce((a, t) => a + t.mineP, 0)} className="text-muted" />
                </p>
                {dayRows.length ? (
                  <TxnMiniList rows={dayRows} amount={(t) => t.mineP} onOpen={onOpenTxn} />
                ) : (
                  <p className="py-2 text-t13 text-muted">Nothing spent this day.</p>
                )}
              </div>
            ) : (
              <p className="mt-2 text-center text-t12 text-muted">Tap a day to see what you paid</p>
            )}
          </>
        ) : (
          <p className="text-t13 text-muted">No dated spending yet.</p>
        )}
      </Card>
    </div>
  );
}

function TxnMiniList({ rows, amount, onOpen }: { rows: Txn[]; amount: (t: Txn) => number; onOpen?: (row: number) => void }) {
  return (
    <>
      <ul className="text-t14">
        {rows.slice(0, 8).map((t) => {
          const body = (
            <>
              <span className="min-w-0">
                <span className="block truncate">{t.merchant || "Transaction"}</span>
                <span className="block text-t12 text-muted">
                  {t.date ? shortDate(t.date) : "No date"} · {t.category || "other"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <MoneyText p={amount(t)} />
                {onOpen && <span aria-hidden="true" className="text-muted">›</span>}
              </span>
            </>
          );
          const cls = "flex min-h-[44px] w-full items-center justify-between gap-3 py-1.5 text-left";
          return (
            <li key={t.row} className="border-t border-border first:border-t-0">
              {onOpen ? (
                <button type="button" onClick={() => onOpen(t.row)} className={cx(cls, "active:opacity-70")}>
                  {body}
                </button>
              ) : (
                <div className={cls}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 8 && <p className="pt-1 text-t12 text-muted">and {rows.length - 8} more</p>}
    </>
  );
}

function Tile({ label, value, sub, tone = "default", wide, onClick, children }: { label: string; value: string; sub?: string; tone?: "default" | "accent" | "bad" | "flag"; wide?: boolean; onClick?: () => void; children?: React.ReactNode }) {
  const body = (
    <>
      <span className="flex items-center justify-between text-t12 text-muted">
        {label}
        {onClick && <span aria-hidden="true">›</span>}
      </span>
      <span className={cx("money-hero mt-1 block text-t24 leading-tight", tone === "accent" && "text-accent", tone === "bad" && "text-bad", tone === "flag" && "text-flag")}>{value}</span>
      {sub && <span className="mt-0.5 block truncate text-t12 text-muted">{sub}</span>}
      {children}
    </>
  );
  const cls = cx("surface rounded-[24px] p-4 text-left", wide && "col-span-2");
  return onClick ? (
    <button type="button" onClick={onClick} className={cx(cls, "active:scale-[0.98] transition-transform")}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** One-time, regular and family spends in one calm card with a switch, instead of three stacked lists. */
function SpecialSpends({ o, onOpen }: { o: ReturnType<typeof overview>; onOpen?: (row: number) => void }) {
  const kinds = [
    { id: "one_time", label: "One-time", p: o.oneTimeP, rows: o.oneTime, amount: (t: Txn) => t.mineP, note: "Counts against your total budget, not a category. Left out of your daily average." },
    { id: "regular", label: "Regular", p: o.regularP, rows: o.regular, amount: (t: Txn) => t.mineP, note: "Big spends that keep coming back. In your budget, left out of your daily average." },
    { id: "family", label: "Family", p: o.familyP, rows: o.family, amount: (t: Txn) => t.amountP, note: "Paid for family. Not your spending or budget; balances still include it." },
  ].filter((k) => k.rows.length > 0);
  const [sel, setSel] = useState<string | null>(null);
  if (!kinds.length) return null;
  const k = kinds.find((x) => x.id === sel) ?? kinds[0]!;
  return (
    <Card title="Outside your daily average">
      <div role="tablist" aria-label="Kind" className="grid gap-2" style={{ gridTemplateColumns: `repeat(${kinds.length}, minmax(0, 1fr))` }}>
        {kinds.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={x.id === k.id} onClick={() => setSel(x.id)} className={cx("rounded-[14px] border p-2.5 text-left", x.id === k.id ? "border-accent bg-accent/10" : "border-border")}>
            <span className="block text-t12 text-muted">{x.label}</span>
            <MoneyText p={x.p} className="block text-t15 font-semibold" />
          </button>
        ))}
      </div>
      <p className="mt-3 text-t12 text-muted">{k.note}</p>
      <TxnMiniList rows={k.rows} amount={k.amount} onOpen={onOpen} />
    </Card>
  );
}
