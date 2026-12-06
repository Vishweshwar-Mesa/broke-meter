"use client";
/**
 * Trends: when I spend — daily totals, weekday comparison, ISO weeks, and hour / part of day from verified
 * time tokens only (lib/timeAnalysis). Category and time-kind filters; coverage follows the filters.
 * Totals reuse the dashboard's counted rows, so they match Overview / Categories.
 */
import { useMemo, useState } from "react";
import { BarList } from "@/components/charts/BarList";
import { DailyChart, HourlyChart } from "@/components/charts/LazyCharts";
import { Badge, Card, MoneyText, SegmentedControl, cx } from "@/components/ui/primitives";
import { categoryOptions, type Period } from "@/lib/aggregations";
import { shortDate, type ISODate } from "@/lib/dates";
import type { Model } from "@/lib/model";
import { formatMoney } from "@/lib/money";
import { MIN_TIMED_FOR_TREND, TIME_KINDS, TIME_KIND_LABEL, timeAnalysis, type TimeKind } from "@/lib/timeAnalysis";

const pct = (x: number) => `${x < 10 && x > 0 ? x.toFixed(1) : Math.round(x)}%`;

function CoverageBar({ label, part, whole, display }: { label: string; part: number; whole: number; display: string }) {
  const w = whole > 0 ? (part / whole) * 100 : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-t13">
        <span className="text-muted">{label}</span>
        <span className="money">{display}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
        <div className="h-full rounded-full bg-accent" style={{ width: `${w}%` }} />
      </div>
    </div>
  );
}

export function TrendsView({ model, period, today }: { model: Model; period: Period; today: ISODate }) {
  const [category, setCategory] = useState<string | null>(null);
  const [kind, setKind] = useState<TimeKind | "all">("all");
  const [showSparse, setShowSparse] = useState(false);
  const options = useMemo(() => categoryOptions(model, period), [model, period]);
  const cat = category && options.some((o) => o.id === category) ? category : null;
  const a = useMemo(() => timeAnalysis(model, period, today, { category: cat, kind }), [model, period, today, cat, kind]);
  const cov = a.coverage;
  const maxWeekday = Math.max(1, ...a.weekdays.map((w) => w.avgPerDayP));

  return (
    <div className="flex flex-col gap-3" data-view="trends">
      <section className="rounded-[22px] surface p-4">
        <label htmlFor="trend-category" className="label">
          Spending
        </label>
        <select
          id="trend-category"
          value={cat ?? ""}
          onChange={(e) => setCategory(e.target.value || null)}
          className="mt-2 min-h-[44px] w-full rounded-[12px] border border-border bg-raised px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <option value="">All counted spending</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label} · {formatMoney(o.p)}
            </option>
          ))}
        </select>
        <div className="mt-4">
          <MoneyText p={a.netP} hero className="block text-t36 font-semibold leading-[40px]" />
          <p className="mt-1 text-t12 text-muted">
            {a.refundsP !== null ? (
              <>
                <MoneyText p={a.grossP} /> spent − <MoneyText p={a.refundsP} /> refunds · same as Overview
              </>
            ) : (
              <>{a.coverage.totalCount} expenses · same as Categories (refunds aren&apos;t split by category)</>
            )}
          </p>
        </div>
      </section>

      <Card title="Time of day">
        <SegmentedControl
          label="Kind of time"
          value={kind}
          onChange={setKind}
          options={[{ value: "all", label: "All" }, ...TIME_KINDS.map((k) => ({ value: k, label: k === "trip-start" ? "Trip" : TIME_KIND_LABEL[k].split(" ")[0] }))]}
        />
        <p className="mt-2 text-t12 text-muted">
          Only verified times are used: when an order was placed, a payment went through, or a trip started (IST), or the time you entered. Delivery times are never used.
        </p>

        {a.sparse && (
          <p className="mt-3 rounded-[12px] border border-flag/40 bg-flag/10 p-3 text-t13 text-flag">
            Not enough data yet: only {cov.timedCount} of {cov.totalCount} expenses ({pct(cov.amountPct)} of spend) have a verified time. The charts appear once about {MIN_TIMED_FOR_TREND} timed expenses cover most of your spend.
          </p>
        )}

        <h3 className="label mb-2 mt-4">Coverage</h3>
        <div className="flex flex-col gap-3">
          <CoverageBar label="Expenses with a verified time" part={cov.timedCount} whole={cov.totalCount} display={`${cov.timedCount} of ${cov.totalCount} · ${pct(cov.countPct)}`} />
          <CoverageBar label="Spend with a verified time" part={cov.timedP} whole={cov.totalP} display={`${formatMoney(cov.timedP)} of ${formatMoney(cov.totalP)} · ${pct(cov.amountPct)}`} />
        </div>

        {a.sparse && !showSparse ? (
          <button type="button" onClick={() => setShowSparse(true)} className="mt-3 min-h-[40px] text-left text-t13 text-muted underline-offset-2 active:underline">
            Show the charts anyway ({cov.timedCount} timed {cov.timedCount === 1 ? "expense" : "expenses"})
          </button>
        ) : (
        <>
        <h3 className="label mb-2 mt-4">Part of day</h3>
        <BarList
          ariaLabel="Spend by part of day"
          items={[
            ...a.dayparts.map((d) => ({
              key: d.id,
              label: (
                <>
                  {d.label} <span className="text-t12 text-muted">{d.range}</span>
                </>
              ),
              value: d.p,
              display: (
                <>
                  {formatMoney(d.p)} <span className="text-t12 text-muted">· {d.count}</span>
                </>
              ),
            })),
            ...(a.otherKind.count
              ? [{ key: "other", label: "Other kinds of time", value: a.otherKind.p, muted: true, display: <>{formatMoney(a.otherKind.p)} <span className="text-t12 text-muted">· {a.otherKind.count}</span></> }]
              : []),
            {
              key: "unknown",
              label: "Time unknown",
              value: a.unknown.p,
              muted: true,
              display: (
                <>
                  {formatMoney(a.unknown.p)} <span className="text-t12 text-muted">· {a.unknown.count}</span>
                </>
              ),
            },
          ]}
        />
        <p className="mt-2 text-t12 text-muted">Night runs to 00:59 and Midnight is 01:00–05:59; an expense after 00:00 stays on its own date.</p>

        <h3 className="label mb-1 mt-4">By hour (IST)</h3>
        <HourlyChart hourly={a.hourly} />

        {a.timedRows.length > 0 && (
          <>
            <h3 className="label mb-1 mt-4">Timed expenses</h3>
            <ul>
              {a.timedRows.slice(0, 30).map((r) => (
                <li key={r.row} className="flex items-center justify-between gap-3 border-t border-border py-2 text-t14 first:border-t-0">
                  <span className="min-w-0">
                    <span className="block truncate">{r.merchant || "Expense"}</span>
                    <span className="block text-t12 text-muted">
                      {shortDate(r.date)} · {r.hhmm} · {TIME_KIND_LABEL[r.kind].toLowerCase()}
                    </span>
                  </span>
                  <MoneyText p={r.p} className="shrink-0" />
                </li>
              ))}
            </ul>
          </>
        )}
        </>
        )}

        <ul className="mt-3 flex flex-col gap-1 text-t12 text-muted">
          {(a.unknown.malformed > 0 || a.unknown.conflict > 0) && (
            <li>
              {a.unknown.malformed > 0 && `${a.unknown.malformed} with a badly formatted time tag`}
              {a.unknown.malformed > 0 && a.unknown.conflict > 0 && " · "}
              {a.unknown.conflict > 0 && `${a.unknown.conflict} with more than one time tag`} (counted as time unknown).
            </li>
          )}
          {a.excludedTimed > 0 && <li>{a.excludedTimed} timed {a.excludedTimed === 1 ? "expense is" : "expenses are"} transfers between your own accounts and not counted.</li>}
        </ul>
      </Card>

      {(a.attributionPending.count > 0 || a.missingInr.length > 0) && (
        <Card title="Needs attention">
          <ul className="flex flex-col gap-2 text-t13">
            {a.attributionPending.count > 0 && (
              <li className="flex items-start justify-between gap-3">
                <span>
                  <Badge tone="flag">Attribution pending</Badge>
                  <span className="ml-2 text-muted">
                    {a.attributionPending.count} {a.attributionPending.count === 1 ? "expense" : "expenses"} not yet confirmed as yours; counted, as on Overview.
                  </span>
                </span>
                <MoneyText p={a.attributionPending.p} className="shrink-0" />
              </li>
            )}
            {a.missingInr.map((m) => (
              <li key={m.row} className="flex items-start justify-between gap-3">
                <span>
                  <Badge tone="flag">No INR amount</Badge>
                  <span className="ml-2 text-muted">
                    {m.merchant || "Expense"}
                    {m.date ? ` · ${shortDate(m.date)}` : ""}: not in any total until the rupee amount is recorded.
                  </span>
                </span>
                <span className="money shrink-0 text-muted">{m.amount}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Weekdays">
        <p className="mb-3 text-t12 text-muted">Average per day, so a weekday that came up more often doesn&apos;t look bigger.</p>
        <ul className="flex flex-col gap-2.5">
          {a.weekdays.map((w) => (
            <li key={w.label}>
              <div className="flex items-baseline justify-between gap-3 text-t14">
                <span>{w.label}</span>
                <span className="money">
                  {formatMoney(w.avgPerDayP)}
                  <span className="text-t12 text-muted">
                    {" "}
                    /day · {formatMoney(w.p)} over {w.days} {w.days === 1 ? "day" : "days"}
                  </span>
                </span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
                <div className="h-full rounded-full bg-accent" style={{ width: `${(w.avgPerDayP / maxWeekday) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Weeks (Monday to Sunday)">
        <ul>
          {a.weeks.map((w) => (
            <li key={w.key} className="flex items-center justify-between gap-3 border-t border-border py-2 text-t14 first:border-t-0">
              <span className="min-w-0">
                <span className="block">
                  Week of {shortDate(w.start)}
                  {w.partial && <span className="ml-2 text-t12 text-muted">partial week</span>}
                </span>
                <span className="block text-t12 text-muted">
                  {shortDate(w.start)}–{shortDate(w.end)} · {w.count} {w.count === 1 ? "expense" : "expenses"}
                </span>
              </span>
              <MoneyText p={w.p} className={cx("shrink-0", w.partial && "text-muted")} />
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Daily">
        <DailyChart daily={a.daily} />
      </Card>
    </div>
  );
}
