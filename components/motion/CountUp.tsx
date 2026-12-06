"use client";
/** Hero money that counts up on first show and ticks between values on refetch. The accessible value is always final. */
import { useLayoutEffect, useRef } from "react";
import { countUpText, presets } from "@/lib/motion";
import { displayCur, formatMoney } from "@/lib/money";
import { curInfo } from "@/lib/currency";
import { cx } from "@/components/ui/primitives";
import { G, prefersReducedMotion } from "./gsap";

export function HeroMoney({ p, className }: { p: number; className?: string }) {
  const digits = useRef<HTMLSpanElement>(null);
  const prev = useRef<number | null>(null);
  const cur = displayCur(); // a currency switch rewrites the digits too
  useLayoutEffect(() => {
    const el = digits.current;
    if (!el) return;
    const from = prev.current;
    prev.current = p;
    if (prefersReducedMotion() || from === p) {
      el.textContent = countUpText(p, 1);
      return;
    }
    presets.countUp(G, el, p, from ?? 0);
  }, [p, cur]);
  const neg = p < 0;
  return (
    <span className={cx("money", className)} aria-label={formatMoney(p)}>
      <span aria-hidden="true">
        {neg ? "−" : ""}
        <span className="mr-0.5 align-[0.35em] text-[0.5em] font-medium text-muted">{curInfo(displayCur()).symbol.trim()}</span>
        <span ref={digits} data-countup>
          {countUpText(Math.abs(p), 1)}
        </span>
      </span>
    </span>
  );
}
