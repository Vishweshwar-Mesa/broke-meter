"use client";
/** Client-side GSAP access. Plugins are imported dynamically on first use to keep the first load small. */
import { gsap } from "gsap";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { REDUCED_QUERY, withMotion, type G as MotionG, type MM } from "@/lib/motion";

export type PluginName = "DrawSVGPlugin" | "Flip" | "Draggable" | "InertiaPlugin" | "ScrollTrigger";

const loading = new Map<PluginName, Promise<unknown>>();

async function importPlugin(name: PluginName): Promise<unknown> {
  switch (name) {
    case "DrawSVGPlugin":
      return (await import("gsap/DrawSVGPlugin")).DrawSVGPlugin;
    case "Flip":
      return (await import("gsap/Flip")).Flip;
    case "Draggable":
      return (await import("gsap/Draggable")).Draggable;
    case "InertiaPlugin":
      return (await import("gsap/InertiaPlugin")).InertiaPlugin;
    case "ScrollTrigger":
      return (await import("gsap/ScrollTrigger")).ScrollTrigger;
  }
}

/** Load + register plugins (once each). Resolves to the plugin objects in the same order. */
export function loadPlugins(...names: PluginName[]): Promise<unknown[]> {
  return Promise.all(
    names.map((n) => {
      if (!loading.has(n)) {
        loading.set(
          n,
          importPlugin(n).then((p) => {
            gsap.registerPlugin(p as object);
            return p;
          }),
        );
      }
      return loading.get(n)!;
    }),
  );
}

export const G = gsap as unknown as MotionG;
export { gsap };

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(REDUCED_QUERY).matches;
}

/**
 * Run an intro once per mount, after `ready` turns true and the plugins are loaded. Never on refetch.
 * Reverted on unmount. Reduced motion → nothing runs (final state is the DOM's natural state).
 */
export function useIntro(ref: RefObject<Element | null>, ready: boolean, plugins: PluginName[], run: (g: MotionG, el: Element) => void) {
  const done = useRef(false);
  const runRef = useRef(run);
  runRef.current = run;
  const key = plugins.join(",");
  useEffect(() => {
    if (!ready || done.current || !ref.current) return;
    done.current = true;
    let mm: MM | null = null;
    let cancelled = false;
    void loadPlugins(...(key ? (key.split(",") as PluginName[]) : [])).then(() => {
      if (cancelled || !ref.current) return;
      mm = withMotion(G, ref.current, () => runRef.current(G, ref.current!));
    });
    return () => {
      cancelled = true;
      mm?.revert();
    };
  }, [ready, ref, key]);
}

/** Fire a one-off preset if motion is allowed (e.g. shake, pill pop). */
export async function play(plugins: PluginName[], fn: (g: MotionG) => void): Promise<void> {
  if (prefersReducedMotion()) return;
  await loadPlugins(...plugins);
  fn(G);
}

type FlipT = { getState: (t: string | Element[]) => unknown; from: (s: unknown, v: Record<string, unknown>) => unknown };

/**
 * Flip layout transitions: call `capture(selector)` right before a state change; the stored layout is
 * animated to the new one after the next render. No-op under reduced motion or before Flip loads.
 */
export function useFlip(opts: Record<string, unknown> = {}) {
  const flip = useRef<FlipT | null>(null);
  const pending = useRef<unknown>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  useEffect(() => {
    void loadPlugins("Flip").then(([F]) => (flip.current = F as FlipT));
  }, []);
  useLayoutEffect(() => {
    if (!pending.current || !flip.current) return;
    const s = pending.current;
    pending.current = null;
    flip.current.from(s, { duration: 0.3, ease: "power2.out", ...optsRef.current });
  });
  return useCallback((selector: string) => {
    if (flip.current && !prefersReducedMotion()) pending.current = flip.current.getState(selector);
  }, []);
}
