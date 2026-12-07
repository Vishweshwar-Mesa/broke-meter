"use client";
/**
 * Back gesture / back button (UX, 7 Dec): Android's back and the browser's back close what's on top
 * (a sheet, the menu), then go from any tab to Overview, and only then leave the app. Each open layer adds
 * one history entry tagged with a sequence number; going back closes every layer newer than the entry
 * landed on. Closing a layer with its own button removes its entry again (history.back, ignored here).
 */
import { useEffect, useRef } from "react";

type Layer = { seq: number; close: () => void };
const stack: Layer[] = [];
let seq = 0;
let ignore = 0;
let listening = false;

function onPop(e: PopStateEvent) {
  if (ignore > 0) {
    ignore--;
    return;
  }
  const landed = typeof (e.state as { bm?: unknown } | null)?.bm === "number" ? (e.state as { bm: number }).bm : 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    const l = stack[i]!;
    if (l.seq <= landed) break;
    stack.splice(i, 1);
    l.close();
  }
}

/** Adds a history entry for a layer; returns release() for when it closes some other way. */
export function pushLayer(close: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  if (!listening) {
    window.addEventListener("popstate", onPop);
    listening = true;
  }
  const layer = { seq: ++seq, close };
  try {
    window.history.pushState({ ...(window.history.state ?? {}), bm: layer.seq }, "", window.location.href);
  } catch {
    return () => {};
  }
  stack.push(layer);
  return () => {
    const i = stack.indexOf(layer);
    if (i < 0) return; // already closed by back
    stack.splice(i, 1);
    // Only the top entry can be taken off; an entry under another layer is left (a later back skips it).
    if ((window.history.state as { bm?: number } | null)?.bm === layer.seq) {
      ignore++;
      window.history.back();
    }
  };
}

/** While `open`, the back gesture calls `close` instead of leaving the screen. */
export function useBackToClose(open: boolean, close: () => void) {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!open) return;
    // One tick later: an effect that runs twice (React dev) must not push and pop at the same moment, and a
    // tab switch made in the same click is recorded first (so back closes the sheet before leaving the tab).
    let release: (() => void) | null = null;
    const t = setTimeout(() => (release = pushLayer(() => ref.current())), 0);
    return () => {
      clearTimeout(t);
      release?.();
    };
  }, [open]);
}
