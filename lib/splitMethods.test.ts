import { describe, expect, it } from "vitest";
import { apportion, splitBill } from "./splitMethods";

const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);

describe("split methods (always add up exactly)", () => {
  it("equally, with leftover paise to the first people", () => {
    expect(splitBill(100000, "equal", [undefined, undefined, undefined])).toEqual({ ok: true, amountsP: [33334, 33333, 33333] });
    expect(splitBill(1, "equal", ["", ""])).toEqual({ ok: true, amountsP: [1, 0] });
  });
  it("exact amounts must add up to the bill", () => {
    expect(splitBill(100000, "exact", ["600", "400.00"])).toEqual({ ok: true, amountsP: [60000, 40000] });
    expect(splitBill(100000, "exact", ["600", "300"])).toMatchObject({ ok: false, error: "Amounts add up to ₹900.00, not ₹1000.00." });
  });
  it("percentages must add up to 100", () => {
    expect(splitBill(100000, "percent", ["50", "25%", 25])).toEqual({ ok: true, amountsP: [50000, 25000, 25000] });
    expect(splitBill(100000, "percent", [33.333, 33.333, 33.334])).toMatchObject({ ok: true });
    expect(splitBill(100000, "percent", [50, 40])).toMatchObject({ ok: false });
  });
  it("shares: 2 photo strips vs 1 vs 1", () => {
    const r = splitBill(100000, "shares", [2, 1, 1]);
    expect(r).toEqual({ ok: true, amountsP: [50000, 25000, 25000] });
    const odd = splitBill(100000, "shares", [1, 1, 1]);
    expect(odd.ok && sum(odd.amountsP)).toBe(100000);
    expect(splitBill(100000, "shares", [0, 0])).toMatchObject({ ok: false });
  });
  it("adjustment: equal split of the rest, plus each person's adjustment", () => {
    // ₹1,000 bill; Asha +₹100 (extra dessert), Ben −₹40 → rest ₹940 split 3 ways.
    const r = splitBill(100000, "adjust", ["100", "-40", ""]);
    expect(r.ok && sum(r.amountsP)).toBe(100000);
    expect(r).toEqual({ ok: true, amountsP: [41334, 27333, 31333] });
    expect(splitBill(10000, "adjust", ["200", ""])).toMatchObject({ ok: false });
  });
  it("apportion never loses or invents a paisa", () => {
    for (const total of [1, 7, 99, 100001, 366250]) for (const w of [[1, 1, 1], [3, 1], [0.1, 0.2, 0.7], [5]]) expect(sum(apportion(total, w))).toBe(total);
  });
});
