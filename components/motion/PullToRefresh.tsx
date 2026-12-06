"use client";
/**
 * Pull-to-refresh from anywhere on the page (owner, 19 Nov: "it's not refreshing"). Home Screen apps on iPhone
 * have no browser pull-to-refresh, and the old version only listened on the header (whose title is a button,
 * which cancelled the pull). Now: at the top of the page, pull down anywhere and let go past the threshold.
 * Passive touch listeners only, so scrolling, taps, selects and swipes are never blocked. Ignored while a
 * sheet or the menu is open, or when the pull starts in a form field.
 */
import { useEffect, useRef } from "react";
import { pullState, presets } from "@/lib/motion";
import { G, prefersReducedMotion } from "./gsap";

/**
 * Only an OPEN sheet or menu blocks the pull. The side menu stays in the page when closed (it slides), marked
 * aria-hidden; counting it as open is what broke pull-to-refresh on every screen (owner, 7 Dec).
 */
export function anOpenDialog(root: ParentNode = document): boolean {
  return [...root.querySelectorAll("[role=dialog]")].some((d) => !d.closest("[aria-hidden=true], [inert]"));
}

export function PullToRefresh({ onRefresh }: { onRefresh: () => void }) {
  const indicator = useRef<HTMLDivElement>(null);
  const spinner = useRef<SVGSVGElement>(null);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    let startY: number | null = null;
    let startX = 0;
    let dy = 0;
    const show = (d: number) => {
      const s = pullState(d);
      if (indicator.current) G.set(indicator.current, { y: s.distance, opacity: s.progress });
      if (spinner.current) G.set(spinner.current, { rotate: s.rotate });
      return s;
    };
    const reset = () => {
      if (!indicator.current) return;
      if (prefersReducedMotion()) G.set(indicator.current, { y: 0, opacity: 0 });
      else {
        presets.springBack(G, indicator.current, "y");
        G.to(indicator.current, { opacity: 0, duration: 0.3 });
      }
    };
    const onStart = (e: TouchEvent) => {
      const t = e.target as Element | null;
      if (e.touches.length !== 1 || window.scrollY > 2 || anOpenDialog() || t?.closest?.("input, select, textarea, [role=switch], [data-no-pull]")) {
        startY = null;
        return;
      }
      startY = e.touches[0]!.clientY;
      startX = e.touches[0]!.clientX;
      dy = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      const x = e.touches[0]!;
      dy = x.clientY - startY;
      // A sideways swipe (row actions, charts) or scrolling down isn't a pull.
      if (Math.abs(x.clientX - startX) > Math.abs(dy) || window.scrollY > 2) {
        if (dy !== 0) show(0);
        startY = null;
        return;
      }
      show(dy);
    };
    const onEnd = () => {
      if (startY === null) return;
      startY = null;
      if (pullState(dy).release) refreshRef.current();
      dy = 0;
      reset();
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  return (
    <div ref={indicator} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-full z-10 flex justify-center opacity-0" style={{ marginTop: -36 }}>
      <span className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-raised text-accent">
        <svg ref={spinner} viewBox="0 0 24 24" width="18" height="18">
          <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </div>
  );
}
