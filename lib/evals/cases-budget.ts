/** Eval cases: budget (audit P2: evals to ~300 with a maker-checker). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import { FIXTURE_NOW, FIXTURE_SHEET } from "../fixtures/sheet";
import { parseSheet, type Model } from "../model";
import { budgetAlerts, budgetMonth, BudgetPlanSchema, EMPTY_PLAN, suggestLimits, type BudgetPlan } from "../budget";
import { DEFAULT_PREFS, composeMessage, computeEvents, evaluate, isQuiet, type NotifyInput } from "../notify";
import { detectRecurring } from "../subscriptions";

/* ---------------------------------------------------------------- helpers (same shapes as lib/budget.test.ts / lib/notify.test.ts) */
const HSBC = "HSBC credit card xx1111";
// A date, B amount (₹), C merchant, D category, E payment, F source, G notes, … (15 columns)
const T = (date: string, amount: number, category: string, merchant = "Shop", notes = "") => [date, amount, merchant, category, HSBC, "", notes, "", "", "", "", "", "", "", ""];
function sheet(txns: unknown[][], income: Array<[string, number, string]> = []): Model {
  const raw = structuredClone(FIXTURE_SHEET);
  raw.transactions = txns.map((v, i) => ({ row: i + 2, v })) as never;
  raw.income = { header: ["Date", "Amount", "Type", "From", "Notes", "matched recovery (Transactions row)"], rows: income.map(([d, a, t], i) => ({ row: i + 2, v: [d, a, t, "Acme", "", ""] })) } as never;
  raw.splits = [] as never;
  raw.pendingMirror = [] as never;
  return parseSheet(raw, { userName: "Vishu" });
}
const plan = (p: Partial<BudgetPlan>): BudgetPlan => ({ ...EMPTY_PLAN, ...p });
const MID = "2026-11-15"; // 15 of 30 days gone, 15 left
const shopMonth = (rupees: number, limitP = 100000, today = MID) => budgetMonth(sheet([T("2026-11-02", rupees, "shopping")]), plan({ categories: { shopping: limitP } }), "2026-11", today);
const shopLine = (rupees: number, limitP = 100000, today = MID) => shopMonth(rupees, limitP, today).categories[0]!;
const valid = (p: unknown) => BudgetPlanSchema.safeParse(p).success;
const sugg = (txns: unknown[][], today = MID) => suggestLimits(sheet(txns), today);

// Notifications: "now" is FIXTURE_NOW (Sat 14 Nov 2026, 15:50 IST) unless set.
const ni = (m: Model, over: Partial<NotifyInput> = {}): NotifyInput => ({ model: m, now: FIXTURE_NOW, prefs: structuredClone(DEFAULT_PREFS), sentKeys: new Set(), envWritesEnabled: false, graceMinutes: 45, ...over });
const evKeys = (m: Model, over: Partial<NotifyInput> = {}, type?: number) => computeEvents(ni(m, over)).filter((e) => type === undefined || e.type === type).map((e) => e.key);
const ist = (iso: string) => new Date(Date.parse(iso + "+05:30")); // IST wall time → Date
const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 14, h, m) - 330 * 60000);
const overShop = () => sheet([T("2026-11-02", 1500, "shopping")]);
const SHOP_PLAN = plan({ categories: { shopping: 100000 } });
const DINE = "Dinner at Toit"; // merchant that must never reach a hidden lock screen
const noLeak = (s: string, ...names: string[]) => !/₹|\d+\.\d\d/.test(s) && names.every((n) => !s.includes(n));
const monthly = (merchant: string, dates: string[], amount = 499) => sheet(dates.map((d) => T(d, amount, "subscriptions", merchant)));

export const BUDGET_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Budget line status: the 80% "near" edge */
  { point: "Budget 80%", kind: "boundary low", input: "Limit ₹1,000, spent ₹799.99 (79.999%) mid-month", expected: "Not 'near' (ahead of pace); the 75% milestone alert, never 80%", assertion: "Just under 80% never triggers the 80% milestone (owner, 1 Dec: 50%, 75%, then every 5%)", severity: "high", assert: "hard",
    run: () => { const b = shopMonth(799.99); return b.categories[0]!.status === "ahead" && budgetAlerts(b, SHOP_PLAN).map((a) => a.key).filter((k) => k.includes("shopping")).join() === "budget:2026-11:shopping:75"; } },
  { point: "Budget 80%", kind: "deep valid", input: "Limit ₹1,000, spent exactly ₹800", expected: "'near'; reminder key budget:2026-11:shopping:80", assertion: "80% exactly is near (inclusive)", severity: "high", assert: "hard",
    run: () => { const b = shopMonth(800); return b.categories[0]!.status === "near" && budgetAlerts(b, SHOP_PLAN).some((a) => a.key === "budget:2026-11:shopping:80"); } },
  { point: "Budget 80%", kind: "boundary high", input: "Limit ₹1,000, spent exactly ₹1,000", expected: "'near' (not over), ₹0 left", assertion: "Hitting the limit exactly is not over it", severity: "critical", assert: "hard",
    run: () => { const l = shopLine(1000); return l.status === "near" && l.leftP === 0 && l.pct === 100; } },
  { point: "Budget 80%", kind: "boundary high", input: "Limit ₹1,000, spent ₹1,000.01", expected: "'over', -₹0.01 left", assertion: "One paisa past the limit is over, left goes negative exactly", severity: "critical", assert: "hard",
    run: () => { const l = shopLine(1000.01); return l.status === "over" && l.leftP === -1; } },
  { point: "Budget 80%", kind: "deep invalid", input: "Limit ₹1,000, spent ₹300 mid-month", expected: "'ok' (below 55% pace allowance)", assertion: "Normal spending is not flagged", severity: "high", assert: "hard",
    run: () => { const b = shopMonth(300); return b.categories[0]!.status === "ok" && budgetAlerts(b, SHOP_PLAN).length === 0; } },
  { point: "Budget 80%", kind: "garbage", input: "Category limit ₹0 with ₹500 spent", expected: "No line, no alert; ₹500 shows as unbudgeted", assertion: "A zero limit is 'no limit', not 'always over'", severity: "high", assert: "hard",
    run: () => { const p = plan({ categories: { shopping: 0, "food & delivery": 100000 } }); const b = budgetMonth(sheet([T("2026-11-02", 500, "shopping")]), p, "2026-11", MID); return b.categories.every((c) => c.key !== "shopping") && b.unbudgetedP === 50000 && !budgetAlerts(b, p).some((a) => a.key.includes("shopping")); } },

  /* ---------------------------------------------------------------- Pace across the month */
  { point: "Budget pace", kind: "boundary low", input: "1 Nov, limit ₹3,000, spent ₹200", expected: "'ahead' (pace ₹100 on day 1 of 30)", assertion: "Day 1 counts as one elapsed day", severity: "high", assert: "hard",
    run: () => { const b = shopMonth(200, 300000, "2026-11-01"); return b.elapsed === 1 && b.daysLeft === 29 && b.categories[0]!.paceP === 10000 && b.categories[0]!.status === "ahead"; } },
  { point: "Budget pace", kind: "boundary low", input: "1 Nov, limit ₹3,000, spent exactly ₹110 (110% of pace)", expected: "'ok'", assertion: "'Ahead' needs strictly more than 110% of pace", severity: "low", assert: "hard",
    run: () => shopLine(110, 300000, "2026-11-01").status === "ok" },
  { point: "Budget pace", kind: "boundary high", input: "30 Nov (last day), limit ₹1,000, spent ₹500", expected: "Pace = full limit, 0 days left, per-day ₹0", assertion: "Last day: no division by zero days, pace is the whole limit", severity: "critical", assert: "hard",
    run: () => { const b = shopMonth(500, 100000, "2026-11-30"); return b.daysLeft === 0 && b.perDayLeftP === 0 && b.categories[0]!.paceP === 100000 && b.categories[0]!.status === "ok"; } },
  { point: "Budget pace", kind: "deep valid", input: "December viewed on 15 Nov (future month), limit ₹3,100", expected: "0 elapsed, 31 days left, ₹100/day", assertion: "A month not started has no pace and the full limit to spread", severity: "high", assert: "hard",
    run: () => { const b = budgetMonth(sheet([]), plan({ categories: { shopping: 310000 } }), "2026-12", MID); return b.elapsed === 0 && b.daysLeft === 31 && b.perDayLeftP === 10000 && b.total.status === "ok"; } },
  { point: "Budget pace", kind: "deep valid", input: "October viewed on 15 Nov (past month)", expected: "31 elapsed, 0 left", assertion: "Past months are complete", severity: "low", assert: "hard",
    run: () => { const b = budgetMonth(sheet([]), SHOP_PLAN, "2026-10", MID); return b.elapsed === 31 && b.daysLeft === 0 && b.days === 31; } },

  /* ---------------------------------------------------------------- Left to spend (critical: wrong number on the main card) */
  { point: "Left to spend", kind: "deep valid", input: "Limit ₹10,000, spent ₹0.01, 15 days left", expected: "₹666/day (whole rupees, floored)", assertion: "Per-day money never rounds up past what is left", severity: "critical", assert: "hard",
    run: () => shopMonth(0.01, 1000000).perDayLeftP === 66600 },
  { point: "Left to spend", kind: "deep invalid", input: "Over the limit with 15 days left", expected: "Per-day ₹0 (never negative)", assertion: "Overspend never shows a negative daily allowance", severity: "critical", assert: "hard",
    run: () => shopMonth(1500).perDayLeftP === 0 },
  { point: "Left to spend", kind: "boundary low", input: "Month with no transactions, limit ₹1,500", expected: "₹0 spent, ₹1,500 left, ₹100/day, no alerts", assertion: "An empty month is all left, not an error", severity: "critical", assert: "hard",
    run: () => { const p = plan({ categories: { shopping: 150000 } }); const b = budgetMonth(sheet([]), p, "2026-11", MID); return b.total.spentP === 0 && b.total.leftP === 150000 && b.perDayLeftP === 10000 && budgetAlerts(b, p).length === 0; } },
  { point: "Left to spend", kind: "deep valid", input: "₹1,000 shopping, ₹99 refund in Income", expected: "Total spent ₹901; shopping line still ₹1,000", assertion: "Refunds reduce the overall total only", severity: "critical", assert: "hard",
    run: () => { const b = budgetMonth(sheet([T("2026-11-05", 1000, "shopping")], [["2026-11-09", 99, "refund"]]), plan({ categories: { shopping: 200000 } }), "2026-11", MID); return b.total.spentP === 90100 && b.categories[0]!.spentP === 100000 && b.refundsP === 9900; } },
  { point: "Left to spend", kind: "deep invalid", input: "₹50,000 self transfer (excluded) + ₹1,000 shopping", expected: "₹1,000 spent", assertion: "Excluded rows never eat the budget", severity: "critical", assert: "hard",
    run: () => budgetMonth(sheet([T("2026-11-05", 50000, "transfers"), T("2026-11-05", 1000, "shopping")]), SHOP_PLAN, "2026-11", MID).total.spentP === 100000 },
  { point: "Left to spend", kind: "deep invalid", input: "Shopping ₹1,000 on 31 Oct and 1 Dec", expected: "November spent ₹0", assertion: "Only the month's own days count", severity: "critical", assert: "hard",
    run: () => budgetMonth(sheet([T("2026-10-31", 1000, "shopping"), T("2026-12-01", 1000, "shopping")]), SHOP_PLAN, "2026-11", MID).total.spentP === 0 },

  /* ---------------------------------------------------------------- Total limit: category limits, else income minus savings goal */
  { point: "Budget total", kind: "deep valid", input: "Category limits ₹1,000 + ₹2,000, income ₹50,000", expected: "Total limit ₹3,000", assertion: "Category limits win over income when set", severity: "critical", assert: "hard",
    run: () => budgetMonth(sheet([]), plan({ expectedIncomeP: 5000000, categories: { shopping: 100000, "food & delivery": 200000 } }), "2026-11", MID).total.limitP === 300000 },
  { point: "Budget total", kind: "deep valid", input: "No category limits, income ₹50,000, save 20%", expected: "Goal ₹10,000, limit ₹40,000", assertion: "Percent goal is a share of income", severity: "critical", assert: "hard",
    run: () => { const b = budgetMonth(sheet([]), plan({ expectedIncomeP: 5000000, savingsGoalPct: 20 }), "2026-11", MID); return b.savings.goalP === 1000000 && b.total.limitP === 4000000; } },
  { point: "Budget total", kind: "boundary low", input: "Income ₹10,000, fixed goal ₹20,000", expected: "Limit ₹0 (not negative)", assertion: "A goal above income never makes a negative limit", severity: "critical", assert: "hard",
    run: () => budgetMonth(sheet([]), plan({ expectedIncomeP: 1000000, savingsGoalP: 2000000 }), "2026-11", MID).total.limitP === 0 },
  { point: "Budget total", kind: "boundary high", input: "Expected ₹10,000 but ₹20,000 salary arrived; save 10%", expected: "Goal ₹2,000, limit ₹18,000", assertion: "The larger of planned and actual income is used", severity: "high", assert: "hard",
    run: () => { const b = budgetMonth(sheet([], [["2026-11-01", 20000, "salary"]]), plan({ expectedIncomeP: 1000000, savingsGoalPct: 10 }), "2026-11", MID); return b.savings.goalP === 200000 && b.total.limitP === 1800000; } },
  { point: "Budget total", kind: "garbage", input: "Save 30% but no income planned or received; ₹500 spent", expected: "No goal amount, limit ₹0, no false 'over' reminder", assertion: "Percent of nothing is not a goal; no limit means no alert", severity: "high", assert: "hard",
    run: () => { const p = plan({ savingsGoalPct: 30 }); const b = budgetMonth(sheet([T("2026-11-02", 500, "shopping")]), p, "2026-11", MID); return b.savings.goalP === null && b.savings.onTrack === null && b.total.limitP === 0 && budgetAlerts(b, p).length === 0; } },
  { point: "Budget total", kind: "deep valid", input: "Income ₹10,000, no category limits, ₹9,000 spent", expected: "Total line reminder budget:2026-11:total:90", assertion: "Income-based total gets the 80% reminder too", severity: "high", assert: "hard",
    run: () => { const p = plan({ expectedIncomeP: 1000000 }); const b = budgetMonth(sheet([T("2026-11-02", 9000, "shopping")]), p, "2026-11", MID); return budgetAlerts(b, p).map((a) => a.key).join() === "budget:2026-11:total:90"; } },

  /* ---------------------------------------------------------------- Savings goal: fixed vs percent, on track */
  { point: "Savings goal", kind: "deep valid", input: "Income ₹1,00,000, goal ₹20,000, ₹30,000 spent by mid-month", expected: "On track (projected ₹60,000 spend)", assertion: "Projects the month from pace so far", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([T("2026-11-02", 30000, "shopping")]), plan({ expectedIncomeP: 10000000, savingsGoalP: 2000000 }), "2026-11", MID).savings.onTrack === true },
  { point: "Savings goal", kind: "deep invalid", input: "Same, but ₹45,000 spent by mid-month", expected: "Not on track (projected ₹90,000)", assertion: "Overspending pace is flagged early", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([T("2026-11-02", 45000, "shopping")]), plan({ expectedIncomeP: 10000000, savingsGoalP: 2000000 }), "2026-11", MID).savings.onTrack === false },
  { point: "Savings goal", kind: "boundary high", input: "Fixed ₹5,000 and 50% both set, income ₹10,000", expected: "Goal ₹5,000 (fixed amount wins)", assertion: "Defensive only: the schema now refuses both kinds (see Fix: budget); the math still stays deterministic", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([]), plan({ expectedIncomeP: 1000000, savingsGoalP: 500000, savingsGoalPct: 50 }), "2026-11", MID).savings.goalP === 500000 },
  { point: "Savings goal", kind: "deep valid", input: "Income ₹10,000, ₹12,000 spent", expected: "Saved -₹2,000", assertion: "Overspending shows as negative savings, not zero", severity: "critical", assert: "hard",
    run: () => budgetMonth(sheet([T("2026-11-02", 12000, "shopping")]), plan({ expectedIncomeP: 1000000 }), "2026-11", MID).savings.savedP === -200000 },

  /* ---------------------------------------------------------------- hasPlan: only what the user set */
  { point: "Has plan", kind: "deep invalid", input: "Empty plan, ₹85,000 salary received", expected: "No plan", assertion: "Income arriving alone doesn't create a budget", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([], [["2026-11-01", 85000, "salary"]]), EMPTY_PLAN, "2026-11", MID).hasPlan === false },
  { point: "Has plan", kind: "boundary low", input: "Only limit is shopping ₹0", expected: "No plan", assertion: "Zero limits are not a plan", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([]), plan({ categories: { shopping: 0 } }), "2026-11", MID).hasPlan === false },
  { point: "Has plan", kind: "deep valid", input: "Only a credit card limit ₹1", expected: "Has a plan", assertion: "Any positive user-set limit counts", severity: "high", assert: "hard",
    run: () => budgetMonth(sheet([]), plan({ payments: { credit: 100 } }), "2026-11", MID).hasPlan === true },

  /* ---------------------------------------------------------------- Plan schema (critical: invalid money accepted) */
  { point: "Plan schema", kind: "deep valid", input: "Full plan: income, 20% goal, limits, credit card limit", expected: "Accepted", assertion: "A normal plan saves", severity: "high", assert: "hard",
    run: () => valid(plan({ expectedIncomeP: 5000000, savingsGoalPct: 20, categories: { shopping: 100000 }, payments: { credit: 500000 } })) },
  { point: "Plan schema", kind: "deep invalid", input: "Category limit -₹0.01", expected: "Rejected", assertion: "No negative money", severity: "critical", assert: "hard", run: () => !valid(plan({ categories: { shopping: -1 } })) },
  { point: "Plan schema", kind: "deep invalid", input: "Limit 100.5 paise", expected: "Rejected", assertion: "Money is whole paise", severity: "critical", assert: "hard", run: () => !valid(plan({ categories: { shopping: 100.5 } })) },
  { point: "Plan schema", kind: "boundary high", input: "Limit 1e12 vs 1e12 + 1 paise", expected: "First accepted, second rejected", assertion: "Upper bound is exact", severity: "critical", assert: "hard",
    run: () => valid(plan({ categories: { shopping: 1e12 } })) && !valid(plan({ categories: { shopping: 1e12 + 1 } })) },
  { point: "Plan schema", kind: "boundary high", input: "Savings 100% vs 100.01%", expected: "First accepted, second rejected", assertion: "No goal above all income", severity: "critical", assert: "hard",
    run: () => valid(plan({ savingsGoalPct: 100 })) && !valid(plan({ savingsGoalPct: 100.01 })) },
  { point: "Plan schema", kind: "boundary low", input: "Income ₹0 and savings 0%", expected: "Accepted", assertion: "Zero is a valid amount", severity: "low", assert: "hard", run: () => valid(plan({ expectedIncomeP: 0, savingsGoalPct: 0 })) },
  { point: "Plan schema", kind: "garbage", input: "Limit as text '500', NaN, Infinity", expected: "All rejected", assertion: "Only real numbers are money", severity: "critical", assert: "hard",
    run: () => [ "500", NaN, Infinity ].every((v) => !valid(plan({ categories: { shopping: v as number } }))) },
  { point: "Plan schema", kind: "garbage", input: "Unknown key in reminders; empty category name; version 2", expected: "All rejected", assertion: "Strict shape everywhere", severity: "high", assert: "hard",
    run: () => !valid({ ...EMPTY_PLAN, reminders: { ...EMPTY_PLAN.reminders, daily: true } }) && !valid(plan({ categories: { "": 100 } })) && !valid({ ...EMPTY_PLAN, version: 2 }) },
  { point: "Plan schema", kind: "deep invalid", input: "Negative expected income", expected: "Rejected", assertion: "Income can't be negative", severity: "critical", assert: "hard", run: () => !valid(plan({ expectedIncomeP: -100 })) },

  /* ---------------------------------------------------------------- Suggested limits (last 3 full months, up to ₹500) */
  { point: "Suggest limits", kind: "boundary low", input: "Food ₹500 in each of Aug, Sep, Oct", expected: "₹500", assertion: "An exact multiple of ₹500 is not rounded up again", severity: "low", assert: "hard",
    run: () => sugg([T("2026-08-03", 500, "food & delivery"), T("2026-09-03", 500, "food & delivery"), T("2026-10-03", 500, "food & delivery")])["food & delivery"] === 50000 },
  { point: "Suggest limits", kind: "boundary high", input: "Food ₹500.01 in Oct only", expected: "₹1,000", assertion: "Any amount over a step rounds up to the next ₹500", severity: "low", assert: "hard",
    run: () => sugg([T("2026-10-03", 500.01, "food & delivery")])["food & delivery"] === 100000 },
  { point: "Suggest limits", kind: "boundary low", input: "Health ₹99.99 and groceries ₹100 in Oct", expected: "Groceries ₹500 only", assertion: "Categories under ₹100 a month are left out", severity: "low", assert: "hard",
    run: () => JSON.stringify(sugg([T("2026-10-03", 99.99, "health"), T("2026-10-04", 100, "groceries")])) === JSON.stringify({ groceries: 50000 }) },
  { point: "Suggest limits", kind: "deep invalid", input: "₹99,999 this month (Nov) and ₹5,000 in July", expected: "No suggestion", assertion: "Current month and months older than 3 are ignored", severity: "high", assert: "hard",
    run: () => Object.keys(sugg([T("2026-11-03", 99999, "shopping"), T("2026-07-03", 5000, "shopping")])).length === 0 },
  { point: "Suggest limits", kind: "garbage", input: "No history; and a ₹50,000 self transfer in Oct", expected: "{} both times", assertion: "Nothing invented; excluded rows don't count", severity: "high", assert: "hard",
    run: () => Object.keys(sugg([])).length === 0 && !("transfers" in sugg([T("2026-10-03", 50000, "transfers")])) },
  { point: "Suggest limits", kind: "deep valid", input: "Today 10 Jan 2027, shopping ₹600 in Dec 2026", expected: "₹1,000", assertion: "Last full months cross the year boundary", severity: "low", assert: "hard",
    run: () => suggestLimits(sheet([T("2026-12-10", 600, "shopping")]), "2027-01-10").shopping === 100000 },

  /* ---------------------------------------------------------------- Budget reminders (alerts and keys) */
  { point: "Budget alerts", kind: "deep valid", input: "Shopping over its limit, both reminders on", expected: "Only budget:2026-11:shopping:150 (the highest step, no lower ones)", assertion: "One reminder per line, the most severe", severity: "high", assert: "hard",
    run: () => { const keys = budgetAlerts(shopMonth(1500), SHOP_PLAN).map((a) => a.key).filter((k) => k.includes("shopping")); return keys.join() === "budget:2026-11:shopping:150"; } },
  { point: "Budget alerts", kind: "deep invalid", input: "Shopping at 90%, 'near' reminders off", expected: "No reminder", assertion: "The reminder switch is honoured", severity: "high", assert: "hard",
    run: () => { const p = { ...SHOP_PLAN, reminders: { near: false, over: true, monthStart: true } }; return budgetAlerts(shopMonth(900), p).length === 0; } },
  { point: "Budget alerts", kind: "boundary low", input: "Shopping over, all reminders off", expected: "No reminder", assertion: "Off means off", severity: "high", assert: "hard",
    run: () => budgetAlerts(shopMonth(1500), { ...SHOP_PLAN, reminders: { near: false, over: false, monthStart: false } }).length === 0 },
  { point: "Budget alerts", kind: "deep valid", input: "Shopping over in December", expected: "Key budget:2026-12:shopping:150", assertion: "Keys are per month so each month can remind once", severity: "high", assert: "hard",
    run: () => budgetAlerts(budgetMonth(sheet([T("2026-12-02", 1500, "shopping")]), SHOP_PLAN, "2026-12", "2026-12-15"), SHOP_PLAN).some((a) => a.key === "budget:2026-12:shopping:150") },

  /* ---------------------------------------------------------------- Budget notifications (type 8) */
  { point: "Budget push", kind: "deep valid", input: "Shopping over; evaluated twice, second time with the first run's sent keys", expected: "First run sends t8:budget:2026-11:shopping:150; second sends nothing for type 8", assertion: "A budget reminder fires once per month and line", severity: "high", assert: "hard",
    run: () => { const m = overShop(); const a = evaluate(ni(m, { budget: SHOP_PLAN })); const b = evaluate(ni(m, { budget: SHOP_PLAN, sentKeys: new Set(a.markSent) })); return a.markSent.includes("t8:budget:2026-11:shopping:150") && !b.events.some((e) => e.type === 8); } },
  { point: "Budget push", kind: "deep invalid", input: "No budget saved (null), ₹1,500 spent", expected: "No type-8 events", assertion: "No plan, no budget reminders", severity: "high", assert: "hard",
    run: () => evKeys(overShop(), { budget: null }, 8).length === 0 },
  { point: "Budget push", kind: "deep invalid", input: "Budget notifications turned off in preferences", expected: "No type-8 events", assertion: "Per-type preference is honoured", severity: "high", assert: "hard",
    run: () => { const prefs = structuredClone(DEFAULT_PREFS); prefs.enabled[8] = false; return !evaluate(ni(overShop(), { budget: SHOP_PLAN, prefs })).events.some((e) => e.type === 8); } },
  { point: "Budget push", kind: "boundary low", input: "1 Dec at 08:59 IST vs 09:00 IST", expected: "Recap t8:month:2026-12 only from 09:00", assertion: "New-month recap waits for 9 am", severity: "high", assert: "hard",
    run: () => !evKeys(overShop(), { budget: SHOP_PLAN, now: ist("2026-12-01T08:59:00") }, 8).includes("t8:month:2026-12") && evKeys(overShop(), { budget: SHOP_PLAN, now: ist("2026-12-01T09:00:00") }, 8).includes("t8:month:2026-12") },
  { point: "Budget push", kind: "deep invalid", input: "1 Dec 10:00 IST, month-start reminder off", expected: "No recap", assertion: "Recap switch is honoured", severity: "high", assert: "hard",
    run: () => !evKeys(overShop(), { budget: { ...SHOP_PLAN, reminders: { near: true, over: true, monthStart: false } }, now: ist("2026-12-01T10:00:00") }, 8).some((k) => k.startsWith("t8:month")) },
  { point: "Budget push", kind: "deep valid", input: "Recap on 1 Dec, details shown, Nov ₹1,500 spent and ₹10,000 income", expected: "'Last month you spent ₹1,500 and saved ₹8,500.'", assertion: "Recap uses last month's numbers", severity: "low", assert: "hard",
    run: () => { const m = sheet([T("2026-11-02", 1500, "shopping")], [["2026-11-01", 10000, "salary"]]); const ev = computeEvents(ni(m, { budget: SHOP_PLAN, now: ist("2026-12-01T10:00:00") })).filter((e) => e.key.startsWith("t8:month")); return composeMessage(8, ev, false).body === "Last month you spent ₹1,500 and saved ₹8,500."; } },
  { point: "Budget push", kind: "deep valid", input: "Hidden details: shopping over (merchant 'Dinner at Toit', ₹1,500)", expected: "Body 'Open Budget for details.', no ₹ or merchant anywhere", assertion: "Lock screen never shows amounts or merchants", severity: "critical", assert: "hard",
    run: () => { const m = sheet([T("2026-11-02", 1500, "shopping", DINE)]); const ev = computeEvents(ni(m, { budget: SHOP_PLAN })).filter((e) => e.type === 8); const msg = composeMessage(8, ev, true); return ev.length > 0 && msg.body === "Open Budget for details." && noLeak(`${msg.title} ${msg.body}`, DINE, "1,500"); } },
  { point: "Budget push", kind: "boundary high", input: "Hidden details: new-month recap", expected: "Body 'Open Budget to plan this month.', no ₹", assertion: "Recap hides last month's spend and savings", severity: "critical", assert: "hard",
    run: () => { const m = sheet([T("2026-11-02", 1500, "shopping", DINE)], [["2026-11-01", 10000, "salary"]]); const ev = computeEvents(ni(m, { budget: SHOP_PLAN, now: ist("2026-12-01T10:00:00") })).filter((e) => e.key.startsWith("t8:month")); const msg = composeMessage(8, ev, true); return msg.body === "Open Budget to plan this month." && noLeak(`${msg.title} ${msg.body}`, DINE); } },
  { point: "Budget push", kind: "deep valid", input: "Shopping over and food at 85%, details shown", expected: "Title 'Over budget: Shopping, Your monthly budget' (not 80% used); body lists over first", assertion: "Over outranks near in the headline", severity: "low", assert: "hard",
    run: () => { const p = plan({ categories: { shopping: 100000, "food & delivery": 100000 } }); const m = sheet([T("2026-11-02", 1500, "shopping"), T("2026-11-02", 850, "food & delivery")]); const msg = composeMessage(8, computeEvents(ni(m, { budget: p })).filter((e) => e.type === 8), false); return msg.title.endsWith("Over budget: Shopping, Your monthly budget") && msg.body.startsWith("Shopping ₹1,500") && msg.url === "/?tab=budget"; } },
  { point: "Budget push", kind: "garbage", input: "Income-only plan near its total", expected: "Label 'Your monthly budget', not 'This month'", assertion: "Total line has a readable name", severity: "low", assert: "hard",
    run: () => computeEvents(ni(sheet([T("2026-11-02", 9000, "shopping")]), { budget: plan({ expectedIncomeP: 1000000 }) })).some((e) => e.type === 8 && e.label === "Your monthly budget" && !!e.detail?.startsWith("near:")) },

  /* ---------------------------------------------------------------- Quiet hours */
  { point: "Quiet hours", kind: "boundary low", input: "22:00–08:00 window at 21:59 and 22:00 IST", expected: "21:59 not quiet; 22:00 quiet", assertion: "Start is inclusive", severity: "high", assert: "hard",
    run: () => !isQuiet(at(21, 59), "22:00", "08:00") && isQuiet(at(22, 0), "22:00", "08:00") },
  { point: "Quiet hours", kind: "deep valid", input: "22:00–08:00 window at 00:00 and 03:30 IST", expected: "Quiet", assertion: "The window crosses midnight", severity: "high", assert: "hard",
    run: () => isQuiet(at(0, 0), "22:00", "08:00") && isQuiet(at(3, 30), "22:00", "08:00") },
  { point: "Quiet hours", kind: "boundary high", input: "12:00–14:00 window at 14:00 IST", expected: "Not quiet", assertion: "End is exclusive for daytime windows too", severity: "high", assert: "hard",
    run: () => !isQuiet(at(14, 0), "12:00", "14:00") && isQuiet(at(13, 59), "12:00", "14:00") },
  { point: "Quiet hours", kind: "garbage", input: "Start = end (22:00–22:00), and '25:00'", expected: "Never quiet", assertion: "Bad or empty windows don't silence everything", severity: "high", assert: "hard",
    run: () => !isQuiet(at(22, 0), "22:00", "22:00") && !isQuiet(at(1, 0), "25:00", "08:00") },
  { point: "Quiet hours", kind: "deep valid", input: "Budget over at 23:30 IST", expected: "Held: no messages, nothing marked sent; sent on the next tick after 08:00", assertion: "Quiet hours delay, never drop, a reminder", severity: "high", assert: "hard",
    run: () => { const m = overShop(); const n = evaluate(ni(m, { budget: SHOP_PLAN, now: ist("2026-11-14T23:30:00") })); const d = evaluate(ni(m, { budget: SHOP_PLAN, now: ist("2026-11-15T08:00:00") })); return n.held && n.messages.length === 0 && n.markSent.length === 0 && d.markSent.includes("t8:budget:2026-11:shopping:150"); } },

  /* ---------------------------------------------------------------- Renewal reminders (type 4) */
  { point: "Renewals", kind: "boundary high", input: "Netflix (monthly) last charged 17 Oct; today 14 Nov (renews in 3 days)", expected: "t4:due:netflix:2026-11-17", assertion: "Monthly reminder at 3 days", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Netflix", ["2026-10-17"], 649), {}, 4).join() === "t4:due:netflix:2026-11-17" },
  { point: "Renewals", kind: "boundary low", input: "Netflix renews in 4 days", expected: "No reminder yet", assertion: "Not earlier than 3 days for monthly", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Netflix", ["2026-10-18"], 649), {}, 4).length === 0 },
  { point: "Renewals", kind: "boundary high", input: "Amazon Prime (yearly) renews in 7 days", expected: "t4:due:prime:2026-11-21, detail yearly:7", assertion: "Yearly reminder a week ahead", severity: "high", assert: "hard",
    run: () => { const e = computeEvents(ni(monthly("Amazon Prime", ["2025-11-21"], 1499))).filter((x) => x.type === 4); return e.length === 1 && e[0]!.key === "t4:due:prime:2026-11-21" && e[0]!.detail === "yearly:7"; } },
  { point: "Renewals", kind: "boundary low", input: "Amazon Prime renews in 8 days", expected: "No reminder yet", assertion: "Not earlier than 7 days for yearly", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Amazon Prime", ["2025-11-22"], 1499), {}, 4).length === 0 },
  { point: "Renewals", kind: "deep valid", input: "Netflix renewal date is today", expected: "Reminder t4:due:netflix:2026-11-14", assertion: "Day 0 still reminds", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Netflix", ["2026-10-14"], 649), {}, 4).join() === "t4:due:netflix:2026-11-14" },
  { point: "Renewals", kind: "deep invalid", input: "Netflix expected 3 days ago (within grace) vs 4 days ago", expected: "3 days: nothing; 4 days: t4:missing:netflix:2026-11-10", assertion: "Missing-charge only after the 3-day grace", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Netflix", ["2026-10-11"], 649), {}, 4).length === 0 && evKeys(monthly("Netflix", ["2026-10-10"], 649), {}, 4).join() === "t4:missing:netflix:2026-11-10" },
  { point: "Renewals", kind: "deep valid", input: "Unknown 'Gym Co' charged 17 Aug, 17 Sep, 17 Oct (3 charges)", expected: "t4:due:detected:gym co:2026-11-17", assertion: "Detected recurring charges remind after 3 charges", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Gym Co", ["2026-08-17", "2026-09-17", "2026-10-17"]), {}, 4).join() === "t4:due:detected:gym co:2026-11-17" },
  { point: "Renewals", kind: "boundary low", input: "'Gym Co' charged only 17 Sep and 17 Oct (2 charges)", expected: "No reminder", assertion: "A one-off repeat doesn't nag", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Gym Co", ["2026-09-17", "2026-10-17"]), {}, 4).length === 0 },
  { point: "Renewals", kind: "deep invalid", input: "'Gym Co' 3 monthly charges, last 10 Sep (two months gone)", expected: "No 'missing' reminder", assertion: "Missing-charge only for known services", severity: "high", assert: "hard",
    run: () => evKeys(monthly("Gym Co", ["2026-07-10", "2026-08-10", "2026-09-10"]), {}, 4).length === 0 },
  { point: "Renewals", kind: "deep valid", input: "Netflix renewal reminder already sent", expected: "Not sent again", assertion: "One reminder per renewal date", severity: "high", assert: "hard",
    run: () => { const m = monthly("Netflix", ["2026-10-17"], 649); return !evaluate(ni(m, { sentKeys: new Set(["t4:due:netflix:2026-11-17"]) })).events.some((e) => e.type === 4); } },
  { point: "Renewals", kind: "deep valid", input: "Hidden details: Netflix ₹649 renewing", expected: "'1 subscription renewing soon or missing' / 'Open Subscriptions for details.'", assertion: "No service name or amount on the lock screen", severity: "critical", assert: "hard",
    run: () => { const msg = evaluate(ni(monthly("Netflix", ["2026-10-17"], 649))).messages.find((x) => x.type === 4)!; return msg.title.endsWith("1 subscription renewing soon or missing") && msg.body === "Open Subscriptions for details." && noLeak(`${msg.title} ${msg.body}`, "Netflix", "649"); } },
  { point: "Renewals", kind: "deep valid", input: "Details shown: Prime ₹1,499 renewing in 7 days", expected: "'Amazon Prime ₹1,499 (yearly, in 7 days)'", assertion: "Yearly renewals say how far off", severity: "low", assert: "hard",
    run: () => { const prefs = { ...structuredClone(DEFAULT_PREFS), hideDetails: false }; return evaluate(ni(monthly("Amazon Prime", ["2025-11-21"], 1499), { prefs })).messages.find((x) => x.type === 4)!.body === "Amazon Prime ₹1,499 (yearly, in 7 days)"; } },

  /* ---------------------------------------------------------------- Recurring detection (gaps and 15% tolerance) */
  { point: "Recurring", kind: "boundary high", input: "'Gym Co' ₹100 then ₹115 (exactly +15%), 30 days apart", expected: "Detected monthly", assertion: "15% difference is inside tolerance", severity: "high", assert: "hard",
    run: () => detectRecurring(sheet([T("2026-09-17", 100, "health", "Gym Co"), T("2026-10-17", 115, "health", "Gym Co")]).txns, "2026-11-14").length === 1 },
  { point: "Recurring", kind: "boundary high", input: "'Gym Co' ₹100 then ₹115.01", expected: "Not detected", assertion: "Over 15% is a different charge", severity: "high", assert: "hard",
    run: () => detectRecurring(sheet([T("2026-09-17", 100, "health", "Gym Co"), T("2026-10-17", 115.01, "health", "Gym Co")]).txns, "2026-11-14").length === 0 },
  { point: "Recurring", kind: "boundary low", input: "Gaps 27 / 28 / 31 / 32 days", expected: "Only 28 and 31 count as monthly", assertion: "Monthly window is 28–31 days", severity: "high", assert: "hard",
    run: () => [["2026-09-01", "2026-09-28"], ["2026-09-01", "2026-09-29"], ["2026-09-01", "2026-10-02"], ["2026-09-01", "2026-10-03"]].map((d) => detectRecurring(monthly("Gym Co", d).txns, "2026-11-14").length).join() === "0,1,1,0" },
  { point: "Recurring", kind: "boundary high", input: "Gaps 357 / 358 / 372 / 373 days", expected: "Only 358 and 372 count as yearly", assertion: "Yearly window is 358–372 days", severity: "high", assert: "hard",
    run: () => [357, 358, 372, 373].map((g) => { const a = "2025-01-10"; const b = new Date(Date.parse(a) + g * 86400000).toISOString().slice(0, 10); const s = detectRecurring(monthly("Domain Co", [a, b]).txns, "2026-11-14"); return s.length ? s[0]!.cadence : "-"; }).join() === "-,yearly,yearly,-" },
  { point: "Recurring", kind: "garbage", input: "Charges 30 days then 365 days apart", expected: "Not detected", assertion: "Mixed cadences are not a subscription", severity: "high", assert: "hard",
    run: () => detectRecurring(monthly("Gym Co", ["2025-01-10", "2025-02-09", "2026-02-09"]).txns, "2026-11-14").length === 0 },

  /* ---------------------------------------------------------------- Data health: sheet format drift (type 6) */
  { point: "Format drift", kind: "deep valid", input: "Row dated 10 Nov with note '[time 24:00 order IST]'", expected: "t6:drift:2:time:… event", assertion: "Malformed time tags in the last 30 days alert the owner", severity: "high", assert: "hard",
    run: () => evKeys(sheet([T("2026-11-10", 200, "shopping", "Shop", "[time 24:00 order IST]")]), {}, 6).some((k) => k.startsWith("t6:drift:2:time:")) },
  { point: "Format drift", kind: "boundary low", input: "Same malformed tag on a row dated 1 Oct (44 days old)", expected: "No alert", assertion: "Old rows don't re-alert", severity: "low", assert: "hard",
    run: () => evKeys(sheet([T("2026-10-01", 200, "shopping", "Shop", "[time 24:00 order IST]")]), {}, 6).length === 0 },
  { point: "Format drift", kind: "deep valid", input: "Hidden details: drift on a 'Dinner at Toit' row", expected: "Body 'Open Flags for details.'", assertion: "Drift alerts don't leak row text when hidden", severity: "critical", assert: "hard",
    run: () => { const msg = evaluate(ni(sheet([T("2026-11-10", 200, "shopping", DINE, "[time 24:00 order IST]")]))).messages.find((x) => x.type === 6)!; return msg.body === "Open Flags for details." && noLeak(`${msg.title} ${msg.body}`, DINE, "24:00"); } },
];
