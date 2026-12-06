/**
 * Average spend for the selected period (owner, 25 Nov: "what's my avg per day this month, switch /day /week
 * /month"). Uses the same total as the Overview hero (after refunds, my share only, no transfers) divided by the
 * days that have happened so far in the period (today included).
 *  - /day   = total ÷ days so far
 *  - /week  = /day × 7
 *  - /month = for a calendar month still running: the pace for the whole month (/day × days in month);
 *             for a finished month: its real total; for any other range: /day × 30.
 */
import { dateRange, diffDays, type ISODate } from "./dates";
import type { Period } from "./aggregations";

export type RateUnit = "day" | "week" | "month";
export type SpendRate = { days: number; perDayP: number; perWeekP: number; perMonthP: number; monthKind: "pace" | "actual" | "average" };

export function spendRate(totalP: number, period: Period, today: ISODate): SpendRate | null {
  const last = period.end < today ? period.end : today;
  if (last < period.start) return null; // a period entirely in the future
  const days = diffDays(period.start, last) + 1;
  const perDay = totalP / days;
  const isMonth = /^\d{4}-\d{2}$/.test(period.id);
  const monthDays = isMonth ? dateRange(period.start, period.end).length : 30;
  const finished = isMonth && period.end <= today;
  return {
    days,
    perDayP: Math.round(perDay),
    perWeekP: Math.round(perDay * 7),
    perMonthP: finished ? totalP : Math.round(perDay * monthDays),
    monthKind: finished ? "actual" : isMonth ? "pace" : "average",
  };
}

/**
 * Budget at a glance per day / week / month (owner, 25 Nov, Budget card): your average so far vs what the budget
 * allows on an even pace, and what's left per day/week for the rest of the month. Month = pace for the whole
 * month vs the limit.
 */
export function budgetRate(b: { spentP: number; habitSpentP?: number; limitP: number; elapsed: number; daysLeft: number }, unit: RateUnit) {
  const days = b.elapsed + b.daysLeft;
  if (days <= 0 || b.elapsed <= 0 || b.limitP <= 0) return null;
  const k = unit === "day" ? 1 : unit === "week" ? 7 : days;
  // The average (run-rate) leaves one-time spends out; what's left uses everything spent.
  const avgP = Math.round(((b.habitSpentP ?? b.spentP) / b.elapsed) * k);
  const allowedP = Math.round((b.limitP / days) * k);
  const leftP = b.limitP - b.spentP;
  // What you can still spend per unit for the rest of the month (month = the total left).
  const leftPerP = unit === "month" ? leftP : b.daysLeft > 0 && leftP > 0 ? Math.round((leftP / b.daysLeft) * k) : 0;
  return { avgP, allowedP, leftPerP, over: avgP > allowedP, diffP: avgP - allowedP };
}
