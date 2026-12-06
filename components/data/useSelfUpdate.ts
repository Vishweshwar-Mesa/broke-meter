"use client";
/**
 * Reload the app when a newer deployment is live: compares this bundle's build id with /api/version
 * when the app comes back to the foreground, on refresh, and every 10 minutes. Never interrupts an open
 * sheet mid-edit: it waits until no dialog is open.
 */
import { useCallback, useEffect } from "react";

const MINE = process.env.BM_BUILD_ID ?? "";

export function useSelfUpdate() {
  const check = useCallback(async () => {
    if (!MINE) return;
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      const { build } = (await r.json()) as { build?: string };
      if (!build || build === MINE) return;
      const reload = () => window.location.reload();
      if (!document.querySelector("[role=dialog]")) reload();
      else {
        const t = setInterval(() => {
          if (!document.querySelector("[role=dialog]")) {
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
