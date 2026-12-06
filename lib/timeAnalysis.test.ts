import { describe, expect, it } from "vitest";
import { FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet, type Model } from "./model";
import { customPeriod, overview, categoryView } from "./aggregations";
import { daypartOf, isoWeek, parseTimeTag, timeAnalysis } from "./timeAnalysis";
import { netConsumptionP } from "./rules";

/** One Transactions row (A–O). */
function T(date: string, amount: unknown, category: string, notes: string, o: { split?: string; his?: number; attr?: string; merchant?: string } = {}) {
  return [date, amount, o.merchant ?? "Shop", category, "HSBC Credit 1111", "", notes, o.split ?? "", "", o.his ?? "", "", "", "", "", o.attr ?? ""];
}
function sheet(txns: unknown[][], refunds: Array<[string, number, number | ""]> = []): Model {
  const raw = structuredClone(FIXTURE_SHEET);
  raw.transactions = txns.map((v, i) => ({ row: i + 2, v })) as never;
  raw.income = {
    header: ["Date", "Amount", "Type", "From", "Notes", "matched recovery (Transactions row)"],
    rows: refunds.map(([d, a, r], i) => ({ row: i + 2, v: [d, a, "refund", "Shop", "refund", r] })),
  } as never;
  raw.splits = [] as never;
  return parseSheet(raw, { userName: "Vishu" });
}
const NOV = customPeriod("2026-11-01", "2026-11-30");
const TODAY = "2026-11-30";
const ALL = { category: null, kind: "all" as const };

describe("time tokens", () => {
  it("accepts only [time HH:MM <kind> IST] in 24-hour form", () => {
    expect(parseTimeTag("Uber [time 12:28 trip-start IST]")).toEqual({ status: "verified", tag: { minutes: 748, hhmm: "12:28", kind: "trip-start" } });
    expect(parseTimeTag("[time 00:00 order IST]")).toMatchObject({ status: "verified", tag: { minutes: 0 } });
    expect(parseTimeTag("[time 23:59 transaction IST]")).toMatchObject({ status: "verified", tag: { minutes: 1439, kind: "transaction" } });
  });
  it("never reads [alert …] or [delivered …] as a spending time", () => {
    expect(parseTimeTag("[alert 12:20 IST]")).toEqual({ status: "none" });
    expect(parseTimeTag("[delivered 21:14 IST] [alert ~01:38 IST]")).toEqual({ status: "none" });
  });
  it("treats malformed or ambiguous tokens as unknown", () => {
    for (const bad of ["[time 9:30 order IST]", "[time 24:00 order IST]", "[time 12:60 order IST]", "[time 12:30 order]", "[time 12:30 pickup IST]", "[time 12:30 pm order IST]", "[time ~12:30 order IST]", "[time 12:30 order UTC]"]) {
      expect(parseTimeTag(bad).status, bad).toBe("malformed");
    }
    expect(parseTimeTag("[time 10:00 order IST] [time 10:05 transaction IST]").status).toBe("conflict");
    expect(parseTimeTag("no tags").status).toBe("none");
    expect(parseTimeTag("").status).toBe("none");
  });
});

describe("dayparts", () => {
  it("boundaries: night 21:00–00:59 (crosses 00:00), midnight 01:00–05:59, morning from 06:00", () => {
    const at = (h: number, m = 0) => daypartOf(h * 60 + m);
    expect([at(4, 59), at(5), at(11, 59), at(12), at(16, 59), at(17), at(20, 59), at(21), at(23, 59), at(0)]).toEqual([
      "midnight", "midnight", "morning", "afternoon", "afternoon", "evening", "evening", "night", "night", "night",
    ]);
    expect([at(0, 59), at(1), at(5, 59), at(6)]).toEqual(["night", "midnight", "midnight", "morning"]);
  });
  it("a 01:09 expense stays on its own date (no shift to the previous day)", () => {
    const m = sheet([T("2026-11-16", 200, "local travel", "[time 01:09 trip-start IST]")]);
    const a = timeAnalysis(m, NOV, TODAY, ALL);
    expect(a.daily.find((d) => d.date === "2026-11-16")!.p).toBe(20000);
    expect(a.daily.find((d) => d.date === "2026-11-15")!.p).toBe(0);
    expect(a.dayparts.find((d) => d.id === "midnight")!.p).toBe(20000);
    expect(a.dayparts.find((d) => d.id === "night")!.p).toBe(0);
    expect(a.hourly[1].p).toBe(20000);
  });
});

describe("ISO weeks", () => {
  it("Monday start and ISO week-year at year boundaries", () => {
    expect(isoWeek("2026-11-16").key).toBe("2026-W47"); // Monday
    expect(isoWeek("2026-11-15").key).toBe("2026-W46"); // Sunday
    expect(isoWeek("2025-12-29").key).toBe("2026-W01"); // Monday before New Year belongs to 2026
    expect(isoWeek("2027-01-01").key).toBe("2026-W53"); // Friday 1 Jan 2027 belongs to 2026's week 53
    expect(isoWeek("2027-01-04").key).toBe("2027-W01");
    expect(isoWeek("2021-01-03").key).toBe("2020-W53");
    expect(isoWeek("2024-12-30").key).toBe("2025-W01");
  });
  it("weeks across a year end keep their ISO week-year and mark partial weeks", () => {
    const m = sheet([T("2026-12-31", 100, "shopping", ""), T("2027-01-02", 50, "shopping", ""), T("2027-01-04", 10, "shopping", "")]);
    const a = timeAnalysis(m, customPeriod("2026-12-28", "2027-01-05"), "2027-01-05", ALL);
    expect(a.weeks.map((w) => [w.key, w.p, w.partial])).toEqual([
      ["2026-W53", 15000, false],
      ["2027-W01", 1000, true],
    ]);
  });
});

describe("timeAnalysis reuses the dashboard's calculation", () => {
  const rows = [
    T("2026-11-02", 300, "food & delivery", "Swiggy [time 13:05 order IST]"), // row 2
    T("2026-11-03", 1000, "food (dining out)", "[time 20:10 transaction IST]", { split: "Y", his: 400 }), // row 3: split, my share 400
    T("2026-11-04", 500, "excluded (brother's)", "[time 09:00 order IST]"), // row 4: excluded
    T("2026-11-04", 250, "local travel", "[time 01:09 trip-start IST]", { attr: "excluded - not paid by him" }), // row 5: excluded via attribution
    T("2026-11-05", 999, "transfers", "CC bill [time 10:00 transaction IST]"), // row 6: transfer
    T("2026-11-06", 200, "shopping", "[alert 15:00 IST]"), // row 7: alert only → unknown
    T("2026-11-07", 150, "shopping", "[time 7:30 order IST]", { attr: "attribution pending - check" }), // row 8: malformed + pending
    T("2026-11-08", "USD 23.60", "subscriptions", "[time 11:00 transaction IST]"), // row 9: foreign amount
  ];
  const m = sheet(rows, [["2026-11-09", 100, 2], ["2026-11-09", 500, 4]]); // refund on row 2 counts; refund on the brother's row is ignored

  it("gross − refunds equals the Overview total", () => {
    const a = timeAnalysis(m, NOV, TODAY, ALL);
    const o = overview(m, NOV, TODAY);
    expect(a.grossP).toBe(o.grossP);
    expect(a.grossP).toBe(30000 + 40000 + 20000 + 15000);
    expect(a.refundsP).toBe(10000);
    expect(a.netP).toBe(o.totalP);
    expect(a.netP).toBe(netConsumptionP(m, { start: NOV.start, end: TODAY }));
    expect(a.daily.reduce((s, d) => s + d.p, 0)).toBe(a.grossP);
    expect(a.weeks.reduce((s, d) => s + d.p, 0)).toBe(a.grossP);
    expect(a.weekdays.reduce((s, d) => s + d.p, 0)).toBe(a.grossP);
  });

  it("uses my split share, skips excluded rows and transfers, and buckets only verified times", () => {
    const a = timeAnalysis(m, NOV, TODAY, ALL);
    expect(a.timed).toEqual({ p: 70000, count: 2 });
    expect(a.hourly[13].p).toBe(30000);
    expect(a.hourly[20].p).toBe(40000); // split share, not the ₹1,000 bill
    expect(a.unknown).toMatchObject({ p: 35000, count: 2, malformed: 1, conflict: 0 });
    expect(a.timed.p + a.unknown.p).toBe(a.grossP);
    expect(a.excludedTimed).toBe(1); // transfers only; brother's/not-mine rows never enter the app
    expect(a.attributionPending).toEqual({ count: 1, p: 15000 });
  });

  it("never reads USD as rupees; reports missing INR separately", () => {
    const a = timeAnalysis(m, NOV, TODAY, ALL);
    expect(a.missingInr).toEqual([{ row: 9, merchant: "Shop", amount: "USD 23.60", date: "2026-11-08" }]);
    expect(a.hourly[11].count).toBe(0);
    expect(a.coverage).toMatchObject({ timedCount: 2, totalCount: 5, timedP: 70000, totalP: 105000, missingInrCount: 1 });
  });

  it("coverage respects the category and kind filters", () => {
    const food = timeAnalysis(m, NOV, TODAY, { category: "all food", kind: "all" });
    expect(food.grossP).toBe(categoryView(m, "all food", NOV, TODAY).totalP);
    expect(food.refundsP).toBeNull();
    expect(food.coverage).toMatchObject({ timedCount: 2, totalCount: 2, countPct: 100 });
    const shopping = timeAnalysis(m, NOV, TODAY, { category: "shopping", kind: "all" });
    expect(shopping.coverage).toMatchObject({ timedCount: 0, totalCount: 2, amountPct: 0 });
    const orders = timeAnalysis(m, NOV, TODAY, { category: null, kind: "order" });
    expect(orders.timed).toEqual({ p: 30000, count: 1 });
    expect(orders.otherKind).toEqual({ p: 40000, count: 1 });
    expect(orders.byKind.transaction.p).toBe(40000);
  });

  it("weekday averages divide by how many of that weekday the period had", () => {
    const a = timeAnalysis(m, customPeriod("2026-11-02", "2026-11-15"), TODAY, ALL);
    const mon = a.weekdays[0];
    expect(mon.days).toBe(2);
    expect(mon.p).toBe(30000);
    expect(mon.avgPerDayP).toBe(15000);
  });

  it("flags sparse data", () => {
    expect(timeAnalysis(m, NOV, TODAY, ALL).sparse).toBe(true);
  });
});
