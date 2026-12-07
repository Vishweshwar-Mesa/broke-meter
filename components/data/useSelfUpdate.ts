"use client";
/**
 * Reload the app when a newer deployment is live: compares this bundle's build id with /api/version
 * when the app comes back to the foreground, on refresh, and every 10 minutes. Never interrupts an open
 * sheet mid-edit: it waits until no dialog is open.
 */
import { useCallback, useEffect } from "react";
import { anOpenDialog } from "@/components/motion/PullToRefresh";

const MINE = process.env.BM_BUILD_ID ?? "";

export function useSelfUpdate() {
  const check = useCallback(async () => {
    // Dev: next.config is evaluated per process, so ids differ and the page would reload in a loop.
    if (!MINE || process.env.NODE_ENV !== "production") return;
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      const { build } = (await r.json()) as { build?: string };
      if (!build || build === MINE) return;
      const reload = () => window.location.reload();
      // Only an OPEN sheet waits: the side menu is always in the page (closed = inert), and counting it
      // meant an update could wait forever (same cause as the pull-to-refresh bug, 7 Dec).
      if (!anOpenDialog()) reload();
      else {
        const t = setInterval(() => {
          if (!anOpenDialog()) {
            clearInterval(t);
            reload();
          }
        }, 2000);
      }
    } catch {
      /* offline: try again later */
    }
  }, []);
  useEffect(() => {
    void check();
    const onVis = () => document.visibilityState === "visible" && void check();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    const t = setInterval(check, 10 * 60 * 1000);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onVis);
      clearInterval(t);
    };
  }, [check]);
  return check;
}
