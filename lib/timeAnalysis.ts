/**
 * When I spend: daily totals, weekday comparison, ISO weeks, and hour / part-of-day spending.
 *
 * Amounts are NOT recalculated here: every figure is a sum of Txn.mineP over the same "counted" rows the
 * dashboard uses (not excluded, in the period, optionally one category), so splits, exclusions, transfers
 * and malformed rows behave exactly as on Overview / Categories. Refunds (Income, no time of day) are
 * reported as their own line for "all spending", and gross − refunds equals netConsumptionP (Overview).
 *
 * Time of day comes ONLY from verified tokens Instinct writes in Transactions G (notes):
 *   [time HH:MM order IST] · [time HH:MM transaction IST] · [time HH:MM trip-start IST]   (24-hour)
 * [alert …] and [delivered …] are context only and are never read. No token, a malformed token, or
 * more than one time token on a row = time unknown. Nothing is inferred from merchant, category or size.
 * Dayparts are clock ranges, not meals (owner's ranges). Night runs past 00:00 to 00:59; Midnight is 01:00–05:59. An expense keeps its own date.
 */
import type { ISODate } from "./dates";
import { everyday } from "./spendTags";
import { addDays, dateRange, weekday } from "./dates";
import { ALL_FOOD, type Period, elapsedDays } from "./aggregations";
import { DINING_OUT, FOOD_DELIVERY } from "./categories";
import type { Model, Txn } from "./model";
import { inPeriod, netConsumptionP, refundsP } from "./rules";

/* ------------------------------------------------------------------ Time tokens */

export const TIME_KINDS = ["order", "transaction", "trip-start"] as const;
export type TimeKind = (typeof TIME_KINDS)[number];
export const TIME_KIND_LABEL: Record<TimeKind, string> = { order: "Order placed", transaction: "Payment", "trip-start": "Trip start" };

export type TimeTag = { minutes: number; hhmm: string; kind: TimeKind };
export type TimeParse =
  | { status: "verified"; tag: TimeTag }
  | { status: "none" }
  /** A [time …] token that isn't exactly "[time HH:MM <kind> IST]" (24-hour). */
  | { status: "malformed"; raw: string[] }
  /** More than one [time …] token on the row: ambiguous, so unknown. */
  | { status: "conflict"; raw: string[] };

// "time" not followed by a letter, so "[time12:28 …]" (missing space) counts as a malformed tag, not as no tag.
const ANY_TIME_TOKEN = /\[\s*time(?![a-z])[^\]]*\]/gi;
const STRICT = /^\[time ([01]\d|2[0-3]):([0-5]\d) (order|transaction|trip-start) IST\]$/i;

export function parseTimeTag(notes: string): TimeParse {
  const raw = (notes ?? "").match(ANY_TIME_TOKEN) ?? [];
  if (raw.length === 0) return { status: "none" };
  if (raw.length > 1) return { status: "conflict", raw };
  const m = STRICT.exec(raw[0]!.replace(/\s+/g, " ").replace(/^\[ /, "[").replace(/ \]$/, "]"));
  if (!m) return { status: "malformed", raw };
  const h = +m[1], min = +m[2];
  return { status: "verified", tag: { minutes: h * 60 + min, hhmm: `${m[1]}:${m[2]}`, kind: m[3].toLowerCase() as TimeKind } };
}

/* ------------------------------------------------------------------ Dayparts */

/** Clock ranges (IST), covering the whole day with no overlap. Not meal names. */
export const DAYPARTS = [
  { id: "morning", label: "Morning", range: "06:00–11:59", from: 6 * 60, to: 12 * 60 },
  { id: "afternoon", label: "Afternoon", range: "12:00–16:59", from: 12 * 60, to: 17 * 60 },
  { id: "evening", label: "Evening", range: "17:00–20:59", from: 17 * 60, to: 21 * 60 },
  { id: "night", label: "Night", range: "21:00–00:59", from: 21 * 60, to: 1 * 60 },
  { id: "midnight", label: "Midnight", range: "01:00–05:59", from: 1 * 60, to: 6 * 60 },
] as const;
export type DaypartId = (typeof DAYPARTS)[number]["id"];

export function daypartOf(minutes: number): DaypartId {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) throw new RangeError("minutes must be 0–1439");
  for (const d of DAYPARTS) {
    const inside = d.from < d.to ? minutes >= d.from && minutes < d.to : minutes >= d.from || minutes < d.to;
    if (inside) return d.id;
  }
  return "midnight"; // unreachable for 0–1439; callers only pass parsed minutes (NaN is refused below)
}

/* ------------------------------------------------------------------ ISO weeks */

/** ISO-8601 week: Monday start; week 1 contains the year's first Thursday; the week-year can differ from the calendar year. */
export function isoWeek(d: ISODate): { year: number; week: number; key: string; start: ISODate; end: ISODate } {
  const start = addDays(d, -weekday(d));
  const thursday = addDays(start, 3);
  const year = +thursday.slice(0, 4);
  const jan1 = `${year}-01-01`;
  const dayOfYear = Math.round((Date.parse(thursday + "T00:00:00Z") - Date.parse(jan1 + "T00:00:00Z")) / 86400000);
  const week = Math.floor(dayOfYear / 7) + 1;
  return { year, week, key: `${year}-W${String(week).padStart(2, "0")}`, start, end: addDays(start, 6) };
}

/* ------------------------------------------------------------------ Analysis */

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
/** Below this many timed expenses (or under half of spend timed), time-of-day results are shown as early data, not a trend. */
export const MIN_TIMED_FOR_TREND = 20;

export type Bucket = { p: number; count: number };
export type TimeFilters = { category: string | null; kind: TimeKind | "all" };

function inCategory(t: Txn, category: string | null): boolean {
  if (!category) return true;
  if (category === ALL_FOOD) return t.category === FOOD_DELIVERY || t.category === DINING_OUT;
  return (t.category || "other") === category;
}

const add = (b: Bucket, p: number) => {
  b.p += p;
  b.count++;
};
const empty = (): Bucket => ({ p: 0, count: 0 });

export function timeAnalysis(model: Model, period: Period, today: ISODate, filters: TimeFilters) {
  const lastDay = period.end < today ? period.end : today;
  const inRange = (t: Txn) => inPeriod(t.date, period.start, lastDay);
  // Same row set as Overview / Categories.
  // Trend charts leave one-time spends out (owner, 1 Dec).
  const counted = model.txns.filter((t) => !t.excluded && everyday(t) && inRange(t) && inCategory(t, filters.category));
  const rows = counted.filter((t) => !t.amountRaw);
  const missingInr = counted.filter((t) => !!t.amountRaw).map((t) => ({ row: t.row, merchant: t.merchant, amount: t.amountRaw, date: t.date }));

  const grossP = rows.reduce((a, t) => a + t.mineP, 0);
  const allSpend = filters.category === null;
  const refunds = allSpend ? refundsP(model, { start: period.start, end: lastDay }) : null;
  const netP = allSpend ? netConsumptionP(model, { start: period.start, end: lastDay }) : grossP;

  // Daily + weekday + ISO week (need only the date).
  const days = period.start <= lastDay ? dateRange(period.start, lastDay) : [];
  const perDay = new Map<ISODate, Bucket>(days.map((d) => [d, empty()]));
  for (const t of rows) add(perDay.get(t.date!)!, t.mineP);
  const daily = days.map((d) => ({ date: d, ...perDay.get(d)! }));

  const weekdays = WEEKDAYS.map((label) => ({ label, p: 0, count: 0, days: 0, avgPerDayP: 0 }));
  for (const d of days) weekdays[weekday(d)].days++;
  for (const d of daily) {
    const w = weekdays[weekday(d.date)];
    w.p += d.p;
    w.count += d.count;
  }
  for (const w of weekdays) w.avgPerDayP = w.days ? Math.round(w.p / w.days) : 0;

  const weeks: Array<{ key: string; year: number; week: number; start: ISODate; end: ISODate; partial: boolean; p: number; count: number }> = [];
  for (const d of daily) {
    const w = isoWeek(d.date);
    let b = weeks[weeks.length - 1];
    if (!b || b.key !== w.key) {
      b = { key: w.key, year: w.year, week: w.week, start: d.date, end: d.date, partial: false, p: 0, count: 0 };
      weeks.push(b);
    }
    b.end = d.date;
    b.p += d.p;
    b.count += d.count;
  }
  for (const b of weeks) b.partial = isoWeek(b.start).start !== b.start || isoWeek(b.start).end !== b.end;

  // Time of day: verified tokens only.
  const hourly = Array.from({ length: 24 }, empty);
  const dayparts = Object.fromEntries(DAYPARTS.map((d) => [d.id, empty()])) as Record<DaypartId, Bucket>;
  const byKind = Object.fromEntries(TIME_KINDS.map((k) => [k, empty()])) as Record<TimeKind, Bucket>;
  const unknown = { ...empty(), malformed: 0, conflict: 0 };
  const otherKind = empty();
  const timedRows: Array<{ row: number; date: ISODate; hhmm: string; kind: TimeKind; p: number; merchant: string }> = [];
  for (const t of rows) {
    const tp = parseTimeTag(t.notes);
    if (tp.status !== "verified") {
      add(unknown, t.mineP);
      if (tp.status === "malformed") unknown.malformed++;
      if (tp.status === "conflict") unknown.conflict++;
      continue;
    }
    add(byKind[tp.tag.kind], t.mineP);
    if (filters.kind !== "all" && tp.tag.kind !== filters.kind) {
      add(otherKind, t.mineP);
      continue;
    }
    add(hourly[Math.floor(tp.tag.minutes / 60)], t.mineP);
    add(dayparts[daypartOf(tp.tag.minutes)], t.mineP);
    timedRows.push({ row: t.row, date: t.date!, hhmm: tp.tag.hhmm, kind: tp.tag.kind, p: t.mineP, merchant: t.merchant });
  }
  const timed = hourly.reduce((a, b) => ({ p: a.p + b.p, count: a.count + b.count }), empty());

  // Transparency: timed rows that the dashboard doesn't count (excluded), same period/category.
  const excludedTimed = model.txns.filter((t) => t.excluded && inRange(t) && inCategory(t, filters.category) && parseTimeTag(t.notes).status === "verified").length;

  const attribution = rows.filter((t) => t.flags.includes("attribution_pending"));
  const totalCount = rows.length + missingInr.length;
  const coverage = {
    timedCount: timed.count,
    totalCount,
    countPct: totalCount ? (timed.count / totalCount) * 100 : 0,
    timedP: timed.p,
    totalP: grossP,
    amountPct: grossP > 0 ? (timed.p / grossP) * 100 : 0,
    missingInrCount: missingInr.length,
  };
  return {
    period: { ...period, end: lastDay },
    filters,
    grossP,
    refundsP: refunds,
    netP,
    elapsed: elapsedDays(period, today),
    daily,
    weekdays,
    weeks,
    hourly,
    dayparts: DAYPARTS.map((d) => ({ ...d, ...dayparts[d.id] })),
    byKind,
    timed,
    otherKind,
    unknown,
    timedRows: timedRows.sort((a, b) => (a.date + a.hhmm < b.date + b.hhmm ? 1 : -1)),
    coverage,
    sparse: timed.count < MIN_TIMED_FOR_TREND || coverage.amountPct < 50,
    missingInr,
    excludedTimed,
    attributionPending: { count: attribution.length, p: attribution.reduce((a, t) => a + t.mineP, 0) },
  };
}
export type TimeAnalysis = ReturnType<typeof timeAnalysis>;
