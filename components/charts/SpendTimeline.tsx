"use client";
/**
 * Spending timeline (owner, 17 Nov: "it looks like a stock market — click and go into the timeline").
 * Opens from the Overview sparkline. Stock-app style: range chips (1M · 3M · 6M · 1Y), a large area chart
 * that draws itself in, drag/hover to scrub (the headline shows that point), tap to pin a point and list its
 * expenses. Same counted spending as everywhere (my share, excluded rows left out; refunds not subtracted
 * per day). Pure SVG, no chart library.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { everyday } from "@/lib/spendTags";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { CategoryDot, MoneyText, cx } from "@/components/ui/primitives";
import { addDays, dateRange, diffDays, shortDate, type ISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { Model, Txn } from "@/lib/model";
import { prefersReducedMotion } from "@/components/motion/gsap";

type Range = "1M" | "3M" | "6M" | "1Y";
const RANGES: Array<{ id: Range; days: number; label: string }> = [
  { id: "1M", days: 30, label: "last 30 days" },
  { id: "3M", days: 91, label: "last 3 months" },
  { id: "6M", days: 182, label: "last 6 months" },
  { id: "1Y", days: 364, label: "last 12 months" },
];
type Point = { start: ISODate; end: ISODate; p: number; txns: Txn[] };

/** Buckets: one per day up to 3 months, one per week beyond (so the line stays readable). */
export function timelinePoints(model: Model, today: ISODate, days: number): Point[] {
  const from = addDays(today, -(days - 1));
  const step = days > 100 ? 7 : 1;
  const counted = model.txns.filter((t) => !t.excluded && everyday(t) && t.date && t.date >= from && t.date <= today && t.mineP > 0); // one-time spends stay out of the trend
  const out: Point[] = [];
  const all = dateRange(from, today);
  for (let i = 0; i < all.length; i += step) {
    const start = all[i]!;
    const end = all[Math.min(i + step - 1, all.length - 1)]!;
    const txns = counted.filter((t) => t.date! >= start && t.date! <= end).sort((a, b) => b.mineP - a.mineP);
    out.push({ start, end, p: txns.reduce((s, t) => s + t.mineP, 0), txns });
  }
  return out;
}

const W = 340;
const H = 170;
const PAD_T = 12;
const PAD_B = 6;

export function SpendTimeline({ open, onClose, model, today }: { open: boolean; onClose: () => void; model: Model; today: ISODate }) {
  const [range, setRange] = useState<Range>("1M");
  const r = RANGES.find((x) => x.id === range)!;
  const pts = useMemo(() => timelinePoints(model, today, r.days), [model, today, r.days]);
  const prevTotal = useMemo(() => timelinePoints(model, addDays(today, -r.days), r.days).reduce((s, x) => s + x.p, 0), [model, today, r.days]);
  const total = pts.reduce((s, x) => s + x.p, 0);
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const line = useRef<SVGPathElement>(null);

  useEffect(() => {
    setHover(null);
    setPinned(null);
  }, [range]);

  const max = Math.max(1, ...pts.map((x) => x.p));
  const xy = (i: number, p: number) => [pts.length > 1 ? (i / (pts.length - 1)) * W : W / 2, PAD_T + (1 - p / max) * (H - PAD_T - PAD_B)] as const;
  const path = pts.map((x, i) => `${i ? "L" : "M"}${xy(i, x.p).map((n) => n.toFixed(1)).join(",")}`).join(" ");
  const area = pts.length ? `${path} L${W},${H} L0,${H} Z` : "";

  // Draw the line in each time it opens or the range changes (skipped with reduced motion).
  useEffect(() => {
    const el = line.current;
    if (!open || !el || prefersReducedMotion()) return;
    const len = el.getTotalLength();
    el.style.transition = "none";
    el.style.strokeDasharray = `${len}`;
    el.style.strokeDashoffset = `${len}`;
    requestAnimationFrame(() => {
      el.style.transition = "stroke-dashoffset 700ms cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.strokeDashoffset = "0";
    });
  }, [open, path]);

  const idxAt = (clientX: number) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || !pts.length) return null;
    const f = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return Math.round(f * (pts.length - 1));
  };
  const active = hover ?? pinned;
  const shown = active !== null ? pts[active] : null;
  const label = (x: Point) => (x.start === x.end ? shortDate(x.start) : `${shortDate(x.start)} – ${shortDate(x.end)}`);
  const change = prevTotal > 0 ? ((total - prevTotal) / prevTotal) * 100 : null;
  const step = pts.length > 1 ? diffDays(pts[0]!.start, pts[1]!.start) : 1;

  return (
    <BottomSheet open={open} onClose={onClose} title="Spending timeline">
      <div className="flex flex-col gap-3">
        <div aria-live="polite">
          <p className="text-t12 text-muted">{shown ? `${label(shown)}${step > 1 ? " (week)" : ""}` : `Spent · ${r.label}`}</p>
          <MoneyText p={shown ? shown.p : total} className="money-hero block text-t36 font-semibold leading-[40px]" />
          {!shown && change !== null && (
            <p className={cx("text-t13", change > 0 ? "text-bad" : "text-good")}>
              {change > 0 ? "↑" : "↓"} {Math.abs(change).toFixed(0)}% vs the {r.days} days before ({formatMoney(prevTotal)})
            </p>
          )}
          {shown && <p className="text-t13 text-muted">{shown.txns.length} expense{shown.txns.length === 1 ? "" : "s"}</p>}
        </div>

        <div className="relative">
          <svg
            ref={svg}
            viewBox={`0 0 ${W} ${H}`}
            className="h-44 w-full touch-none select-none overflow-visible"
            role="img"
            aria-label={`Spending over the ${r.label}: ${formatMoney(total)}. Drag to see each ${step > 1 ? "week" : "day"}.`}
            onPointerMove={(e) => setHover(idxAt(e.clientX))}
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture?.(e.pointerId);
              setHover(idxAt(e.clientX));
            }}
            onPointerUp={(e) => {
              setPinned(idxAt(e.clientX));
              setHover(null);
            }}
            onPointerLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient id="tlFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.3} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <line x1="0" x2={W} y1={H - PAD_B} y2={H - PAD_B} stroke="var(--border)" />
            {area && <path d={area} fill="url(#tlFill)" />}
            {path && <path ref={line} d={path} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
            {active !== null && pts[active] && (
              <g pointerEvents="none">
                <line x1={xy(active, 0)[0]} x2={xy(active, 0)[0]} y1={0} y2={H} stroke="var(--muted)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
                <circle cx={xy(active, pts[active].p)[0]} cy={xy(active, pts[active].p)[1]} r={4.5} fill="var(--accent)" stroke="var(--canvas)" strokeWidth={2} />
              </g>
            )}
          </svg>
          <div className="mt-1 flex justify-between text-t11 text-muted">
            <span>{pts[0] ? shortDate(pts[0].start) : ""}</span>
            <span>Highest {formatMoney(max)}</span>
            <span>Today</span>
          </div>
        </div>

        <div role="tablist" aria-label="Range" className="grid grid-cols-4 gap-1 rounded-[12px] border border-border bg-card p-1">
          {RANGES.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={range === x.id} onClick={() => setRange(x.id)} className={cx("min-h-[40px] rounded-[9px] text-t13 font-semibold", range === x.id ? "bg-raised text-text" : "text-muted")}>
              {x.id}
            </button>
          ))}
        </div>

        {pinned !== null && pts[pinned] ? (
          <section>
            <p className="label mb-1">
              {label(pts[pinned])} · <MoneyText p={pts[pinned].p} />
            </p>
            {pts[pinned].txns.length ? (
              <ul>
                {pts[pinned].txns.map((t) => (
                  <li key={t.row} className="flex min-h-[44px] items-center gap-3 border-t border-border py-1.5 first:border-t-0">
                    <CategoryDot category={t.category} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-t14">{t.merchant || "Expense"}</span>
                      <span className="block text-t12 text-muted">
                        {t.date && step > 1 ? `${shortDate(t.date)} · ` : ""}
                        {t.category}
                      </span>
                    </span>
                    <MoneyText p={t.mineP} className="shrink-0 text-t14" />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-t13 text-muted">No spending on this {step > 1 ? "week" : "day"}.</p>
            )}
          </section>
        ) : (
          <p className="text-t12 text-muted">Drag across the chart to see each {step > 1 ? "week" : "day"}; let go to list its expenses.</p>
        )}
      </div>
    </BottomSheet>
  );
}
