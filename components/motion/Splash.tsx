"use client";
/**
 * Opening screen (owner, 7 Dec): shown on every app open until the data is ready. The dial draws in, the
 * needle swings right-to-left all the way to "broke" (coral), bounces back and settles in between. Soft colour
 * orbs drift behind; a thin bar shows it's still loading. Tap to skip; Reduce Motion shows a still version.
 * Leaves within 6 s even if the data is slow (the screens have their own loading state).
 */
import { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";

const MIN_MS = 1700; // long enough for the swing and bounce to read
const MAX_MS = 6000;

export function Splash({ ready }: { ready: boolean }) {
  const [show, setShow] = useState(true);
  const [animDone, setAnimDone] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const needle = useRef<SVGGElement>(null);
  const arc = useRef<SVGPathElement>(null);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const el = root.current;
    if (!el || !needle.current || !arc.current) return;
    if (reduced) {
      gsap.set(needle.current, { rotation: -100, svgOrigin: "256 300" });
      const t = setTimeout(() => setAnimDone(true), 600);
      return () => clearTimeout(t);
    }
    const len = arc.current.getTotalLength();
    const nd = needle.current;
    const ac = arc.current;
    // gsap.context + revert: a re-run (React dev mode runs effects twice) starts from clean styles.
    const ctx = gsap.context(() => {
      const tl = gsap.timeline({ onComplete: () => setAnimDone(true) });
      tl.set(nd, { rotation: 0, svgOrigin: "256 300", opacity: 0 })
        .set(ac, { strokeDasharray: len, strokeDashoffset: -len })
        .fromTo("[data-orb]", { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.6, ease: "power2.out", stagger: 0.08 })
        // The dial draws in from the flush (right) end towards broke (left).
        .to(ac, { strokeDashoffset: 0, duration: 0.55, ease: "power2.inOut" }, 0.05)
        .fromTo("[data-tick]", { opacity: 0 }, { opacity: 1, duration: 0.2, stagger: 0.04 }, 0.35)
        .fromTo("[data-b]", { y: 18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.45, ease: "back.out(1.6)" }, 0.25)
        .to(nd, { opacity: 1, duration: 0.1 }, 0.55)
        // Right → left, all the way to broke…
        .to(nd, { rotation: -178, duration: 0.7, ease: "power3.in" }, 0.6)
        // …bounce off the end and settle in between.
        .to(nd, { rotation: -100, duration: 0.9, ease: "elastic.out(1, 0.45)" })
        .fromTo("[data-word]", { y: 10, opacity: 0 }, { y: 0, opacity: 1, duration: 0.4, stagger: 0.08, ease: "power2.out" }, 1.0);
      gsap.to("[data-orb]", { x: "random(-24, 24)", y: "random(-18, 18)", duration: 3, ease: "sine.inOut", repeat: -1, yoyo: true, delay: 0.6 });
    }, el);
    const t = setTimeout(() => setAnimDone(true), MIN_MS + 400);
    return () => {
      ctx.revert();
      clearTimeout(t);
    };
  }, []);

  // Leave once the data is ready and the swing has played (or after MAX_MS regardless).
  useEffect(() => {
    if (!show) return;
    const leave = () => {
      if (!root.current) return setShow(false);
      gsap.to(root.current, { opacity: 0, scale: 1.03, duration: 0.35, ease: "power2.in", onComplete: () => setShow(false) });
      // Fail-safe: if animation frames are paused (background tab, low-power mode), still get out of the way.
      setTimeout(() => setShow(false), 700);
    };
    if (ready && animDone) {
      leave();
      return;
    }
    const t = setTimeout(leave, MAX_MS);
    return () => clearTimeout(t);
  }, [ready, animDone, show]);

  if (!show) return null;
  return (
    <div ref={root} onClick={() => setShow(false)} className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden bg-canvas" aria-hidden="true">
      <span data-orb className="pointer-events-none absolute left-[-20%] top-[12%] h-[70vw] w-[70vw] rounded-full bg-[#8b7cff]/25 blur-[70px]" />
      <span data-orb className="pointer-events-none absolute bottom-[8%] right-[-25%] h-[75vw] w-[75vw] rounded-full bg-[#4fd1a5]/20 blur-[70px]" />
      <span data-orb className="pointer-events-none absolute bottom-[30%] left-[10%] h-[40vw] w-[40vw] rounded-full bg-[#ff6a5c]/15 blur-[60px]" />

      <svg viewBox="76 110 360 330" width="240" height="220" className="relative">
        <defs>
          <linearGradient id="splash-arc" x1="96" y1="0" x2="416" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#FF6A5C" />
            <stop offset="0.5" stopColor="#FFC14D" />
            <stop offset="1" stopColor="#4FD1A5" />
          </linearGradient>
        </defs>
        {/* faint track, then the coloured dial drawn over it */}
        <path d="M106 300 A150 150 0 0 1 406 300" fill="none" stroke="var(--raised)" strokeWidth="30" strokeLinecap="round" />
        <path ref={arc} d="M106 300 A150 150 0 0 1 406 300" fill="none" stroke="url(#splash-arc)" strokeWidth="30" strokeLinecap="round" />
        <g stroke="var(--canvas)" strokeWidth="6" strokeLinecap="round">
          <path data-tick d="M150 194 L160 204" />
          <path data-tick d="M256 150 L256 164" />
          <path data-tick d="M362 194 L352 204" />
        </g>
        <g ref={needle}>
          <path d="M256 300 L398 300" stroke="var(--text)" strokeWidth="14" strokeLinecap="round" />
        </g>
        <g data-b>
          <path fill="var(--text)" d="M186 222 H280 C318 222 340 244 340 274 C340 294 330 308 314 314 C338 321 352 340 352 366 C352 398 328 418 288 418 H186 Z" />
          <path fill="var(--canvas)" d="M226 256 V300 H274 C291 300 300 291 300 278 C300 265 291 256 274 256 Z M226 332 V384 H281 C300 384 311 374 311 358 C311 342 300 332 281 332 Z" />
        </g>
      </svg>
      <p data-word className="font-display relative mt-5 text-t36 font-extrabold tracking-[-0.04em]">
        Broke Meter
      </p>
      <p data-word className="relative mt-1 text-t14 text-muted">
        What I spent, who owes whom, and what&apos;s left.
      </p>
      <div data-word className="relative mt-6 h-1 w-28 overflow-hidden rounded-full bg-raised">
        <span className={`splash-bar block h-full w-1/3 rounded-full ${ready ? "w-full" : ""}`} style={{ background: "linear-gradient(90deg, #ff6a5c, #ffc14d, #4fd1a5)" }} />
      </div>
    </div>
  );
}
