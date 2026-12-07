"use client";
/**
 * Bottom sheet on the raised surface: slides up with a fading backdrop; drag the handle down past 30%
 * or flick to dismiss (Draggable + InertiaPlugin velocity), otherwise it snaps back. Escape, the Close
 * button and the backdrop also close it. Focus moves in on open (unless a field already took it), stays
 * inside while open (Tab wraps), and is restored on close. iOS: the page behind is locked with
 * position:fixed (overflow:hidden alone is ignored), and the sheet shrinks above the on-screen keyboard
 * (visualViewport), so Save buttons stay reachable while typing. The back gesture closes it (backStack).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { presets, sheetDismiss } from "@/lib/motion";
import { G, loadPlugins, prefersReducedMotion } from "@/components/motion/gsap";
import { useBackToClose } from "./backStack";

type DraggableT = { create: (t: Element, v: Record<string, unknown>) => Array<{ kill: () => void }> };
type InertiaT = { track: (t: Element, p: string) => void; untrack: (t: Element) => void; getVelocity: (t: Element, p: string) => number };

export function BottomSheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const [kb, setKb] = useState(0);
  const handle = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const requestClose = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (prefersReducedMotion() || !panel.current) onCloseRef.current();
    else presets.sheetOut(G, panel.current, backdrop.current, () => onCloseRef.current());
  }, []);

  useBackToClose(open, requestClose); // Android / browser back closes the sheet, not the app

  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    closing.current = false;
    if (!prefersReducedMotion()) presets.sheetIn(G, panel.current, backdrop.current);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    // An autoFocus field inside (e.g. the amount) keeps focus; otherwise focus the dialog.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return requestClose();
      if (e.key !== "Tab" || !panel.current) return;
      const f = panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select, textarea, [tabindex]:not([tabindex="-1"])');
      if (!f.length) return;
      const first = f[0]!, last = f[f.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    // Scroll lock that iOS Safari respects.
    const y = window.scrollY;
    const body = document.body.style;
    const saved = { position: body.position, top: body.top, width: body.width, overflow: body.overflow };
    Object.assign(body, { position: "fixed", top: `-${y}px`, width: "100%", overflow: "hidden" });
    // Keep the sheet above the keyboard.
    const vv = window.visualViewport;
    const onVv = () => setKb(vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0);
    vv?.addEventListener("resize", onVv);
    vv?.addEventListener("scroll", onVv);

    let kill: (() => void) | null = null;
    let cancelled = false;
    void loadPlugins("Draggable", "InertiaPlugin").then(([D, I]) => {
      const el = panel.current;
      if (cancelled || !el || !handle.current) return;
      const Inertia = I as InertiaT;
      Inertia.track(el, "y");
      const [d] = (D as DraggableT).create(el, {
        type: "y",
        trigger: handle.current,
        bounds: { minY: 0, maxY: window.innerHeight },
        edgeResistance: 0.9,
        onRelease(this: { y: number }) {
          const vy = Inertia.getVelocity(el, "y");
          if (sheetDismiss(this.y, vy, el.offsetHeight)) requestClose();
          else if (prefersReducedMotion()) G.set(el, { y: 0 });
          else presets.sheetSnapBack(G, el);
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
      document.removeEventListener("keydown", onKey);
      vv?.removeEventListener("resize", onVv);
      vv?.removeEventListener("scroll", onVv);
      Object.assign(body, saved);
      window.scrollTo(0, y);
      setKb(0);
      prev?.focus?.();
    };
  }, [open, requestClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center" style={{ bottom: kb }}>
      <div ref={backdrop} aria-hidden="true" className="absolute inset-0 bg-canvas/70" onClick={requestClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative flex w-full max-w-xl flex-col rounded-t-[20px] border border-border bg-raised outline-none"
        style={{ paddingBottom: kb ? 0 : "env(safe-area-inset-bottom)", maxHeight: kb ? `calc(100dvh - ${kb}px - 12px)` : "88dvh" }}
      >
        <div ref={handle} className="flex shrink-0 cursor-grab touch-none flex-col items-center px-4 pb-2 pt-2">
          <span aria-hidden="true" className="h-1 w-10 rounded-full bg-border" />
          <div className="mt-3 flex w-full items-center justify-between">
            <h2 className="text-t17 font-semibold">{title}</h2>
            <button type="button" onClick={requestClose} className="min-h-[44px] px-2 text-t15 text-muted hover:text-text">
              Close
            </button>
          </div>
        </div>
        <div className="overflow-y-auto px-4 pb-6">{children}</div>
      </div>
    </div>
  );
}
