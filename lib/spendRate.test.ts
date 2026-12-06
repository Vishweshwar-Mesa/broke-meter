import { describe, expect, it } from "vitest";
import { spendRate } from "./spendRate";

const nov = { id: "2026-11", label: "Nov 2026", start: "2026-11-01", end: "2026-11-30", partial: true };

describe("spendRate", () => {
  it("this month so far: per day over days elapsed (today included), week ×7, month = pace for 30 days", () => {
    const r = spendRate(5058614, nov, "2026-11-25")!;
    expect(r.days).toBe(25);
    expect(r.perDayP).toBe(202345); // ₹2,023.45/day
    expect(r.perWeekP).toBe(Math.round((5058614 / 25) * 7));
    expect(r.perMonthP).toBe(Math.round((5058614 / 25) * 30));
    expect(r.monthKind).toBe("pace");
  });
  it("first day of the month divides by 1, not 0", () => {
    expect(spendRate(10000, nov, "2026-11-01")!.perDayP).toBe(10000);
  });
  it("a finished month: /month is its real total; days = whole month", () => {
    const oct = { id: "2026-10", label: "Oct 2026", start: "2026-10-01", end: "2026-10-31", partial: false };
    const r = spendRate(3100000, oct, "2026-11-25")!;
    expect(r.days).toBe(31);
    expect(r.perDayP).toBe(100000);
    expect(r.perMonthP).toBe(3100000);
    expect(r.monthKind).toBe("actual");
  });
  it("last 30 days or a custom range: /month = per day × 30", () => {
    const r = spendRate(600000, { id: "last30", label: "Last 30 days", start: "2026-10-27", end: "2026-11-25", partial: false }, "2026-11-25")!;
    expect(r.days).toBe(30);
    expect(r.perMonthP).toBe(600000);
    expect(r.monthKind).toBe("average");
  });
  it("February and a period in the future", () => {
    expect(spendRate(280000, { id: "2027-02", label: "", start: "2027-02-01", end: "2027-02-28", partial: true }, "2027-02-14")!.perMonthP).toBe(560000);
    expect(spendRate(0, { id: "2027-01", label: "", start: "2027-01-01", end: "2027-01-31", partial: false }, "2026-11-25")).toBeNull();
  });
});

describe("budgetRate", async () => {
  const { budgetRate } = await import("./spendRate");
  const b = { spentP: 5075536, limitP: 5250000, elapsed: 25, daysLeft: 5 };
  it("per day: average so far vs even pace, and what's left per day", () => {
    const r = budgetRate(b, "day")!;
    expect(r.avgP).toBe(203021); // ₹2,030.21
    expect(r.allowedP).toBe(175000); // ₹52,500 / 30
    expect(r.leftPerP).toBe(Math.round(174464 / 5));
    expect(r.over).toBe(true);
  });
  it("per week ×7; per month = pace for the month vs the limit, left = total left", () => {
    expect(budgetRate(b, "week")!.allowedP).toBe(1225000);
    const m = budgetRate(b, "month")!;
    expect(m.avgP).toBe(Math.round((5075536 / 25) * 30));
    expect(m.allowedP).toBe(5250000);
    expect(m.leftPerP).toBe(174464);
  });
  it("over budget: nothing left per day; no limit or no days → null", () => {
    expect(budgetRate({ ...b, spentP: 6000000 }, "day")!.leftPerP).toBe(0);
    expect(budgetRate({ ...b, limitP: 0 }, "day")).toBeNull();
    expect(budgetRate({ ...b, elapsed: 0 }, "day")).toBeNull();
  });
});
