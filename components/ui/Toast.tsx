"use client";
/** Toasts from the top safe area; auto-dismiss after 4.5 s (7 s with an Undo button); tap to dismiss. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { G, loadPlugins, prefersReducedMotion } from "@/components/motion/gsap";
import { presets, toastDismiss } from "@/lib/motion";
import { cx } from "./primitives";

/** Optional action on a toast, e.g. Undo after a quick change (UX, 7 Dec). */
export type ToastAction = { label: string; run: () => void };
type Toast = { id: number; text: string; tone: "default" | "error"; action?: ToastAction };
const Ctx = createContext<(text: string, tone?: Toast["tone"], action?: ToastAction) => void>(() => {});

export function useToast() {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const n = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const show = useCallback(
    (text: string, tone: Toast["tone"] = "default", action?: ToastAction) => {
      const id = ++n.current;
      setToasts((t) => [...t.slice(-2), { id, text, tone, action }]);
      setTimeout(() => dismiss(id), action ? 7000 : 4500);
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
  const ref = useRef<HTMLDivElement>(null);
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
    <div
      ref={ref}
      data-toast
      className={cx("pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-[14px] border bg-raised text-t14 text-text shadow-lg shadow-black/20", toast.tone === "error" ? "border-bad/60" : "border-border")}
    >
      <button type="button" onClick={onDismiss} className="min-h-[48px] min-w-0 flex-1 px-4 py-3 text-left">
        {toast.text}
      </button>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action!.run();
            onDismiss();
          }}
          className="mr-1.5 min-h-[40px] shrink-0 rounded-[10px] px-3 text-t14 font-semibold text-accent active:scale-95"
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}
