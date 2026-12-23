/**
 * Motion presets and pure motion helpers (spec §8A). Every timeline lives here; components only call
 * these. Presets receive the gsap instance (and plugins) as arguments, so this file imports no browser
 * code and the helpers are unit tested in Node.
 *
 * Rules: transform/opacity only (plus SVG stroke via DrawSVG); 0.15–0.5 s; power2.out / expo.out /
 * back.out(1.4); stagger ≤ 0.04 s. Everything runs inside gsap.matchMedia: with reduced motion the
 * tweens are skipped and the DOM simply shows its final state (all presets use from()/fromTo() toward
 * the natural layout, so "skip" = final state). Animations never gate data or writes.
 */
import { formatINR, formatMoney } from "./money";

export const DUR = { fast: 0.15, base: 0.3, slow: 0.5 } as const;
export const EASE = { out: "power2.out", expo: "expo.out", pop: "back.out(1.4)" } as const;
export const STAGGER = 0.04;
export const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/* ------------------------------------------------------------------ Pure helpers (tested) */

/** Intro runs once per mount and never under reduced motion. */
export function shouldAnimate(o: { reducedMotion: boolean; introDone: boolean }): boolean {
  return !o.reducedMotion && !o.introDone;
}

/**
 * Visible text during a count-up. Whole rupees while counting, the exact value (with paise) at the end.
 * The DOM's accessible value is always the final one; only this visible text animates.
 */
export function countUpText(targetP: number, progress: number): string {
  const t = Math.min(1, Math.max(0, progress));
  if (t >= 1) return formatMoney(targetP, { symbol: false });
  return formatMoney(Math.round((targetP * t) / 100) * 100, { symbol: false });
}

/** Keys whose numeric value changed between two snapshots (animate only these on refetch). */
export function changedKeys(prev: Record<string, number | string> | null, next: Record<string, number | string>): string[] {
  if (!prev) return [];
  return Object.keys(next).filter((k) => k in prev && prev[k] !== next[k]);
}

export const SWIPE = { threshold: 0.35, flickVelocity: 800, minFlickDistance: 40, maxReveal: 120 };

/**
 * Swipe on a Splits row: right → "Mark paid" (payment sheet prefilled Paid), left → "Name" sheet.
 * Past 35% of the row width, or a fast flick (>800 px/s over ≥40 px) → open; otherwise snap back.
 * Gestures only ever open a confirm sheet.
 */
export function swipeOutcome(dx: number, vx: number, width: number): "pay" | "name" | null {
  if (!width) return null;
  const far = Math.abs(dx) >= width * SWIPE.threshold;
  const flick = Math.abs(vx) >= SWIPE.flickVelocity && Math.abs(dx) >= SWIPE.minFlickDistance && Math.sign(vx) === Math.sign(dx);
  if (!far && !flick) return null;
  return dx > 0 ? "pay" : "name";
}

/** Bottom sheet drag-to-dismiss: down past 30% of its height, or a fast downward flick. */
export function sheetDismiss(dy: number, vy: number, height: number): boolean {
  if (dy <= 0) return false;
  return dy >= height * 0.3 || (vy >= 900 && dy >= 20);
}

export const PULL = { threshold: 72, max: 120, resistance: 0.5 };

/** Pull-to-refresh: elastic distance, spinner rotation and whether releasing refetches. */
export function pullState(rawDy: number): { distance: number; progress: number; rotate: number; release: boolean } {
  const d = Math.max(0, rawDy) * PULL.resistance;
  const distance = Math.min(PULL.max, d);
  const progress = Math.min(1, distance / PULL.threshold);
  return { distance, progress, rotate: Math.round(progress * 270), release: distance >= PULL.threshold };
}

/** Long-press detection for the feed quick-peek. */
export const LONG_PRESS_MS = 450;
export function isLongPress(downAt: number, now: number, movedPx: number): boolean {
  return now - downAt >= LONG_PRESS_MS && movedPx < 10;
}

/** Toast swipe-to-dismiss. */
export function toastDismiss(dx: number, vx: number): boolean {
  return Math.abs(dx) > 80 || Math.abs(vx) > 700;
}

/* ------------------------------------------------------------------ gsap typing (structural, no import) */

type Target = Element | Element[] | NodeListOf<Element> | string | object | null;
type Vars = Record<string, unknown>;
export type MM = { add: (q: Record<string, string>, fn: (ctx: { conditions?: Record<string, boolean> }) => void | (() => void)) => void; revert: () => void };
export type G = {
  to: (t: Target, v: Vars) => unknown;
  from: (t: Target, v: Vars) => unknown;
  fromTo: (t: Target, a: Vars, b: Vars) => unknown;
  set: (t: Target, v: Vars) => unknown;
  timeline: (v?: Vars) => { to: (...a: unknown[]) => unknown; from: (...a: unknown[]) => unknown; fromTo: (...a: unknown[]) => unknown };
  matchMedia: (scope?: Element | null) => MM;
  utils: { toArray: (t: Target, scope?: Element | null) => Element[] };
};

/**
 * Run `animate` only when motion is allowed. Under reduced motion `reduced` (if given) runs instead,
 * which must leave the final state. Returns the matchMedia handle (revert on unmount).
 */
export function withMotion(gsap: G, scope: Element | null, animate: () => void, reduced?: () => void): MM {
  const mm = gsap.matchMedia(scope);
  mm.add({ reduce: REDUCED_QUERY, ok: "(prefers-reduced-motion: no-preference)" }, (ctx) => {
    if (ctx.conditions?.reduce) reduced?.();
    else animate();
  });
  return mm;
}

const q = (gsap: G, sel: string, scope: Element) => gsap.utils.toArray(sel, scope);

/* ------------------------------------------------------------------ Presets */

export const presets = {
  /** Generic staggered rise for cards/tiles/rows. */
  riseIn(gsap: G, targets: Element[], delay = 0) {
    if (!targets.length) return;
    gsap.from(targets, { y: 12, opacity: 0, duration: DUR.base, ease: EASE.out, stagger: STAGGER, delay, clearProps: "transform,opacity" });
  },

  /** Count a hero number up from 0 (or from `fromP`) by rewriting only the visible text. */
  countUp(gsap: G, el: Element, targetP: number, fromP = 0) {
    const proxy = { t: 0 };
    const span = targetP - fromP;
    gsap.to(proxy, {
      t: 1,
      duration: DUR.slow + 0.3,
      ease: EASE.expo,
      onUpdate: () => {
        el.textContent = countUpText(fromP + span * proxy.t, proxy.t >= 1 ? 1 : 0.999);
      },
      onComplete: () => {
        el.textContent = countUpText(targetP, 1);
      },
    });
  },

  /** Overview intro: donut draw-in, legend, KPI tiles, heatmap wave, daily line draw. */
  overviewIntro(gsap: G, scope: Element) {
    const tl = gsap.timeline({ defaults: { ease: EASE.out, duration: DUR.base } });
    const segs = q(gsap, "[data-segment]", scope);
    if (segs.length) tl.from(segs, { drawSVG: "0%", duration: DUR.slow, stagger: STAGGER }, 0);
    const legend = q(gsap, "[data-legend-row]", scope);
    if (legend.length) tl.from(legend, { x: -8, opacity: 0, stagger: STAGGER, clearProps: "transform,opacity" }, 0.2);
    const kpis = q(gsap, "[data-kpi]", scope);
    if (kpis.length) tl.from(kpis, { y: 12, opacity: 0, stagger: STAGGER, clearProps: "transform,opacity" }, 0.1);
    const cells = q(gsap, "[data-heat-cell]", scope);
    if (cells.length) tl.from(cells, { scale: 0.6, opacity: 0, duration: DUR.fast * 2, stagger: { each: 0.012, grid: [Math.ceil(cells.length / 7), 7], from: "start" }, clearProps: "transform,opacity" }, 0.25);
    const line = q(gsap, ".recharts-area-curve, [data-line]", scope);
    if (line.length) tl.from(line, { drawSVG: "0%", duration: DUR.slow + 0.3, ease: EASE.expo }, 0.15);
  },

  /** Cards below the fold fade/rise in as they enter the viewport (ScrollTrigger, once). */
  revealOnScroll(gsap: G, scope: Element) {
    for (const el of q(gsap, "[data-reveal-card]", scope)) {
      gsap.from(el, { y: 16, opacity: 0, duration: DUR.slow, ease: EASE.out, clearProps: "transform,opacity", scrollTrigger: { trigger: el, start: "top 92%", once: true } });
    }
  },

  /** Food: bars grow from 0 width. */
  barsGrow(gsap: G, scope: Element) {
    const bars = q(gsap, "[data-bar]", scope);
    if (bars.length) gsap.from(bars, { scaleX: 0, transformOrigin: "left center", duration: DUR.slow, ease: EASE.expo, stagger: STAGGER });
  },

  /** Tab switch: the incoming screen fades in and rises 8px (data is already rendered underneath). */
  screenIn(gsap: G, el: Element) {
    gsap.fromTo(el, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: DUR.base, ease: EASE.out, clearProps: "transform,opacity" });
  },

  /** Bottom sheet slide-up with fading backdrop. */
  sheetIn(gsap: G, panel: Element, backdrop: Element | null) {
    // fromTo, not from: run twice (React dev, a remount) and from() would keep the half-way state as the end.
    gsap.fromTo(panel, { yPercent: 100 }, { yPercent: 0, duration: DUR.base + 0.05, ease: EASE.expo });
    if (backdrop) gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: DUR.base, ease: EASE.out });
  },
  sheetOut(gsap: G, panel: Element, backdrop: Element | null, done: () => void) {
    if (backdrop) gsap.to(backdrop, { opacity: 0, duration: DUR.fast * 1.5 });
    gsap.to(panel, { yPercent: 100, duration: DUR.fast * 1.5, ease: "power2.in", onComplete: done });
  },
  sheetSnapBack(gsap: G, panel: Element) {
    gsap.to(panel, { y: 0, duration: DUR.base, ease: EASE.pop });
  },

  /** Diff preview rows fade in staggered. */
  diffIn(gsap: G, scope: Element) {
    const rows = q(gsap, "[data-diff-row]", scope);
    if (rows.length) gsap.from(rows, { y: 6, opacity: 0, duration: DUR.base, ease: EASE.out, stagger: STAGGER, clearProps: "transform,opacity" });
  },

  /** Toast in from the top safe area. */
  toastIn(gsap: G, el: Element) {
    // fromTo (not from): if this runs twice, from() would take the half-faded state as the end.
    gsap.fromTo(el, { y: -24, opacity: 0 }, { y: 0, opacity: 1, duration: DUR.base, ease: EASE.expo });
  },

  /** 409 conflict: shake the row once (x ±6px). */
  shake(gsap: G, el: Element) {
    gsap.fromTo(el, { x: 0 }, { keyframes: { x: [-6, 6, -6, 6, 0] }, duration: 0.4, ease: "none", clearProps: "transform" });
  },

  /** Status pill changed after a confirmed write: pop + checkmark draw for "paid". */
  pillChanged(gsap: G, pill: Element) {
    gsap.fromTo(pill, { scale: 0.85 }, { scale: 1, duration: DUR.base, ease: EASE.pop, clearProps: "transform" });
    const check = pill.querySelector("path");
    if (check) gsap.from(check, { drawSVG: "0%", duration: DUR.base, delay: 0.1 });
  },

  /** Syncing chip: slow opacity pulse while a pendingMirror entry is active. */
  syncPulse(gsap: G, el: Element) {
    return gsap.fromTo(el, { opacity: 1 }, { opacity: 0.6, duration: 1.2, ease: "sine.inOut", repeat: -1, yoyo: true });
  },

  /** Bell wiggle + unread dot pop (used in step 6). */
  bellWiggle(gsap: G, el: Element) {
    gsap.fromTo(el, { rotate: 0 }, { keyframes: { rotate: [-14, 12, -8, 5, 0] }, duration: 0.5, transformOrigin: "50% 10%", clearProps: "transform" });
  },

  /** Feed long-press quick-peek. */
  peekIn(gsap: G, el: Element) {
    gsap.fromTo(el, { scale: 0.92, opacity: 0, filter: "blur(6px)" }, { scale: 1, opacity: 1, filter: "blur(0px)", duration: DUR.base, ease: EASE.expo });
  },

  /** Spring a dragged element back to rest. */
  springBack(gsap: G, el: Element, axis: "x" | "y" = "x") {
    gsap.to(el, { [axis]: 0, duration: DUR.base + 0.1, ease: "elastic.out(1, 0.6)" });
  },
};
