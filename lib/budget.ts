/**
 * Budgets and income (owner, 17 Nov 2026): a monthly plan — expected income, a savings goal, limits per
 * category and optionally per payment type — measured against the SAME counted spending the dashboard
 * uses (Txn.mineP over non-excluded rows; refunds reduce the overall total). Pure and tested.
 *
 * Plan repeats every month until changed. Months are IST calendar months. Amounts in paise.
 */
import { z } from "zod";
import { dateRange, diffDays, monthEnd, monthKey, monthStart, type ISODate } from "./dates";
import type { Model } from "./model";
import { paymentType, PAYMENT_TYPES, type PaymentType } from "./payments";
import { inPeriod, refundsP } from "./rules";

export const INCOME_KINDS = ["salary", "pocket money", "freelance", "business", "rent", "interest", "other"] as const;

export const BudgetPlanSchema = z.strictObject({
  version: z.literal(1),
  /** What you expect to earn each month (null = use what actually came in). */
  expectedIncomeP: z.number().int().min(0).max(1e12).nullable(),
  /** Savings goal: a fixed amount or a share of income (one of them, or neither). */
  savingsGoalP: z.number().int().min(0).max(1e12).nullable(),
  savingsGoalPct: z.number().min(0).max(100).nullable(),
  /** Monthly limit per category (category key → paise). */
  categories: z.record(z.string().min(1).max(60), z.number().int().min(0).max(1e12)),
  /** Optional monthly limit per payment type (e.g. credit card). */
  payments: z.partialRecord(z.enum(["cash", "upi", "credit", "debit", "card", "bank", "unknown"]), z.number().int().min(0).max(1e12)),
  reminders: z.strictObject({ near: z.boolean(), over: z.boolean(), monthStart: z.boolean() }),
  updatedAt: z.string().max(40),
}).refine((p) => p.savingsGoalP === null || p.savingsGoalPct === null, { message: "Pick a savings goal in ₹ or %, not both", path: ["savingsGoalPct"] });
export type BudgetPlan = z.infer<typeof BudgetPlanSchema>;

export const EMPTY_PLAN: BudgetPlan = {
  version: 1,
  expectedIncomeP: null,
  savingsGoalP: null,
  savingsGoalPct: null,
  categories: {},
  payments: {},
  reminders: { near: true, over: true, monthStart: true },
  updatedAt: "",
};

/** Near the limit from this share (owner: remind at 80%). */
export const NEAR = 0.8;

export type LineStatus = "ok" | "ahead" | "near" | "over";
export type BudgetLine = {
  key: string; label: string; limitP: number; spentP: number; leftP: number; pct: number; paceP: number; status: LineStatus;
  /** Spent per day so far, one-time spends left out. */
  runRateP: number;
  /** What's left per remaining day (0 when over or the month is over). */
  allowanceLeftP: number;
  /** Regular spends in this line (merchant tagged "regular", e.g. a massage every few weeks). */
  regularP?: number;
  /** About how many more regular payments fit in what's left (from their average size); null when none. */
  regularLeft?: number | null;
};

function status(spentP: number, limitP: number, paceP: number): LineStatus {
  if (limitP <= 0) return spentP > 0 ? "over" : "ok";
  if (spentP > limitP) return "over";
  if (spentP >= limitP * NEAR) return "near";
  if (spentP > paceP * 1.1 && spentP > 0) return "ahead"; // spending faster than the month allows
  return "ok";
}

export function budgetMonth(model: Model, plan: BudgetPlan, month: string, today: ISODate) {
  const start = monthStart(month);
  const end = monthEnd(month);
  const lastDay = end < today ? end : today;
  const days = dateRange(start, end).length;
  const elapsed = start > today ? 0 : diffDays(start, lastDay) + 1;
  const daysLeft = Math.max(0, days - elapsed);
  const frac = days ? elapsed / days : 0;

  const counted = model.txns.filter((t) => !t.excluded && inPeriod(t.date, start, end));
  const byCat = new Map<string, number>();
  const byPay = new Map<PaymentType, number>();
  const byCatHabit = new Map<string, number>();
  const byCatRegular = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, p: number) => m.set(k, (m.get(k) ?? 0) + p);
  for (const t of counted) {
    const c = t.category || "other";
    // One-time spends count against the month's total only, never a category line (owner, 7 Dec: an H&M one-off
    // shouldn't blow the shopping line, but it does come out of the same ₹40,000).
    // Payment-type limits are about the money's route, so one-time spends count there.
    byPay.set(paymentType(t.payment), (byPay.get(paymentType(t.payment)) ?? 0) + t.mineP);
    if (t.oneTime) continue;
    if (t.regular) add(byCatRegular, c, t.mineP);
    else add(byCatHabit, c, t.mineP);
    add(byCat, c, t.mineP);
  }
  const grossP = counted.reduce((a, t) => a + t.mineP, 0);
  const refunds = refundsP(model, { start, end });
  const spentP = grossP - refunds;

  // Run-rate leaves one-time and regular spends out (not a daily habit); spent/left keep them (owner, 1 + 7 Dec).
  const line = (key: string, label: string, limitP: number, s: number, habitP = s, regularP = 0, visitP = 0): BudgetLine => {
    const paceP = Math.round(limitP * frac);
    const leftP = limitP - s;
    return {
      key, label, limitP, spentP: s, leftP, pct: limitP > 0 ? (s / limitP) * 100 : 0, paceP, status: status(s, limitP, paceP),
      runRateP: elapsed > 0 ? Math.round(habitP / elapsed) : 0,
      allowanceLeftP: daysLeft > 0 && leftP > 0 ? Math.round(leftP / daysLeft) : 0,
      ...(regularP > 0 || visitP > 0 ? { regularP, regularLeft: visitP > 0 ? Math.max(0, Math.floor(leftP / visitP)) : null } : {}),
    };
  };
  // Average size of a regular payment per category, from this month and the 4 before (for "about N more left").
  const visitFrom = monthStart(monthKey(new Date(Date.parse(start + "T00:00:00Z") - 4 * 31 * 86400000).toISOString().slice(0, 10)));
  const visits = new Map<string, number[]>();
  for (const t of model.txns) {
    if (!t.regular || t.excluded || t.oneTime || !t.date || t.date < visitFrom || t.date > end || t.mineP <= 0) continue;
    visits.set(t.category || "other", [...(visits.get(t.category || "other") ?? []), t.mineP]);
  }
  const visitP = (c: string) => {
    const v = visits.get(c);
    return v?.length ? Math.round(v.reduce((a, x) => a + x, 0) / v.length) : 0;
  };
  const categories = Object.entries(plan.categories)
    .filter(([, l]) => l > 0)
    .map(([c, l]) => line(c, c, l, byCat.get(c) ?? 0, byCatHabit.get(c) ?? 0, byCatRegular.get(c) ?? 0, visitP(c)))
    .sort((a, b) => b.pct - a.pct);
  const unbudgetedP = [...byCat.entries()].filter(([c]) => !(plan.categories[c] > 0)).reduce((a, [, p]) => a + p, 0);
  const payments = (Object.entries(plan.payments) as Array<[PaymentType, number]>)
    .filter(([, l]) => l > 0)
    .map(([k, l]) => line(k, PAYMENT_TYPES.find((x) => x.id === k)?.label ?? k, l, byPay.get(k) ?? 0));

  const incomeRows = model.income.filter((i) => inPeriod(i.date, start, end));
  const incomeP = incomeRows.reduce((a, i) => a + i.amountP, 0);
  const plannedIncomeP = plan.expectedIncomeP ?? null;
  const baseIncomeP = Math.max(incomeP, plannedIncomeP ?? 0);
  const goalP = plan.savingsGoalP ?? (plan.savingsGoalPct !== null && baseIncomeP > 0 ? Math.round((baseIncomeP * plan.savingsGoalPct) / 100) : null);

  // The total you can spend: sum of category limits if set; otherwise income minus the savings goal.
  const limitsP = categories.reduce((a, c) => a + c.limitP, 0);
  const totalLimitP = limitsP > 0 ? limitsP : baseIncomeP > 0 ? Math.max(0, baseIncomeP - (goalP ?? 0)) : 0;
  const oneTimeP = counted.filter((t) => t.oneTime).reduce((a, t) => a + t.mineP, 0);
  const regularP = counted.filter((t) => t.regular && !t.oneTime).reduce((a, t) => a + t.mineP, 0);
  // The total keeps everything (one-time and regular come out of the same money); its pace is everyday only.
  const total = line("total", "This month", totalLimitP, spentP, spentP - oneTimeP - regularP);

  return {
    month,
    start,
    end,
    days,
    elapsed,
    daysLeft,
    total,
    perDayLeftP: daysLeft > 0 && total.leftP > 0 ? Math.floor(total.leftP / daysLeft / 100) * 100 : 0, // whole rupees
    categories,
    unbudgetedP,
    payments,
    income: { actualP: incomeP, plannedP: plannedIncomeP, rows: incomeRows },
    savings: {
      // What's left of this month's income after spending so far (can be negative).
      savedP: baseIncomeP > 0 ? baseIncomeP - spentP : null,
      goalP,
      onTrack: goalP === null || baseIncomeP === 0 ? null : baseIncomeP - Math.round(spentP / Math.max(frac, 1 / Math.max(days, 1))) >= goalP,
    },
    refundsP: refunds,
    oneTimeP,
    regularP,
    /** Everyday spending (no one-time, no regular): what the daily pace is made of. */
    everydayP: spentP - oneTimeP - regularP,
    // Only what the user set counts as a plan (income arriving alone doesn't make one).
    hasPlan: plan.expectedIncomeP !== null || plan.savingsGoalP !== null || plan.savingsGoalPct !== null || Object.values(plan.categories).some((v) => v > 0) || Object.values(plan.payments).some((v) => v > 0),
  };
}
export type BudgetMonth = ReturnType<typeof budgetMonth>;

/** Suggested monthly limits: the average of the last 3 full months per category, rounded up to ₹500. */
export function suggestLimits(model: Model, today: ISODate, months = 3): Record<string, number> {
  const thisMonth = monthKey(today);
  const keys: string[] = [];
  let d = monthStart(thisMonth);
  for (let i = 0; i < months; i++) {
    const prev = monthKey(new Date(Date.parse(d + "T00:00:00Z") - 86400000).toISOString().slice(0, 10));
    keys.push(prev);
    d = monthStart(prev);
  }
  const totals = new Map<string, number>();
  let monthsWithData = 0;
  for (const k of keys) {
    const rows = model.txns.filter((t) => !t.excluded && !t.oneTime && t.date && monthKey(t.date) === k);
    if (rows.length) monthsWithData++;
    for (const t of rows) totals.set(t.category || "other", (totals.get(t.category || "other") ?? 0) + t.mineP);
  }
  if (!monthsWithData) return {};
  const out: Record<string, number> = {};
  for (const [c, p] of totals) {
    const avg = p / monthsWithData;
    if (avg >= 100_00) out[c] = Math.ceil(avg / 500_00) * 500_00;
  }
  return out;
}

/**
 * Per-category limits that add up to a chosen monthly total (owner, 1 Dec: ₹40,000 for December, from Aug–Nov
 * trends): each category's average monthly spend over the last `months` full months (one-time and not-mine rows
 * left out; months with no data don't count), scaled so the limits sum to exactly `totalP`, in whole ₹100.
 * The rounding difference goes to the largest category. Categories under ₹1/month on average are skipped.
 */
export function suggestForTotal(model: Model, today: ISODate, totalP: number, months = 4): { limits: Record<string, number>; months: string[]; averages: Record<string, number> } {
  const keys: string[] = [];
  let d = monthStart(monthKey(today));
  for (let i = 0; i < months; i++) {
    const prev = monthKey(new Date(Date.parse(d + "T00:00:00Z") - 86400000).toISOString().slice(0, 10));
    keys.unshift(prev);
    d = monthStart(prev);
  }
  const totals = new Map<string, number>();
  const withData = new Set<string>();
  for (const t of model.txns) {
    if (t.excluded || t.oneTime || !t.date || !keys.includes(monthKey(t.date)) || t.mineP <= 0) continue;
    withData.add(monthKey(t.date));
    totals.set(t.category || "other", (totals.get(t.category || "other") ?? 0) + t.mineP);
  }
  const n = withData.size;
  const averages: Record<string, number> = {};
  for (const [c, p] of totals) if (n && p / n >= 100) averages[c] = Math.round(p / n);
  const sum = Object.values(averages).reduce((a, v) => a + v, 0);
  if (!sum || totalP <= 0) return { limits: {}, months: keys, averages };
  const limits: Record<string, number> = {};
  for (const [c, avg] of Object.entries(averages)) limits[c] = Math.round(((avg / sum) * totalP) / 10000) * 10000;
  for (const c of Object.keys(limits)) if (limits[c] === 0) delete limits[c];
  const diff = totalP - Object.values(limits).reduce((a, v) => a + v, 0);
  const biggest = Object.entries(limits).sort((a, b) => b[1] - a[1])[0];
  if (biggest && diff) limits[biggest[0]] = biggest[1] + diff;
  return { limits, months: keys, averages };
}

/** Budget alerts to send (owner reminders): near 80% and over 100% per category and payment type, once per month each. */
/**
 * Budget notification milestones (owner, 1 Dec): 50%, 75%, then every 5% (80, 85, 90, 95, 100, 105 … 200).
 * At or past 100% counts as "over" (the limit is met), below it as "near".
 */
export const BUDGET_MILESTONES: number[] = [50, ...Array.from({ length: 26 }, (_, i) => 75 + i * 5)];

/** The highest milestone reached (exact integer maths on paise, so 74.999% is never 75%). */
export function milestoneOf(spentP: number, limitP: number): number | null {
  if (limitP <= 0 || spentP <= 0) return null;
  let hit: number | null = null;
  for (const m of BUDGET_MILESTONES) if (spentP * 100 >= limitP * m) hit = m;
  return hit;
}

/**
 * One alert per line for the highest milestone reached; each milestone is its own key, so you're told once at
 * each step (a jump from 40% to 88% sends one alert, at 85%). Switches: "near" = milestones below 100%,
 * "over" = 100% and beyond.
 */
export function budgetAlerts(b: BudgetMonth, plan: BudgetPlan): Array<{ key: string; label: string; status: "near" | "over"; milestone: number; spentP: number; limitP: number }> {
  const out: Array<{ key: string; label: string; status: "near" | "over"; milestone: number; spentP: number; limitP: number }> = [];
  for (const l of [...b.categories, ...b.payments, ...(b.total.limitP > 0 ? [b.total] : [])]) {
    let m = milestoneOf(l.spentP, l.limitP);
    if (m === null) continue;
    // "Over" reminders off: still tell them about the last step before the limit (95%) if "near" is on.
    if (m >= 100 && !plan.reminders.over) m = plan.reminders.near ? 95 : null;
    if (m === null || (m < 100 && !plan.reminders.near)) continue;
    const status = m >= 100 ? "over" : "near";
    out.push({ key: `budget:${b.month}:${l.key}:${m}`, label: l.label, status, milestone: m, spentP: l.spentP, limitP: l.limitP });
  }
  return out;
}
