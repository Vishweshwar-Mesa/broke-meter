"use client";
/**
 * Opening animation (owner, 7 Dec): the Broke Meter logo's needle swings from "flush" (right, lime) down to
 * "broke" (left, coral), because it's a broke meter. Once per app open (sessionStorage), about a second,
 * tap to skip, and skipped entirely for Reduce Motion.
 */
import { useEffect, useRef, useState } from "react";
import { gsap } from "gsap";

const KEY = "bm.splashSeen";

export function Splash() {
  const [show, setShow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const needle = useRef<SVGPathElement>(null);
  const word = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let seen = true;
    try {
      seen = sessionStorage.getItem(KEY) === "1";
      sessionStorage.setItem(KEY, "1");
    } catch {
      seen = false;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!seen && !reduced) setShow(true);
  }, []);

  useEffect(() => {
    if (!show || !root.current || !needle.current) return;
    const tl = gsap.timeline({ onComplete: () => setShow(false) });
    // Needle drawn pointing right (full); it sweeps up and over to the left (broke), with a little wobble.
    tl.set(needle.current, { rotation: -8, svgOrigin: "256 300" })
      .from(root.current.querySelector("[data-arc]"), { opacity: 0, duration: 0.25 })
      .to(needle.current, { rotation: -172, duration: 0.85, ease: "power2.inOut" }, "+=0.05")
      .to(needle.current, { rotation: -160, duration: 0.25, ease: "sine.out" })
      .from(word.current, { opacity: 0, y: 8, duration: 0.3 }, "-=0.35")
      .to(root.current, { opacity: 0, duration: 0.3, delay: 0.2 });
    return () => {
      tl.kill();
    };
  }, [show]);

  if (!show) return null;
  return (
    <div ref={root} onClick={() => setShow(false)} className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-canvas" aria-hidden="true">
      <svg viewBox="76 120 360 320" width="220" height="196">
        <defs>
          <linearGradient id="splash-arc" x1="96" y1="0" x2="416" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#FF6A5C" />
            <stop offset="0.5" stopColor="#FFC14D" />
            <stop offset="1" stopColor="#C8F04A" />
          </linearGradient>
        </defs>
        <g data-arc>
          <path d="M106 300 A150 150 0 0 1 406 300" fill="none" stroke="url(#splash-arc)" strokeWidth="30" strokeLinecap="round" />
        </g>
        <path ref={needle} d="M256 300 L396 300" stroke="var(--text)" strokeWidth="14" strokeLinecap="round" />
        <path fill="var(--text)" d="M186 222 H280 C318 222 340 244 340 274 C340 294 330 308 314 314 C338 321 352 340 352 366 C352 398 328 418 288 418 H186 Z" />
        <path fill="var(--canvas)" d="M226 256 V300 H274 C291 300 300 291 300 278 C300 265 291 256 274 256 Z M226 332 V384 H281 C300 384 311 374 311 358 C311 342 300 332 281 332 Z" />
      </svg>
      <p ref={word} className="font-display mt-4 text-t28 font-bold tracking-[-0.03em]">
        Broke Meter
      </p>
    </div>
  );
}
