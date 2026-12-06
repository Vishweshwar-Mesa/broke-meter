"use client";
/** Cell-level diff (row, column, before → after): old muted, new in accent; amber warnings. */
import { useLayoutEffect, useRef } from "react";
import type { ActionResponse } from "@/components/data/useDashboard";
import { G, prefersReducedMotion } from "@/components/motion/gsap";
import { presets } from "@/lib/motion";
import { formatINR, toPaise } from "@/lib/money";
import type { SplitRow } from "@/lib/model";

const COL_NAME: Record<string, string> = { B: "Name", F: "Settled", G: "Balance", K: "Status" };

function show(col: string, v: unknown): string {
  if (col === "F" || col === "G") {
    const p = toPaise(v);
    return Number.isNaN(p) ? String(v ?? "") : formatINR(p);
  }
  const s = String(v ?? "").trim();
  return s === "" ? "(blank)" : s;
}

export function DiffPreview({ plan, rows, footer }: { plan: NonNullable<ActionResponse["plan"]>; rows: SplitRow[]; footer?: string }) {
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const rowNums = [...new Set([...plan.cells.map((c) => c.row), ...plan.verify.map((v) => v.row)])];
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current && !prefersReducedMotion()) presets.diffIn(G, ref.current);
  }, []);
  return (
    <div ref={ref} className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2" aria-label="Changes to the sheet">
        {rowNums.map((r) => {
          const s = byRow.get(r);
          return (
            <li key={r} data-diff-row className="rounded-[12px] border border-border bg-card p-3">
              <p className="text-t12 text-muted">
                Splits row {r}
                {s ? ` · ${s.name || "Unnamed"} · ${s.description}` : ""}
              </p>
              <dl className="mt-2 flex flex-col gap-1.5">
                {plan.cells
                  .filter((c) => c.row === r)
                  .map((c) => (
                    <div key={c.col} className="flex items-baseline justify-between gap-3 text-t14">
                      <dt className="text-muted">
                        {COL_NAME[c.col] ?? c.col} <span className="text-t11">({c.col})</span>
                      </dt>
                      <dd className="money text-right">
                        <span className="text-muted line-through">{show(c.col, c.before)}</span>
                        <span aria-hidden="true" className="mx-1.5 text-muted">→</span>
                        <span className="sr-only">changes to</span>
                        <span className="font-medium text-accent">{show(c.col, c.after)}</span>
                      </dd>
                    </div>
                  ))}
                {plan.verify
                  .filter((v) => v.row === r)
                  .map((v) => (
                    <div key={v.col} className="flex items-baseline justify-between gap-3 text-t13 text-muted">
                      <dt>{COL_NAME[v.col] ?? v.col} (formula, not written)</dt>
                      <dd className="money">will read {formatINR(Math.round(v.expect * 100))}</dd>
                    </div>
                  ))}
              </dl>
            </li>
          );
        })}
      </ul>
      {plan.warnings.map((w) => (
        <p key={w.code} role="alert" className="rounded-[12px] border border-flag/50 bg-flag/10 p-3 text-t13 text-flag">
          {w.message}
        </p>
      ))}
      {footer && <p className="text-t13 text-muted">{footer}</p>}
    </div>
  );
}
