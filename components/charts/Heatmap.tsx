"use client";
/** Daily spend heatmap for one month: Mon–Sun columns, date number in each cell, 5-step intensity (0–4). */
import type { HeatCell } from "@/lib/aggregations";
import { shortDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";

const MIX = ["", "25%", "45%", "70%", "100%"];
const DAYS = ["M", "T", "W", "T", "F", "S", "S"];

export function Heatmap({ cells, label }: { cells: HeatCell[]; label: string }) {
  return (
    <div className="mx-auto max-w-[360px]">
      <div className="grid grid-cols-7 gap-1.5" role="img" aria-label={`Daily spend heatmap for ${label}; the list below has each day's amount`}>
        {DAYS.map((d, i) => (
          <span key={i} aria-hidden="true" className="text-center text-t11 text-muted">
            {d}
          </span>
        ))}
        {cells.map((c) => {
          const day = Number(c.date.slice(8));
          const inMonth = c.inPeriod || c.date.slice(0, 7) === cells.find((x) => x.inPeriod)?.date.slice(0, 7);
          return (
            <span
              key={c.date}
              data-heat-cell
              title={c.inPeriod ? `${shortDate(c.date)}: ${formatMoney(c.p)}` : undefined}
              className="flex aspect-square items-center justify-center rounded-[6px] text-t11 font-medium tabular-nums"
              style={{
                background: !c.inPeriod ? "transparent" : c.level === 0 ? "var(--raised)" : `color-mix(in oklab, var(--accent) ${MIX[c.level]}, var(--raised))`,
                border: c.inPeriod ? undefined : "1px dashed var(--border)",
                color: c.level >= 3 ? "var(--canvas)" : "var(--muted)",
                opacity: c.inPeriod ? 1 : inMonth ? 0.6 : 0.25,
              }}
            >
              {inMonth || c.inPeriod ? day : ""}
            </span>
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-end gap-1 text-t11 text-muted" aria-hidden="true">
        <span className="mr-auto">Same scale for every month</span>
        Less
        {[0, 1, 2, 3, 4].map((l) => (
          <span key={l} className="h-3 w-3 rounded-[3px]" style={{ background: l === 0 ? "var(--raised)" : `color-mix(in oklab, var(--accent) ${MIX[l]}, var(--raised))` }} />
        ))}
        More
      </div>
      <ul className="sr-only">
        {cells.filter((c) => c.inPeriod).map((c) => (
          <li key={c.date}>
            {shortDate(c.date)}: {formatMoney(c.p)}
          </li>
        ))}
      </ul>
    </div>
  );
}
