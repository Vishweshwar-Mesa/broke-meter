"use client";
/** Toasts from the top safe area; auto-dismiss after 4.5 s; tap to dismiss. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { G, loadPlugins, prefersReducedMotion } from "@/components/motion/gsap";
import { presets, toastDismiss } from "@/lib/motion";
import { cx } from "./primitives";

type Toast = { id: number; text: string; tone: "default" | "error" };
const Ctx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

export function useToast() {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const show = useCallback(
    (text: string, tone: Toast["tone"] = "default") => {
      const id = ++n.current;
      setToasts((t) => [...t.slice(-2), { id, text, tone }]);
      setTimeout(() => dismiss(id), 4500);
    },
    [dismiss],
  );
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-50 flex flex-col items-center gap-2 px-4" style={{ paddingTop: "max(12px, env(safe-area-inset-top))" }} role="status" aria-live="polite">
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

type DraggableT = { create: (t: Element, v: Record<string, unknown>) => Array<{ kill: () => void }> };
type InertiaT = { track: (t: Element, p: string) => void; untrack: (t: Element) => void; getVelocity: (t: Element, p: string) => number };

/** Slides in from the top; tap or swipe sideways to dismiss. */
function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useLayoutEffect(() => {
    if (ref.current && !prefersReducedMotion()) presets.toastIn(G, ref.current);
  }, []);
  useEffect(() => {
    let kill: (() => void) | null = null;
    let cancelled = false;
    void loadPlugins("Draggable", "InertiaPlugin").then(([D, I]) => {
      const el = ref.current;
      if (cancelled || !el) return;
      const Inertia = I as InertiaT;
      Inertia.track(el, "x");
      const [d] = (D as DraggableT).create(el, {
        type: "x",
        dragClickables: true,
        minimumMovement: 6,
        onRelease(this: { x: number }) {
          if (toastDismiss(this.x, Inertia.getVelocity(el, "x"))) dismissRef.current();
          else if (prefersReducedMotion()) G.set(el, { x: 0 });
          else presets.springBack(G, el, "x");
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
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      data-toast
      onClick={onDismiss}
      className={cx("pointer-events-auto w-full max-w-md rounded-[12px] border px-4 py-3 text-left text-t14 shadow-sm", toast.tone === "error" ? "border-bad/60 bg-raised text-text" : "border-border bg-raised text-text")}
    >
      {toast.text}
    </button>
  );
}
