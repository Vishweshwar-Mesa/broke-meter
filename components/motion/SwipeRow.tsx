"use client";
/**
 * Swipe a Splits row: right reveals "Mark paid", left reveals "Name". Releasing past the threshold (or
 * a fast flick) only OPENS the normal confirm sheet; nothing is written here. Off when writes are off.
 * The visible pill and name buttons stay the primary, keyboard-accessible path.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { SWIPE, presets, swipeOutcome } from "@/lib/motion";
import { cx } from "@/components/ui/primitives";
import { G, loadPlugins, prefersReducedMotion } from "./gsap";

type DraggableT = { create: (t: Element, v: Record<string, unknown>) => Array<{ kill: () => void }> };
type InertiaT = { track: (t: Element, p: string) => void; untrack: (t: Element) => void; getVelocity: (t: Element, p: string) => number };

export function SwipeRow({ enabled, onPay, onName, row, className, children }: { enabled: boolean; onPay: () => void; onName: () => void; row: number; className?: string; children: ReactNode }) {
  const wrap = useRef<HTMLLIElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const payHint = useRef<HTMLSpanElement>(null);
  const nameHint = useRef<HTMLSpanElement>(null);
  const cb = useRef({ onPay, onName });
  cb.current = { onPay, onName };

  useEffect(() => {
    if (!enabled) return;
    let kill: (() => void) | null = null;
    let cancelled = false;
    void loadPlugins("Draggable", "InertiaPlugin").then(([D, I]) => {
      const el = content.current, w = wrap.current;
      if (cancelled || !el || !w) return;
      const Inertia = I as InertiaT;
      Inertia.track(el, "x");
      const max = () => w.offsetWidth * (SWIPE.threshold + 0.1);
      const [d] = (D as DraggableT).create(el, {
        type: "x",
        lockAxis: true,
        dragClickables: true, // a swipe may start on the name button or pill; a tap still clicks
        minimumMovement: 8,
        allowNativeTouchScrolling: true,
        bounds: { minX: -max(), maxX: max() },
        edgeResistance: 0.85,
        onDrag(this: { x: number }) {
          const t = Math.min(1, Math.abs(this.x) / (w.offsetWidth * SWIPE.threshold));
          if (payHint.current) payHint.current.style.opacity = this.x > 0 ? String(t) : "0";
          if (nameHint.current) nameHint.current.style.opacity = this.x < 0 ? String(t) : "0";
        },
        onRelease(this: { x: number }) {
          const outcome = swipeOutcome(this.x, Inertia.getVelocity(el, "x"), w.offsetWidth);
          if (prefersReducedMotion()) G.set(el, { x: 0 });
          else presets.springBack(G, el, "x");
          if (payHint.current) payHint.current.style.opacity = "0";
          if (nameHint.current) nameHint.current.style.opacity = "0";
          if (outcome === "pay") cb.current.onPay();
          if (outcome === "name") cb.current.onName();
        },
      });
      kill = () => {
        d.kill();
        Inertia.untrack(el);
      };
    });
    return () => {
      cancelled = true;
      kill?.();
    };
  }, [enabled]);

  return (
    <li ref={wrap} data-split-row={row} className={cx("relative overflow-hidden", className)}>
      {enabled && (
        <div aria-hidden="true" className="absolute inset-0 flex items-center justify-between px-2 text-t13 font-semibold">
          <span ref={payHint} className="rounded-[10px] bg-accent px-3 py-2 text-canvas opacity-0">Mark paid</span>
          <span ref={nameHint} className="rounded-[10px] bg-flag px-3 py-2 text-canvas opacity-0">Name</span>
        </div>
      )}
      <div ref={content} className="relative bg-card">
        {children}
      </div>
    </li>
  );
}
