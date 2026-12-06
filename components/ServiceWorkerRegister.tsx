"use client";
import { useEffect } from "react";

/** Registers the push-only service worker (public/sw.js). It never caches data. */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    }
  }, []);
  return null;
}
