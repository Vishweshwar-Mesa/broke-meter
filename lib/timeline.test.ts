import { describe, expect, it } from "vitest";
import { FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet } from "./model";
import { consumptionP } from "./rules";
import { timelinePoints } from "../components/charts/SpendTimeline";

describe("spending timeline", () => {
  const m = parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" });
  const today = "2026-11-17";
  it("1M = one point per day for 30 days, and the points add up to the same counted spending", () => {
    const pts = timelinePoints(m, today, 30);
    expect(pts).toHaveLength(30);
    expect(pts[29]!.start).toBe(today);
    expect(pts.reduce((s, p) => s + p.p, 0)).toBe(consumptionP(m.txns, { start: "2026-10-19", end: today }));
  });
  it("1Y = weekly points; every expense lands in exactly one point", () => {
    const pts = timelinePoints(m, today, 364);
    expect(pts).toHaveLength(52);
    const rows = pts.flatMap((p) => p.txns.map((t) => t.row));
    expect(new Set(rows).size).toBe(rows.length);
    expect(pts.reduce((s, p) => s + p.p, 0)).toBe(consumptionP(m.txns, { start: pts[0]!.start, end: today }));
  });
});
