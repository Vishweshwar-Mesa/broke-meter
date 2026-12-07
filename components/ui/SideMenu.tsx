"use client";
/** The profile button's menu: slides in from the right with every page (profile, settings, help, feedback). */
import { useEffect, useRef } from "react";
import { useBackToClose } from "./backStack";

export type MenuItem = { id: string; label: string; hint?: string; icon: string; onSelect: () => void };

export function SideMenu({ open, onClose, name, sub, initials, items }: { open: boolean; onClose: () => void; name: string; sub: string; initials: string; items: MenuItem[][] }) {
  const panel = useRef<HTMLDivElement>(null);
  useBackToClose(open, onClose);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, onClose]);

  return (
    <div className={`fixed inset-0 z-50 ${open ? "" : "pointer-events-none"}`} aria-hidden={!open} inert={!open}>
      <div onClick={onClose} className={`absolute inset-0 bg-black/50 transition-opacity duration-200 motion-reduce:transition-none ${open ? "opacity-100" : "opacity-0"}`} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        className={`absolute inset-y-0 right-0 flex w-[min(84vw,340px)] flex-col overflow-y-auto border-l border-border bg-canvas shadow-2xl transition-transform duration-250 ease-out motion-reduce:transition-none ${open ? "translate-x-0" : "translate-x-full"}`}
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 16px)", paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}
      >
        <div className="flex items-center gap-3 px-4 pb-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent/15 text-t17 font-semibold text-accent">{initials}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-t17 font-semibold">{name}</span>
            <span className="block truncate text-t12 text-muted">{sub}</span>
          </span>
          <button type="button" aria-label="Close menu" onClick={onClose} className="flex h-11 w-11 items-center justify-center text-t20 text-muted">
            ×
          </button>
        </div>
        {items.map((group, gi) => (
          <ul key={gi} className="mx-3 mb-3 overflow-hidden rounded-[16px] bg-card">
            {group.map((it) => (
              <li key={it.id} className="border-t border-border first:border-t-0">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    it.onSelect();
                  }}
                  className="flex min-h-[52px] w-full items-center gap-3 px-3 text-left active:bg-raised"
                >
                  <span aria-hidden="true" className="w-6 text-center text-t17">
                    {it.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-t15">{it.label}</span>
                    {it.hint && <span className="block truncate text-t12 text-muted">{it.hint}</span>}
                  </span>
                  <span aria-hidden="true" className="text-muted">
                    ›
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
}
