"use client";
/** Category donut (SVG). Segments carry data-segment for the step-5b draw-in. Legend lives beside it. */
import { categoryColorKey } from "@/lib/categories";
import { formatMoney } from "@/lib/money";

export function Donut({ slices, totalP, size = 148 }: { slices: Array<{ category: string; p: number }>; totalP: number; size?: number }) {
  const r = 52, c = 2 * Math.PI * r, gap = slices.length > 1 ? 2 : 0;
  let offset = 0;
  const label = `Spend by category: ${slices.map((s) => `${s.category} ${formatMoney(s.p)}`).join(", ")}`;
  return (
    <svg viewBox="0 0 128 128" width={size} height={size} role="img" aria-label={label} className="shrink-0 -rotate-90">
      <circle cx="64" cy="64" r={r} fill="none" stroke="var(--raised)" strokeWidth="16" />
      {totalP > 0 &&
        slices.map((s) => {
          const len = (s.p / totalP) * c;
          const key = categoryColorKey(s.category);
          const el = (
            <circle
              key={s.category}
              data-segment
              cx="64"
              cy="64"
              r={r}
              fill="none"
              stroke={key ? `var(--cat-${key})` : "var(--muted)"}
              strokeWidth="16"
              style={{ strokeDasharray: `${Math.max(0, len - gap)} ${c}`, strokeDashoffset: -offset }}
            />
          );
          offset += len;
          return el;
        })}
    </svg>
  );
}
