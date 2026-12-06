/** Eval cases: time (audit P2: evals to ~300 with a maker-checker). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import { daypartOf, isoWeek, parseTimeTag, timeAnalysis, DAYPARTS, MIN_TIMED_FOR_TREND } from "../timeAnalysis";
import { addMonths, addYears, dateLabel, dateRange, diffDays, istDate, istMinutes, monthEnd, monthKey, monthLabel, parseDateCell, parseHHMM, weekday } from "../dates";
import { customPeriod } from "../aggregations";
import { parseSheet, type Model } from "../model";
import { FIXTURE_SHEET } from "../fixtures/sheet";

/** One Transactions row (A–O), same shape as lib/timeAnalysis.test.ts. */
const T = (date: string, amount: unknown, notes: string, category = "shopping", attr = "") =>
  [date, amount, "Shop", category, "HSBC Credit 1111", "", notes, "", "", "", "", "", "", "", attr];
function sheet(txns: unknown[][]): Model {
  const raw = structuredClone(FIXTURE_SHEET);
  raw.transactions = txns.map((v, i) => ({ row: i + 2, v })) as never;
  raw.income = { header: ["Date", "Amount", "Type", "From", "Notes", "matched recovery (Transactions row)"], rows: [] } as never;
  raw.splits = [] as never;
  return parseSheet(raw, { userName: "Vishu" });
}
const ALL = { category: null, kind: "all" as const };
const NOV = customPeriod("2026-11-01", "2026-11-30");
const ta = (rows: unknown[][], p = NOV, today = "2026-11-30", f: { category: string | null; kind: "all" | "order" | "transaction" | "trip-start" } = ALL) => timeAnalysis(sheet(rows), p, today, f);
const dp = (a: ReturnType<typeof ta>, id: string) => a.dayparts.find((d) => d.id === id)!;
const day = (a: ReturnType<typeof ta>, d: string) => a.daily.find((x) => x.date === d);
const v = (s: string) => { const t = parseTimeTag(s); return t.status === "verified" ? t.tag : null; };
const hm = (h: number, m = 0) => daypartOf(h * 60 + m);

export const TIME_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Time tag format: case, whitespace, seconds, kinds */
  { point: "Time tag format", kind: "deep valid", input: "[TIME 09:15 ORDER ist]", expected: "Verified 09:15, kind 'order'", assertion: "Tag word, kind and zone are case-insensitive; kind is normalised to lower case", severity: "high", assert: "hard",
    run: () => { const t = v("[TIME 09:15 ORDER ist]"); return t?.minutes === 555 && t.kind === "order" && t.hhmm === "09:15"; } },
  { point: "Time tag format", kind: "deep valid", input: "'[ time  18:40   transaction IST ]' (extra spaces)", expected: "Verified 18:40, transaction", assertion: "Extra spaces inside the brackets are collapsed, not treated as a different tag", severity: "high", assert: "hard",
    run: () => { const t = v("[ time  18:40   transaction IST ]"); return t?.minutes === 1120 && t.kind === "transaction"; } },
  { point: "Time tag format", kind: "deep invalid", input: "[time 12:28:30 order IST] (seconds)", expected: "Malformed → unknown", assertion: "Only HH:MM; a seconds field is not trimmed into a time", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 12:28:30 order IST]").status === "malformed" },
  { point: "Time tag format", kind: "deep invalid", input: "[time 12:28 delivered IST]", expected: "Malformed → unknown", assertion: "Delivery is not an allowed kind (only order, transaction, trip-start)", severity: "critical", assert: "hard",
    run: () => parseTimeTag("[time 12:28 delivered IST]").status === "malformed" },
  { point: "Time tag format", kind: "deep invalid", input: "[time 12:28 alert IST]", expected: "Malformed → unknown", assertion: "An alert time disguised as a time tag is still refused", severity: "critical", assert: "hard",
    run: () => parseTimeTag("[time 12:28 alert IST]").status === "malformed" },
  { point: "Time tag format", kind: "deep invalid", input: "[time 12:28 trip start IST] (no hyphen)", expected: "Malformed → unknown", assertion: "Kind must match exactly; near-misses are not guessed", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 12:28 trip start IST]").status === "malformed" },
  { point: "Time tag format", kind: "deep invalid", input: "[time 12.28 order IST] (dot separator)", expected: "Malformed → unknown", assertion: "Only a colon separates hours and minutes", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 12.28 order IST]").status === "malformed" },
  { point: "Time tag format", kind: "boundary high", input: "[time 23:59 order IST]", expected: "Verified, 1439 minutes, Night", assertion: "Last minute of the day is valid and is Night", severity: "high", assert: "hard",
    run: () => { const t = v("[time 23:59 order IST]"); return t?.minutes === 1439 && daypartOf(t.minutes) === "night"; } },
  { point: "Time tag format", kind: "boundary low", input: "[time 00:00 trip-start IST]", expected: "Verified, 0 minutes, Night", assertion: "00:00 is a real time (not falsy/unknown) and belongs to Night", severity: "high", assert: "hard",
    run: () => { const t = v("[time 00:00 trip-start IST]"); return t !== null && t.minutes === 0 && daypartOf(t.minutes) === "night"; } },
  { point: "Time tag format", kind: "boundary high", input: "[time 23:60 order IST]", expected: "Malformed", assertion: "Minute 60 refused", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 23:60 order IST]").status === "malformed" },
  { point: "Time tag format", kind: "garbage", input: "[time] / [time  ] / [time order IST]", expected: "Malformed (each)", assertion: "An empty or time-less tag is unknown, never 00:00", severity: "high", assert: "hard",
    run: () => ["[time]", "[time  ]", "[time order IST]"].every((s) => parseTimeTag(s).status === "malformed") },
  { point: "Time tag format", kind: "garbage", input: "'[time 12:28 order IST' (no closing bracket)", expected: "No time (unknown)", assertion: "A broken token is not partly read", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 12:28 order IST").status === "none" },
  { point: "Time tag format", kind: "garbage", input: "Two identical [time 10:00 order IST] tags", expected: "Conflict → unknown", assertion: "Duplicate tags are not deduplicated into a guess", severity: "high", assert: "hard",
    run: () => parseTimeTag("[time 10:00 order IST] [time 10:00 order IST]").status === "conflict" },

  /* ---------------------------------------------------------------- Alerts are never spend times */
  { point: "Alert vs time", kind: "deep valid", input: "'[alert 23:10 IST] … [time 14:05 order IST]'", expected: "14:05 order (alert ignored)", assertion: "The alert is context; only the time tag is read, and no conflict is raised", severity: "critical", assert: "hard",
    run: () => { const t = parseTimeTag("[alert 23:10 IST] Swiggy [time 14:05 order IST]"); return t.status === "verified" && t.tag.minutes === 845; } },
  { point: "Alert vs time", kind: "deep invalid", input: "Row ₹200 with only '[alert 15:00 IST]'", expected: "Unknown bucket ₹200; hour 15 empty", assertion: "Alert time never lands in the hourly or daypart chart", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 200, "[alert 15:00 IST]")]); return a.unknown.p === 20000 && a.hourly[15].p === 0 && a.timed.count === 0 && dp(a, "afternoon").p === 0; } },
  { point: "Alert vs time", kind: "boundary high", input: "Row ₹300: '[alert 23:30 IST] [time 08:10 transaction IST]'", expected: "Hour 8 and Morning get ₹300; hour 23 empty", assertion: "When both appear, spend goes to the verified time, not the alert", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 300, "[alert 23:30 IST] [time 08:10 transaction IST]")]); return a.hourly[8].p === 30000 && a.hourly[23].p === 0 && dp(a, "morning").p === 30000 && dp(a, "night").p === 0; } },
  { point: "Alert vs time", kind: "garbage", input: "'[ALERT 12:20 IST] [Delivered 12:50 IST]'", expected: "No time", assertion: "Upper-case alert/delivered tokens are still context only", severity: "critical", assert: "hard",
    run: () => parseTimeTag("[ALERT 12:20 IST] [Delivered 12:50 IST]").status === "none" },

  /* ---------------------------------------------------------------- Daypart edges (each range) */
  { point: "Daypart", kind: "boundary low", input: "06:00 and 05:59", expected: "Morning; Midnight", assertion: "Morning starts exactly at 06:00", severity: "high", assert: "hard",
    run: () => hm(6) === "morning" && hm(5, 59) === "midnight" },
  { point: "Daypart", kind: "boundary high", input: "11:59 and 12:00", expected: "Morning; Afternoon", assertion: "Noon is Afternoon, 11:59 is still Morning", severity: "high", assert: "hard",
    run: () => hm(11, 59) === "morning" && hm(12) === "afternoon" },
  { point: "Daypart", kind: "boundary high", input: "16:59 and 17:00", expected: "Afternoon; Evening", assertion: "Evening starts exactly at 17:00", severity: "high", assert: "hard",
    run: () => hm(16, 59) === "afternoon" && hm(17) === "evening" },
  { point: "Daypart", kind: "boundary high", input: "20:59 and 21:00", expected: "Evening; Night", assertion: "Night starts exactly at 21:00", severity: "high", assert: "hard",
    run: () => hm(20, 59) === "evening" && hm(21) === "night" },
  { point: "Daypart", kind: "deep valid", input: "Every minute 00:00–23:59", expected: "Each minute in exactly one daypart; counts 360/300/240/240/300 (morning, afternoon, evening, night, midnight)", assertion: "Ranges cover the day with no gaps or overlaps (Morning 6h, Afternoon 5h, Evening 4h, Night 4h, Midnight 5h)", severity: "high", assert: "hard",
    run: () => {
      const n: Record<string, number> = {};
      for (let m = 0; m < 1440; m++) {
        const hits = DAYPARTS.filter((d) => (d.from < d.to ? m >= d.from && m < d.to : m >= d.from || m < d.to));
        if (hits.length !== 1 || hits[0]!.id !== daypartOf(m)) return false;
        n[hits[0]!.id] = (n[hits[0]!.id] ?? 0) + 1;
      }
      return n.morning === 360 && n.afternoon === 300 && n.evening === 240 && n.night === 240 && n.midnight === 300;
    } },
  { point: "Daypart", kind: "deep valid", input: "Rows at 20:59 (₹100) and 21:00 (₹200) through the Trends calculation", expected: "Evening ₹100, Night ₹200", assertion: "The full analysis buckets by the same edges as daypartOf", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 100, "[time 20:59 order IST]"), T("2026-11-10", 200, "[time 21:00 order IST]")]); return dp(a, "evening").p === 10000 && dp(a, "night").p === 20000; } },
  { point: "Daypart", kind: "deep invalid", input: "Row at 00:30 on 2026-11-11", expected: "Night bucket, hour 0, kept on 11 Nov", assertion: "Night crossing 00:00 never moves spend to the previous day", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-11", 150, "[time 00:30 order IST]")]); return dp(a, "night").p === 15000 && a.hourly[0].p === 15000 && day(a, "2026-11-11")!.p === 15000 && day(a, "2026-11-10")!.p === 0; } },
  { point: "Daypart", kind: "garbage", input: "DAYPARTS labels and ranges", expected: "Morning 06:00–11:59 … Midnight 01:00–05:59", assertion: "Shown labels match the owner's clock ranges (not meal names)", severity: "low", assert: "hard",
    run: () => DAYPARTS.map((d) => `${d.label} ${d.range}`).join("|") === "Morning 06:00–11:59|Afternoon 12:00–16:59|Evening 17:00–20:59|Night 21:00–00:59|Midnight 01:00–05:59" },

  /* ---------------------------------------------------------------- Kind filter */
  { point: "Kind filter", kind: "deep valid", input: "order 13:00 ₹100, transaction 13:30 ₹200; filter = order", expected: "Hour 13 = ₹100; other kind ₹200", assertion: "Filtered-out kinds are reported separately, not mixed into the chart", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 100, "[time 13:00 order IST]"), T("2026-11-10", 200, "[time 13:30 transaction IST]")], NOV, "2026-11-30", { category: null, kind: "order" }); return a.hourly[13].p === 10000 && a.otherKind.p === 20000 && a.byKind.transaction.p === 20000; } },
  { point: "Kind filter", kind: "deep invalid", input: "Kind filter 'trip-start' with only order rows", expected: "Chart empty; daily total unchanged", assertion: "The kind filter narrows time-of-day only, never the day totals", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 100, "[time 13:00 order IST]")], NOV, "2026-11-30", { category: null, kind: "trip-start" }); return a.timed.count === 0 && day(a, "2026-11-10")!.p === 10000 && a.grossP === 10000; } },

  /* ---------------------------------------------------------------- Day / month placement */
  { point: "Day placement", kind: "deep valid", input: "₹500 on 2026-11-30 at 23:59", expected: "Counted on 30 Nov in the November total", assertion: "Late-night spend stays on its own date and month", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-30", 500, "[time 23:59 order IST]")]); return day(a, "2026-11-30")!.p === 50000 && a.grossP === 50000; } },
  { point: "Day placement", kind: "deep invalid", input: "₹500 on 2026-12-01 at 00:00, November period", expected: "Not in November", assertion: "A 00:00 time does not pull December spend back into November", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-12-01", 500, "[time 00:00 order IST]")], NOV, "2026-12-05"); return a.grossP === 0 && a.timed.count === 0 && day(a, "2026-11-30")!.p === 0; } },
  { point: "Day placement", kind: "boundary high", input: "Row dated after 'today' (period end 30 Nov, today 20 Nov)", expected: "Not counted; daily stops at 20 Nov", assertion: "Future-dated rows are not in the period total", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-25", 900, ""), T("2026-11-20", 100, "")], NOV, "2026-11-20"); return a.grossP === 10000 && a.daily.length === 20 && a.daily.at(-1)!.date === "2026-11-20"; } },
  { point: "Day placement", kind: "boundary low", input: "Period starting after today", expected: "No days, zero total, no crash", assertion: "An empty range is empty, not an error", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-12-05", 100, "")], customPeriod("2026-12-01", "2026-12-31"), "2026-11-17"); return a.daily.length === 0 && a.weeks.length === 0 && a.grossP === 0; } },
  { point: "Day placement", kind: "garbage", input: "Row with an impossible date 2026-02-30", expected: "Not in any day or total", assertion: "A bad date is never rolled into March or a nearby day", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-02-30", 100, "[time 10:00 order IST]")], customPeriod("2026-02-01", "2026-03-31"), "2026-11-17"); return a.grossP === 0 && a.daily.every((d) => d.p === 0) && a.timed.count === 0; } },

  /* ---------------------------------------------------------------- Weekday */
  { point: "Weekday", kind: "deep valid", input: "₹400 on Sun 2026-11-22", expected: "Sun bucket ₹400", assertion: "Weeks run Monday→Sunday; Sunday is the last bucket", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-11-22", 400, "")]); return a.weekdays[6]!.label === "Sun" && a.weekdays[6]!.p === 40000 && a.weekdays[0]!.p === 0; } },
  { point: "Weekday", kind: "boundary high", input: "November 2026 (30 days, starts Sunday)", expected: "Sun and Mon have 5 days; others 4", assertion: "Per-weekday averages divide by the real count of that weekday", severity: "high", assert: "hard",
    run: () => { const a = ta([]); return a.weekdays.map((w) => w.days).join(",") === "5,4,4,4,4,4,5"; } },
  { point: "Weekday", kind: "boundary low", input: "No data", expected: "All averages 0", assertion: "Zero days or zero spend never divides into NaN", severity: "high", assert: "hard",
    run: () => { const a = ta([], customPeriod("2026-12-01", "2026-12-31"), "2026-11-17"); return a.weekdays.every((w) => w.avgPerDayP === 0 && w.days === 0); } },
  { point: "Weekday", kind: "deep valid", input: "weekday('2026-11-16') / weekday('2027-01-01')", expected: "0 (Mon) / 4 (Fri)", assertion: "Weekday index is Monday = 0", severity: "high", assert: "hard",
    run: () => weekday("2026-11-16") === 0 && weekday("2027-01-01") === 4 },

  /* ---------------------------------------------------------------- ISO week */
  { point: "ISO week", kind: "deep valid", input: "1 Jan 2026 (Thursday)", expected: "2026-W01, Mon 29 Dec 2025 – Sun 4 Jan 2026", assertion: "A Thursday 1 Jan makes its week week 1, starting in the old year", severity: "high", assert: "hard",
    run: () => { const w = isoWeek("2026-01-01"); return w.key === "2026-W01" && w.start === "2025-12-29" && w.end === "2026-01-04"; } },
  { point: "ISO week", kind: "deep invalid", input: "1 Jan 2028 (Saturday)", expected: "2027-W52", assertion: "A weekend 1 Jan belongs to the previous ISO year (2027 has no week 53)", severity: "high", assert: "hard",
    run: () => isoWeek("2028-01-01").key === "2027-W52" && isoWeek("2028-01-03").key === "2028-W01" },
  { point: "ISO week", kind: "boundary high", input: "31 Dec 2026 (Thursday)", expected: "2026-W53", assertion: "2026 is a 53-week year", severity: "high", assert: "hard",
    run: () => isoWeek("2026-12-31").key === "2026-W53" && isoWeek("2026-12-28").key === "2026-W53" },
  { point: "ISO week", kind: "boundary high", input: "31 Dec 2032 (Friday; leap year starting Thursday)", expected: "2032-W53", assertion: "Leap year starting Thursday has week 53", severity: "high", assert: "hard",
    run: () => isoWeek("2032-12-31").key === "2032-W53" && isoWeek("2033-01-02").key === "2032-W53" },
  { point: "ISO week", kind: "boundary low", input: "31 Dec 2029 (Monday)", expected: "2030-W01", assertion: "A late-December Monday can start the next year's week 1", severity: "high", assert: "hard",
    run: () => isoWeek("2029-12-31").key === "2030-W01" && isoWeek("2029-12-30").key === "2029-W52" },
  { point: "ISO week", kind: "deep valid", input: "Period 28 Dec 2026 – 3 Jan 2027, spend on 28 Dec and 3 Jan", expected: "One full week 2026-W53 with both amounts", assertion: "A week crossing New Year is not split into two buckets", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-12-28", 100, ""), T("2027-01-03", 50, "")], customPeriod("2026-12-28", "2027-01-03"), "2027-01-10"); return a.weeks.length === 1 && a.weeks[0]!.key === "2026-W53" && a.weeks[0]!.p === 15000 && !a.weeks[0]!.partial; } },
  { point: "ISO week", kind: "boundary low", input: "November 2026 (1 Nov is a Sunday)", expected: "First bucket 2026-W44, 1 day, partial; 6 buckets", assertion: "Month edges produce partial weeks that are labelled as partial", severity: "low", assert: "hard",
    run: () => { const a = ta([]); const w = a.weeks[0]!; return w.key === "2026-W44" && w.start === "2026-11-01" && w.end === "2026-11-01" && w.partial && a.weeks.length === 6 && a.weeks.at(-1)!.partial; } },

  /* ---------------------------------------------------------------- Coverage */
  { point: "Coverage", kind: "deep valid", input: "Timed ₹300 + untimed ₹100", expected: "Amount 75%, count 50%", assertion: "Coverage is the verified-time share of spend, by amount and by count", severity: "high", assert: "hard",
    run: () => { const c = ta([T("2026-11-10", 300, "[time 12:00 order IST]"), T("2026-11-11", 100, "")]).coverage; return c.amountPct === 75 && c.countPct === 50; } },
  { point: "Coverage", kind: "boundary low", input: "No rows at all", expected: "0% / 0%, no NaN", assertion: "No divide by zero when there is nothing to cover", severity: "high", assert: "hard",
    run: () => { const c = ta([]).coverage; return c.amountPct === 0 && c.countPct === 0 && c.totalCount === 0; } },
  { point: "Coverage", kind: "deep invalid", input: "Only a 'USD 23.60' row with a verified time", expected: "Gross ₹0, 0% coverage, 1 missing-INR; hour empty", assertion: "Foreign amounts are never summed as INR or placed on the time chart", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", "USD 23.60", "[time 11:00 transaction IST]", "subscriptions")]); return a.grossP === 0 && a.hourly[11].p === 0 && a.timed.count === 0 && a.coverage.amountPct === 0 && a.coverage.totalCount === 1 && a.coverage.missingInrCount === 1; } },
  { point: "Coverage", kind: "boundary high", input: "Every row timed", expected: "100% by amount and count", assertion: "Full coverage reads 100, not more", severity: "high", assert: "hard",
    run: () => { const c = ta([T("2026-11-10", 120, "[time 09:00 order IST]"), T("2026-11-12", 80, "[time 22:00 transaction IST]")]).coverage; return c.amountPct === 100 && c.countPct === 100; } },
  { point: "Coverage", kind: "garbage", input: "One malformed, one conflict, one alert-only row", expected: "Unknown = 3 (malformed 1, conflict 1); timed 0", assertion: "Every non-verified row is counted in unknown with its reason", severity: "high", assert: "hard",
    run: () => { const a = ta([T("2026-11-10", 10, "[time 7:30 order IST]"), T("2026-11-10", 20, "[time 10:00 order IST] [time 11:00 order IST]"), T("2026-11-10", 30, "[alert 09:00 IST]")]); return a.unknown.count === 3 && a.unknown.malformed === 1 && a.unknown.conflict === 1 && a.unknown.p === 6000 && a.timed.count === 0; } },
  { point: "Coverage", kind: "deep valid", input: "Timed + unknown rows", expected: "timed + unknown = gross", assertion: "Nothing is lost or double-counted between time buckets", severity: "critical", assert: "hard",
    run: () => { const a = ta([T("2026-11-03", 75, "[time 19:00 order IST]"), T("2026-11-04", 25, "[alert 19:00 IST]"), T("2026-11-05", 40, "")]); return a.timed.p + a.unknown.p === a.grossP && a.grossP === 14000 && a.daily.reduce((s, d) => s + d.p, 0) === a.grossP; } },
  { point: "Coverage", kind: "boundary low", input: `${MIN_TIMED_FOR_TREND - 1} timed rows (100% coverage)`, expected: "Sparse (early data)", assertion: "Under the minimum timed count, results are not shown as a trend", severity: "low", assert: "hard",
    run: () => ta(Array.from({ length: MIN_TIMED_FOR_TREND - 1 }, () => T("2026-11-10", 10, "[time 12:00 order IST]"))).sparse === true },
  { point: "Coverage", kind: "boundary high", input: `${MIN_TIMED_FOR_TREND} timed rows (100% coverage)`, expected: "Not sparse", assertion: "At the minimum with full coverage it is a trend", severity: "low", assert: "hard",
    run: () => ta(Array.from({ length: MIN_TIMED_FOR_TREND }, () => T("2026-11-10", 10, "[time 12:00 order IST]"))).sparse === false },

  /* ---------------------------------------------------------------- Month length and month arithmetic */
  { point: "Month length", kind: "deep valid", input: "monthEnd('2028-02') (leap)", expected: "2028-02-29", assertion: "Leap February has 29 days", severity: "critical", assert: "hard", run: () => monthEnd("2028-02") === "2028-02-29" },
  { point: "Month length", kind: "deep invalid", input: "monthEnd('2027-02')", expected: "2027-02-28", assertion: "Non-leap February has 28 days", severity: "critical", assert: "hard", run: () => monthEnd("2027-02") === "2027-02-28" },
  { point: "Month length", kind: "boundary high", input: "monthEnd('2100-02') / monthEnd('2000-02')", expected: "28th / 29th", assertion: "Century rule: 2100 is not leap, 2000 is", severity: "low", assert: "hard", run: () => monthEnd("2100-02") === "2100-02-28" && monthEnd("2000-02") === "2000-02-29" },
  { point: "Month length", kind: "boundary low", input: "dateRange over Feb 2028 / Feb 2027", expected: "29 / 28 days", assertion: "Daily charts list every day of the month exactly once", severity: "critical", assert: "hard",
    run: () => dateRange("2028-02-01", monthEnd("2028-02")).length === 29 && dateRange("2027-02-01", monthEnd("2027-02")).length === 28 },
  { point: "Month length", kind: "garbage", input: "dateRange('2026-11-05', '2026-11-01') (reversed)", expected: "[] (no loop)", assertion: "A reversed range is empty, not infinite or negative", severity: "high", assert: "hard", run: () => dateRange("2026-11-05", "2026-11-01").length === 0 },
  { point: "Add months", kind: "deep valid", input: "31 Jan 2026 + 1 month", expected: "28 Feb 2026", assertion: "Day is clamped to the month end, never overflows into March", severity: "critical", assert: "hard", run: () => addMonths("2026-01-31", 1) === "2026-02-28" },
  { point: "Add months", kind: "deep valid", input: "31 Jan 2028 + 1 month", expected: "29 Feb 2028", assertion: "Clamps to the leap day in a leap year", severity: "critical", assert: "hard", run: () => addMonths("2028-01-31", 1) === "2028-02-29" },
  { point: "Add months", kind: "deep invalid", input: "31 May 2026 + 1 month", expected: "30 Jun 2026 (not 1 Jul)", assertion: "30-day months clamp too", severity: "critical", assert: "hard", run: () => addMonths("2026-05-31", 1) === "2026-06-30" },
  { point: "Add months", kind: "boundary high", input: "31 Dec 2026 + 2 months", expected: "28 Feb 2027", assertion: "Year rollover and clamping together", severity: "critical", assert: "hard", run: () => addMonths("2026-12-31", 2) === "2027-02-28" },
  { point: "Add months", kind: "boundary low", input: "31 Mar 2026 − 1 month; 15 Jan 2026 − 1 month", expected: "28 Feb 2026; 15 Dec 2025", assertion: "Negative months clamp and cross the year backwards", severity: "critical", assert: "hard", run: () => addMonths("2026-03-31", -1) === "2026-02-28" && addMonths("2026-01-15", -1) === "2025-12-15" },
  { point: "Add months", kind: "deep valid", input: "29 Feb 2028 + 1 year / + 4 years", expected: "28 Feb 2029 / 29 Feb 2032", assertion: "Leap day clamps in non-leap years and survives in leap years", severity: "critical", assert: "hard", run: () => addYears("2028-02-29", 1) === "2029-02-28" && addYears("2028-02-29", 4) === "2032-02-29" },

  /* ---------------------------------------------------------------- Day counting and IST */
  { point: "Day count", kind: "deep valid", input: "diffDays 28 Feb → 1 Mar in 2028 / 2027", expected: "2 / 1", assertion: "Leap day is counted", severity: "critical", assert: "hard", run: () => diffDays("2028-02-28", "2028-03-01") === 2 && diffDays("2027-02-28", "2027-03-01") === 1 },
  { point: "Day count", kind: "boundary high", input: "diffDays 31 Dec 2026 → 1 Jan 2027; 1 Jan → 31 Dec 2028", expected: "1; 365", assertion: "Year boundaries and leap years count whole days", severity: "high", assert: "hard", run: () => diffDays("2026-12-31", "2027-01-01") === 1 && diffDays("2028-01-01", "2028-12-31") === 365 },
  { point: "Day count", kind: "boundary low", input: "diffDays same day; reversed", expected: "0; negative", assertion: "No off-by-one or absolute-value surprises", severity: "high", assert: "hard", run: () => diffDays("2026-11-17", "2026-11-17") === 0 && diffDays("2026-11-17", "2026-11-10") === -7 },
  { point: "IST day", kind: "boundary high", input: "Instant 2026-11-16T18:29:59Z", expected: "2026-11-16 IST, 23:59", assertion: "Last IST second of the day stays on that day", severity: "critical", assert: "hard",
    run: () => { const d = new Date("2026-11-16T18:29:59Z"); return istDate(d) === "2026-11-16" && istMinutes(d) === 1439; } },
  { point: "IST day", kind: "boundary low", input: "Instant 2026-12-31T18:30:00Z", expected: "2027-01-01 IST, 00:00", assertion: "UTC evening of 31 Dec is already New Year in IST (month and year change)", severity: "critical", assert: "hard",
    run: () => { const d = new Date("2026-12-31T18:30:00Z"); return istDate(d) === "2027-01-01" && istMinutes(d) === 0 && monthKey(istDate(d)) === "2027-01"; } },
  { point: "IST day", kind: "deep valid", input: "Date cell '2026-11-16T23:59:00Z' (and '2026-11-16T10:00', no zone)", expected: "2026-11-17 IST; the zoneless one keeps 2026-11-16", assertion: "An instant goes to its IST calendar day; a local time with no zone keeps its written date", severity: "critical", assert: "hard", run: () => parseDateCell("2026-11-16T23:59:00Z") === "2026-11-17" && parseDateCell("2026-11-16T10:00") === "2026-11-16" },
  { point: "IST day", kind: "deep invalid", input: "Date cell '2027-02-29' / '2028-02-29'", expected: "null / 2028-02-29", assertion: "Leap day only exists in leap years", severity: "critical", assert: "hard", run: () => parseDateCell("2027-02-29") === null && parseDateCell("2028-02-29") === "2028-02-29" },
  { point: "IST day", kind: "garbage", input: "Date cell Invalid Date / number 46000", expected: "null / null", assertion: "No guessing from broken dates or bare serials", severity: "high", assert: "hard", run: () => parseDateCell(new Date(NaN)) === null && parseDateCell(46000) === null },
  { point: "HH:MM", kind: "boundary high", input: "parseHHMM '23:59' / '24:00' / '12:30:15'", expected: "1439 / null / null", assertion: "Manual time entry has the same range and no seconds", severity: "high", assert: "hard", run: () => parseHHMM("23:59") === 1439 && parseHHMM("24:00") === null && parseHHMM("12:30:15") === null },

  /* ---------------------------------------------------------------- Labels */
  { point: "Date labels", kind: "deep valid", input: "monthLabel('2026-11'); dateLabel 20 Nov 2025 vs ref 2026", expected: "'Nov 2026'; '20 Nov 2025'", assertion: "Year shown only when it differs from the reference", severity: "low", assert: "hard",
    run: () => monthLabel("2026-11") === "Nov 2026" && dateLabel("2025-11-20", "2026-11-17") === "20 Nov 2025" && dateLabel("2026-11-05", "2026-11-17") === "5 Nov" },
  { point: "Date labels", kind: "boundary low", input: "isoWeek('2026-01-05').key", expected: "'2026-W02' (zero-padded)", assertion: "Week keys sort correctly as text", severity: "low", assert: "hard", run: () => isoWeek("2026-01-05").key === "2026-W02" },
];
