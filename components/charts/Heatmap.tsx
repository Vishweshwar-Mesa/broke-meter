"use client";
/** Daily spend heatmap for one month: Mon–Sun columns, date number in each cell, 5-step intensity (0–4). */
import type { HeatCell } from "@/lib/aggregations";
import { shortDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";

const MIX = ["", "25%", "45%", "70%", "100%"];
const DAYS = ["M", "T", "W", "T", "F", "S", "S"];

/** With `onDay`, each day of the period is a button (tap to see that day's payments). */
export function Heatmap({ cells, label, selected, onDay }: { cells: HeatCell[]; label: string; selected?: string | null; onDay?: (date: string) => void }) {
  return (
    <div className="mx-auto max-w-[360px]">
      <div className="grid grid-cols-7 gap-1.5" role={onDay ? "group" : "img"} aria-label={`Daily spend heatmap for ${label}${onDay ? "; tap a day for its payments" : "; the list below has each day's amount"}`}>
        {DAYS.map((d, i) => (
          <span key={i} aria-hidden="true" className="text-center text-t11 text-muted">
            {d}
          </span>
        ))}
        {cells.map((c) => {
          const day = Number(c.date.slice(8));
          const inMonth = c.inPeriod || c.date.slice(0, 7) === cells.find((x) => x.inPeriod)?.date.slice(0, 7);
          return (
            <Cell
              key={c.date}
              onClick={onDay && c.inPeriod ? () => onDay(c.date) : undefined}
              aria-label={onDay && c.inPeriod ? `${shortDate(c.date)}: ${formatMoney(c.p)}` : undefined}
              aria-pressed={onDay && c.inPeriod ? selected === c.date : undefined}
              data-heat-cell
              title={c.inPeriod ? `${shortDate(c.date)}: ${formatMoney(c.p)}` : undefined}
              className={`flex aspect-square items-center justify-center rounded-[6px] text-t11 font-medium tabular-nums transition-transform ${onDay && c.inPeriod ? "active:scale-90" : ""} ${selected === c.date ? "ring-2 ring-text ring-offset-1 ring-offset-card" : ""}`}
              style={{
                background: !c.inPeriod ? "transparent" : c.level === 0 ? "var(--raised)" : `color-mix(in oklab, var(--accent) ${MIX[c.level]}, var(--raised))`,
                border: c.inPeriod ? undefined : "1px dashed var(--border)",
                color: c.level >= 3 ? "var(--canvas)" : "var(--muted)",
                opacity: c.inPeriod ? 1 : inMonth ? 0.6 : 0.25,
              }}
            >
              {inMonth || c.inPeriod ? day : ""}
            </Cell>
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

/** A day cell: a button when it can be tapped, otherwise a plain span. */
function Cell({ onClick, children, ...rest }: React.HTMLAttributes<HTMLElement> & { onClick?: () => void; "aria-pressed"?: boolean }) {
  return onClick ? (
    <button type="button" onClick={onClick} {...rest}>
      {children}
    </button>
  ) : (
    <span {...rest}>{children}</span>
  );
}
