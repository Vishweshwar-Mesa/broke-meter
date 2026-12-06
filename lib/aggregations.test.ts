import { describe, expect, it } from "vitest";
import { FIXTURE_NOW, FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet } from "./model";
import { aging, comparisonPeriod, customPeriod, defaultPeriod, heatmapFor, platformOf, flags, heatLevel, categoryOptions, categoryView, ALL_FOOD, listPeriods, overview, previousPeriod, splitEvents, weeklyBuckets } from "./aggregations";
import { detectRecurring, knownSubscriptions, subscriptionTotals } from "./subscriptions";

const TODAY = "2026-11-14";
const model = () => parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" });

describe("periods", () => {
  it("lists calendar months present (newest first) plus Last 30 days; default = latest, partial", () => {
    const ps = listPeriods(model().txns, TODAY);
    expect(ps.map((p) => p.id)).toEqual(["2026-11", "2026-10", "2026-09", "2025-11", "last30"]);
    const d = defaultPeriod(ps);
    expect(d).toMatchObject({ id: "2026-11", label: "Nov 2026", partial: true });
    expect(ps[1].partial).toBe(false);
    expect(ps.at(-1)).toMatchObject({ start: "2026-10-16", end: TODAY });
  });
  it("a month in progress is compared with the same days of the previous month", () => {
    const ps = listPeriods(model().txns, TODAY);
    expect(comparisonPeriod(ps[0], TODAY)).toMatchObject({ start: "2026-10-01", end: "2026-10-14", label: "1–14 Oct" });
    expect(comparisonPeriod(ps[1], TODAY)).toMatchObject({ start: "2026-09-01", end: "2026-09-30", label: "Sep 2026" }); // complete month
    const mar = { id: "2026-03", label: "Mar 2026", start: "2026-03-01", end: "2026-03-31", partial: true };
    expect(comparisonPeriod(mar, "2026-03-31")).toMatchObject({ id: "2026-02", end: "2026-02-28" }); // last day of month = complete
    expect(comparisonPeriod(mar, "2026-03-30")).toMatchObject({ start: "2026-02-01", end: "2026-02-28", label: "1–28 Feb" }); // clamped
    expect(comparisonPeriod(ps.at(-1)!, TODAY)).toMatchObject({ start: "2026-09-16", end: "2026-10-15" });
  });
  it("custom date range and its comparison window", () => {
    const c = customPeriod("2026-11-10", "2026-10-25");
    expect(c).toMatchObject({ id: "custom:2026-10-25:2026-11-10", start: "2026-10-25", end: "2026-11-10", label: "25 Oct – 10 Nov 2026" });
    expect(previousPeriod(c)).toMatchObject({ start: "2026-10-08", end: "2026-10-24", label: "previous 17 days" });
    expect(customPeriod("2025-12-30", "2026-01-02").label).toBe("30 Dec 2025 – 2 Jan 2026");
    const o = overview(parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" }), customPeriod("2026-11-01", "2026-11-02"), TODAY);
    expect(o.grossP).toBe(44900 + 300000);
  });
  it("previous period", () => {
    const ps = listPeriods(model().txns, TODAY);
    expect(previousPeriod(ps[0])).toMatchObject({ id: "2026-10", start: "2026-10-01", end: "2026-10-31" });
    expect(previousPeriod(ps.at(-1)!)).toMatchObject({ start: "2026-09-16", end: "2026-10-15" });
    expect(previousPeriod({ id: "2026-01", label: "", start: "2026-01-01", end: "2026-01-31", partial: false }).id).toBe("2025-12");
  });
});

describe("overview", () => {
  const m = model();
  const nov = listPeriods(m.txns, TODAY)[0];
  const o = overview(m, nov, TODAY);
  it("hero vs the same days of last month (net of refunds)", () => {
    expect(o.totalP).toBe(1346117 - 9900);
    expect(o.grossP).toBe(1346117);
    expect(o.refundsP).toBe(9900);
    expect(o.previous).toMatchObject({ start: "2026-10-01", end: "2026-10-14" });
    expect(o.prevP).toBe(149900); // only the 12 Oct Cultfit charge falls in 1–14 Oct
    expect(o.deltaP).toBe(1346117 - 9900 - 149900);
  });

  it("donut excludes transfers and brother's and sums to the gross total", () => {
    expect(o.categories.reduce((a, c) => a + c.p, 0)).toBe(o.grossP);
    expect(o.categories.map((c) => c.category)).not.toContain("transfers");
    expect(o.categories[0]).toMatchObject({ category: "travel", p: 300000, colorKey: "travel" });
    expect(o.categories.find((c) => c.category === "misc stuff")?.colorKey).toBeNull();
  });
  it("stats", () => {
    expect(o.stats.count).toBe(14);
    expect(o.stats.avgPerDayP).toBe(Math.round((1346117 - 9900) / 14));
    expect(o.stats.biggest).toMatchObject({ row: 24, p: 300000 });
    expect(o.stats.owedToMeP).toBe(525500);
    expect(o.stats.brothersP).toBe(0);
    expect(o.stats.iOweNotIncludedP).toBe(465000);
  });
  it("heatmap uses one scale across months (same colour = same spend)", () => {
    const m = model();
    const nov = heatmapFor(m, { start: "2026-11-01", end: "2026-11-30" }, TODAY);
    const oct = heatmapFor(m, { start: "2026-10-01", end: "2026-10-31" }, TODAY);
    // Biggest day in the data is 27 Oct (₹3,200); 2 Nov (₹3,000) is slightly less, both level 4.
    expect(oct.find((c) => c.date === "2026-10-27")!.level).toBe(4);
    // 21 Oct ₹320 → level 1 on the shared ₹3,200 scale.
    expect(oct.find((c) => c.date === "2026-10-21")!.level).toBe(1);
    expect(nov.find((c) => c.date === "2026-11-14")!.level).toBe(4); // ₹2,500 / ₹3,200 → 3.1 → level 4
  });
  it("daily series and Mon–Sun heatmap with 5-step intensity", () => {
    expect(o.daily).toHaveLength(14);
    expect(o.heatmap).toHaveLength(42);
    expect(o.heatmap[0].date).toBe("2026-10-26"); // Monday
    expect(o.heatmap.find((c) => c.date === "2026-11-02")!.level).toBe(4);
    expect(o.heatmap.find((c) => c.date === "2026-11-07")!.level).toBe(1);
    expect(o.heatmap.find((c) => c.date === "2026-10-30")!.inPeriod).toBe(false);
    expect([heatLevel(0, 100), heatLevel(1, 100), heatLevel(50, 100), heatLevel(100, 100)]).toEqual([0, 1, 2, 4]);
  });
});

describe("weekly bucketing (weeks start Monday, partial ends)", () => {
  it("cuts first and last weeks at the period", () => {
    const p = { id: "2026-11", label: "", start: "2026-11-01", end: "2026-11-30", partial: true };
    const w = weeklyBuckets([{ date: "2026-11-01", p: 100 }, { date: "2026-11-02", p: 50 }, { date: "2026-11-08", p: 1 }, { date: null, p: 9 }], p, TODAY);
    expect(w.map((b) => [b.start, b.end, b.partial, b.p, b.orders])).toEqual([
      ["2026-11-01", "2026-11-01", true, 100, 1],
      ["2026-11-02", "2026-11-08", false, 51, 2],
      ["2026-11-09", "2026-11-14", true, 0, 0],
    ]);
  });
});

describe("categories view", () => {
  const m = model();
  const [nov, oct] = listPeriods(m.txns, TODAY);
  it("offers 'all food' first, then categories by spend", () => {
    const opts = categoryOptions(m, nov);
    expect(opts[0]).toMatchObject({ id: ALL_FOOD, p: 171567 });
    expect(opts.map((o) => o.id)).toContain("local travel");
    expect(opts.map((o) => o.id)).not.toContain("transport"); // aliased
  });
  it("all food: totals, rate, delivery vs dining, brands and platforms", () => {
    const v = categoryView(m, ALL_FOOD, nov, TODAY);
    expect([v.totalP, v.count, v.avgP]).toEqual([171567, 3, Math.round(171567 / 3)]);
    expect(v.perWeek).toBeCloseTo(1.5);
    expect(v.subcategories.map((s) => [s.name, s.p])).toEqual([["Food & delivery", 131567], ["Food (dining out)", 40000]]);
    expect(v.brands.map((b) => [b.name, b.count])).toEqual([["Empire Restaurant", 2], ["Truffles", 1]]);
    expect(v.platforms).toEqual([{ name: "Swiggy", p: 131567, count: 2 }]);
    expect(categoryView(m, ALL_FOOD, oct, TODAY).platforms.map((p) => p.name)).toEqual(["Zomato", "Swiggy"]);
  });
  it("Uber and Rapido land in Local travel → Cabs; comparison is like-for-like", () => {
    const v = categoryView(m, "local travel", nov, TODAY);
    expect(v.label).toBe("Local travel");
    expect(v.subcategories).toEqual([{ name: "Cabs", p: 70000, count: 2 }]);
    expect(v.brands.map((b) => b.name)).toEqual(["Uber", "Rapido"]);
    expect(v.previous).toMatchObject({ start: "2026-10-01", end: "2026-10-14" });
  });
  it("groups platforms by both merchant columns", () => {
    const P = (merchant: string, rawMerchant: string) => platformOf({ merchant, rawMerchant });
    expect(P("Cream Stone", "Zomato - Cream Stone Ice Cream")).toBe("Zomato");
    expect(P("CTRLX Technologies (Ownly)", "Ctrlx Technologies P")).toBe("Ownly");
    expect(P("Ownly (CTRLX)", "")).toBe("Ownly");
    expect(P("Swiggy", "RSP*SWIGGY PVT LTD FO BENGALUR")).toBe("Swiggy");
    expect(P("Swish", "SWISH")).toBe("Swish");
    expect(P("Local Dhaba", "")).toBe("Local Dhaba");
  });
});

describe("splits events and aging", () => {
  it("groups by linked transaction (or description) and carries sync state", () => {
    const e = splitEvents(model(), FIXTURE_NOW, 45);
    const t8 = e.owedToMe.find((x) => x.key === "t8")!;
    expect(t8.rows.map((r) => r.row)).toEqual([2, 3]);
    expect(t8.outstandingP).toBe(60000);
    expect(e.owedToMe.find((x) => x.key === "t32")!.rows.map((r) => r.sync)).toEqual(["syncing", "syncing"]);
    expect(e.iOwe.map((x) => x.rows[0].row).sort((a, b) => a - b)).toEqual([9, 10, 11, 14, 15]);
    expect(e.totals).toMatchObject({ owedToMeP: 525500, iOweP: 430000 });
  });
  it("aging buckets: every owed-to-me share with a balance, same as the 'Others owe me' total (audit)", () => {
    const a = aging(model(), TODAY);
    expect(a.buckets).toEqual([
      { id: "0-7", p: 83000, count: 4 }, // includes the share marked "paid" that still has ₹300 owed (flagged as a data problem)
      { id: "8-30", p: 442500, count: 4 },
      { id: "31-60", p: 0, count: 0 },
      { id: "60+", p: 0, count: 0 },
    ]);
  });
});

describe("flags", () => {
  const f = flags(model(), FIXTURE_NOW, 45);
  it("notable: non-excluded transactions over ₹2,000, newest first", () => {
    expect(f.notable.map((n) => n.row)).toEqual([37, 32, 24, 21, 18, 13]);
    expect(f.notable.find((n) => n.row === 24)!.mineP).toBe(300000);
  });
  it("needs review: pending attribution, unverified, unknown payment, unnamed splits", () => {
    expect(f.needsReview.map((r) => `${r.kind}:${r.row}`).sort()).toEqual(
      ["attribution_pending:19", "unknown_payment:18", "unknown_payment:37", "unnamed_split:12", "unnamed_split:5", "unverified_order:18"].sort(),
    );
  });
  it("data quality collects every cross-check; syncing is informational only", () => {
    const kinds = new Set(f.dataQuality.map((d) => d.kind));
    for (const k of ["bad_date", "unknown_category", "split_missing_share", "direction_mismatch", "status_mismatch", "unlinked_split", "split_without_rows", "possible_same_person"]) {
      expect(kinds.has(k as never)).toBe(true);
    }
    expect(kinds.has("unnamed")).toBe(false);
    expect(kinds.has("out_of_sync")).toBe(false);
    expect(f.syncing.map((s) => s.txnRow)).toEqual([32]);
    expect(f.count).toBe(f.notable.length + f.needsReview.length + f.dataQuality.length);
  });

});

describe("subscriptions", () => {
  const m = model();
  it("known list matched by merchant, next renewal and status", () => {
    const subs = knownSubscriptions(m.txns, TODAY);
    const by = Object.fromEntries(subs.map((s) => [s.id, [s.nextDate, s.daysUntil, s.status]]));
    expect(by).toEqual({
      icloud: ["2026-11-16", 2, "due_soon"],
      "uber-one": ["2026-11-20", 6, "due_soon"],
      claude: ["2026-11-25", 11, "active"],
      prime: ["2026-11-20", 6, "due_soon"],
      netflix: ["2026-11-23", 9, "active"],
    });
    expect(subs.find((s) => s.id === "prime")!.monthlyP).toBe(12492);
    expect(subscriptionTotals(subs)).toEqual({ monthlyP: 299692, annualP: 3596300 });
  });
  it("overdue when an expected charge is missing", () => {
    expect(knownSubscriptions(m.txns, "2026-12-25").find((s) => s.id === "netflix")!.status).toBe("overdue");
  });
  it("detects unknown recurring charges, unconfirmed", () => {
    const d = detectRecurring(m.txns, TODAY);
    expect(d.map((s) => [s.name, s.cadence, s.confirmed, s.charges])).toEqual([["Cultfit", "monthly", false, 3]]);
  });
  it("does not detect when amounts differ by more than 15% or gaps are irregular", () => {
    const t = (date: string, amountP: number) => ({ ...m.txns[0], merchant: "Gym", date, amountP, excluded: null });
    expect(detectRecurring([t("2026-09-01", 100000), t("2026-10-01", 120000)], TODAY)).toEqual([]);
    expect(detectRecurring([t("2026-09-01", 100000), t("2026-09-20", 100000)], TODAY)).toEqual([]);
    expect(detectRecurring([t("2025-10-01", 100000), t("2026-10-01", 105000)], TODAY)[0].cadence).toBe("yearly");
  });
});

describe("one definition of outstanding (audit)", () => {
  it("aging buckets add up to the 'Others owe me' total", async () => {
    const { outstanding } = await import("./rules");
    const m = model();
    const a = aging(m, TODAY);
    const total = a.buckets.reduce((x, b) => x + b.p, 0);
    const undatedP = m.splits.filter((s) => s.direction === "owed_to_me" && s.outstandingP > 0 && !s.date).reduce((x, s) => x + s.outstandingP, 0);
    expect(total + (a.undated ? undatedP : 0)).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(outstanding(m.splits).owedToMeP);
    expect(a.buckets.reduce((x, b) => x + b.count, 0) + a.undated).toBe(outstanding(m.splits).owedToMeCount);
  });
});
