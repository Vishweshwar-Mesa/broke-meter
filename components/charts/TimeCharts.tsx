"use client";
/** Recharts wrappers: daily spend line and weekly spend bars with an orders line. Value lists for screen readers. */
import { Area, AreaChart, Bar, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { shortDate } from "@/lib/dates";
import { compactRupees, formatMoney } from "@/lib/money";

const axis = { stroke: "var(--muted)", fontSize: 11, tickLine: false, axisLine: false } as const;
const tooltipStyle = { background: "var(--raised)", border: "1px solid var(--border)", borderRadius: 12, color: "var(--text)", fontSize: 13 };
const compact = compactRupees;

export function DailyChart({ daily }: { daily: Array<{ date: string; p: number }> }) {
  const data = daily.map((d) => ({ x: shortDate(d.date), v: d.p }));
  return (
    <figure>
      <div className="h-40" role="img" aria-label={`Daily spend over ${daily.length} days`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="dailyFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.35} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <XAxis dataKey="x" {...axis} interval="preserveStartEnd" minTickGap={24} />
            <YAxis {...axis} tickFormatter={compact} width={36} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => [formatMoney(Number(v)), "Spent"]} cursor={{ stroke: "var(--border)" }} />
            <Area type="monotone" dataKey="v" stroke="var(--accent)" strokeWidth={1.75} fill="url(#dailyFill)" isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <ValueList items={daily.map((d) => `${shortDate(d.date)}: ${formatMoney(d.p)}`)} />
    </figure>
  );
}

export function WeeklyChart({ weeks }: { weeks: Array<{ start: string; end: string; p: number; orders: number; partial: boolean }> }) {
  const data = weeks.map((w) => ({ x: shortDate(w.start) + (w.partial ? "*" : ""), v: w.p, o: w.orders }));
  return (
    <figure>
      <div className="h-44" role="img" aria-label="Weekly spend with transaction count">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <XAxis dataKey="x" {...axis} />
            <YAxis yAxisId="p" {...axis} tickFormatter={compact} width={36} />
            <YAxis yAxisId="o" orientation="right" {...axis} allowDecimals={false} width={24} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v, n) => (n === "v" ? [formatMoney(Number(v)), "Spend"] : [String(v), "Transactions"])} cursor={{ fill: "var(--raised)" }} />
            <Bar yAxisId="p" dataKey="v" fill="var(--cat-food-delivery)" radius={[6, 6, 0, 0]} isAnimationActive={false} />
            <Line yAxisId="o" dataKey="o" stroke="var(--text)" strokeWidth={1.5} dot={{ r: 2.5 }} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="mt-1 text-t12 text-muted">Bars: spend · Line: transactions · * partial week (fewer days, so naturally lower)</figcaption>
      <ValueList items={weeks.map((w) => `Week of ${shortDate(w.start)}${w.partial ? " (partial)" : ""}: ${formatMoney(w.p)}, ${w.orders} transactions`)} />
    </figure>
  );
}

function ValueList({ items }: { items: string[] }) {
  return (
    <ul className="sr-only">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  );
}

/** 24 hourly bars (IST) from verified time tokens only. */
export function HourlyChart({ hourly }: { hourly: Array<{ p: number; count: number }> }) {
  const data = hourly.map((h, i) => ({ x: String(i).padStart(2, "0"), v: h.p, c: h.count }));
  return (
    <figure>
      <div className="h-36" role="img" aria-label="Spend by hour of day, verified times only">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <XAxis dataKey="x" {...axis} interval={2} />
            <YAxis {...axis} tickFormatter={compact} width={36} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={(l) => `${l}:00–${l}:59 IST`} formatter={(v, n, item) => [`${formatMoney(Number(v))} · ${(item?.payload as { c: number }).c} expenses`, "Spend"]} cursor={{ fill: "var(--raised)" }} />
            <Bar dataKey="v" fill="var(--accent)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ValueList items={hourly.flatMap((h, i) => (h.count ? [`${i}:00: ${formatMoney(h.p)}, ${h.count} expenses`] : []))} />
    </figure>
  );
}
