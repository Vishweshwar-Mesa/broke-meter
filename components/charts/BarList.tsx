"use client";
/** Horizontal bar list (top restaurants, platforms). Bars carry data-bar for the step-5b grow-in. */
import type { ReactNode } from "react";

export function BarList({ items, ariaLabel }: { items: Array<{ key: string; label: ReactNode; value: number; display: ReactNode; muted?: boolean }>; ariaLabel: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={ariaLabel} className="flex flex-col gap-3">
      {items.map((i) => (
        <li key={i.key} data-flip-id={i.key}>
          <div className="flex items-baseline justify-between gap-3 text-t14">
            <span className={i.muted ? "truncate text-muted" : "truncate"}>{i.label}</span>
            <span className="money shrink-0 text-right">{i.display}</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
            <div data-bar className="h-full origin-left rounded-full bg-accent" style={{ width: `${(i.value / max) * 100}%`, opacity: i.muted ? 0.5 : 1 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
