import { describe, expect, it, vi } from "vitest";
import { changedKeys, countUpText, isLongPress, presets, pullState, sheetDismiss, shouldAnimate, swipeOutcome, toastDismiss, withMotion, type G } from "./motion";

describe("motion helpers", () => {
  it("intro runs once and never under reduced motion", () => {
    expect(shouldAnimate({ reducedMotion: false, introDone: false })).toBe(true);
    expect(shouldAnimate({ reducedMotion: true, introDone: false })).toBe(false);
    expect(shouldAnimate({ reducedMotion: false, introDone: true })).toBe(false);
  });
  it("count-up shows whole rupees while counting and the exact value at the end", () => {
    expect(countUpText(1346117, 0)).toBe("0");
    expect(countUpText(1346117, 0.5)).toBe("6,731");
    expect(countUpText(1346117, 1)).toBe("13,461.17");
    expect(countUpText(1346117, 2)).toBe("13,461.17");
  });
  it("changed-value diffing only reports keys present in both snapshots", () => {
    expect(changedKeys(null, { a: 1 })).toEqual([]);
    expect(changedKeys({ a: 1, b: 2, c: "pending" }, { a: 1, b: 3, c: "paid", d: 9 })).toEqual(["b", "c"]);
  });
  it("swipe thresholds: distance or flick, direction decides the sheet", () => {
    expect(swipeOutcome(140, 0, 390)).toBe("pay"); // 36%
    expect(swipeOutcome(-140, 0, 390)).toBe("name");
    expect(swipeOutcome(100, 0, 390)).toBeNull();
    expect(swipeOutcome(50, 900, 390)).toBe("pay"); // flick
    expect(swipeOutcome(30, 900, 390)).toBeNull(); // too short
    expect(swipeOutcome(50, -900, 390)).toBeNull(); // flick against the drag
    expect(swipeOutcome(200, 0, 0)).toBeNull();
  });
  it("sheet drag-to-dismiss", () => {
    expect(sheetDismiss(181, 0, 600)).toBe(true);
    expect(sheetDismiss(150, 0, 600)).toBe(false);
    expect(sheetDismiss(40, 1000, 600)).toBe(true);
    expect(sheetDismiss(-50, 2000, 600)).toBe(false);
  });
  it("pull-to-refresh maths", () => {
    expect(pullState(-20)).toMatchObject({ distance: 0, release: false });
    expect(pullState(100)).toMatchObject({ distance: 50, release: false });
    expect(pullState(144)).toMatchObject({ distance: 72, progress: 1, rotate: 270, release: true });
    expect(pullState(1000).distance).toBe(120);
  });
  it("long press and toast dismiss", () => {
    expect(isLongPress(0, 500, 3)).toBe(true);
    expect(isLongPress(0, 300, 3)).toBe(false);
    expect(isLongPress(0, 500, 20)).toBe(false);
    expect(toastDismiss(90, 0)).toBe(true);
    expect(toastDismiss(20, 100)).toBe(false);
  });
});

describe("reduced-motion path", () => {
  const fakeGsap = (reduce: boolean) => {
    const calls: string[] = [];
    const g = {
      matchMedia: () => ({
        add: (_q: Record<string, string>, fn: (ctx: { conditions: Record<string, boolean> }) => void) => fn({ conditions: { reduce, ok: !reduce } }),
        revert: () => {},
      }),
      to: () => calls.push("to"),
      from: () => calls.push("from"),
      fromTo: () => calls.push("fromTo"),
      set: () => calls.push("set"),
      timeline: () => ({ to: () => calls.push("tl"), from: () => calls.push("tl"), fromTo: () => calls.push("tl") }),
      utils: { toArray: () => [{}] as unknown as Element[] },
    } as unknown as G;
    return { g, calls };
  };
  it("skips tweens and applies the final state under prefers-reduced-motion", () => {
    const { g, calls } = fakeGsap(true);
    const animate = vi.fn(() => presets.overviewIntro(g, {} as Element));
    const reduced = vi.fn();
    withMotion(g, null, animate, reduced);
    expect(animate).not.toHaveBeenCalled();
    expect(reduced).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });
  it("animates when motion is allowed", () => {
    const { g, calls } = fakeGsap(false);
    withMotion(g, null, () => presets.overviewIntro(g, {} as Element));
    expect(calls.length).toBeGreaterThan(0);
  });
});
