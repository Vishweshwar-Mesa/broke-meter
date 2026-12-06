import { describe, expect, it } from "vitest";
import { FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet, type Model } from "./model";
import { budgetAlerts, budgetMonth, BudgetPlanSchema, EMPTY_PLAN, suggestLimits, type BudgetPlan } from "./budget";
import { overview, customPeriod } from "./aggregations";

function T(date: string, amount: number, category: string, payment = "HSBC credit card xx1111", o: { excluded?: boolean } = {}) {
  return [date, amount, "Shop", o.excluded ? "transfers" : category, payment, "", "", "", "", "", "", "", "", "", ""];
}
function sheet(txns: unknown[][], income: Array<[string, number, string]> = []): Model {
  const raw = structuredClone(FIXTURE_SHEET);
  raw.transactions = txns.map((v, i) => ({ row: i + 2, v })) as never;
  raw.income = { header: ["Date", "Amount", "Type", "From", "Notes", "matched recovery (Transactions row)"], rows: income.map(([d, a, t], i) => ({ row: i + 2, v: [d, a, t, "Acme", "", ""] })) } as never;
  raw.splits = [] as never;
  return parseSheet(raw, { userName: "Vishu" });
}
const plan = (p: Partial<BudgetPlan>): BudgetPlan => ({ ...EMPTY_PLAN, ...p });

describe("income for budgets", () => {
  it("counts salary and pocket money; not paybacks, refunds or self transfers", () => {
    const m = sheet([], [["2026-11-01", 85000, "salary"], ["2026-11-05", 2000, "pocket money"], ["2026-11-03", 1000, "payback (split recovery)"], ["2026-11-04", 99, "refund"], ["2026-11-06", 5000, "self transfer"]]);
    expect(m.income.map((i) => [i.type, i.amountP])).toEqual([["salary", 8500000], ["pocket money", 200000]]);
  });
});

describe("a month against the plan", () => {
  const m = sheet(
    [
      T("2026-11-02", 3000, "food & delivery", "Axis UPI"),
      T("2026-11-05", 9000, "shopping"),
      T("2026-11-06", 500, "health", "Cash"),
      T("2026-11-07", 50000, "transfers", "", { excluded: true }),
      T("2026-10-10", 4000, "food & delivery"),
    ],
    [["2026-11-01", 85000, "salary"], ["2026-11-09", 99, "refund"]],
  );
  const p = plan({ expectedIncomeP: 8500000, savingsGoalPct: 30, categories: { "food & delivery": 1000000, shopping: 800000 }, payments: { credit: 800000 } });
  const b = budgetMonth(m, p, "2026-11", "2026-11-15");

  it("uses the same spending as Overview (excluded rows out, refunds off the total)", () => {
    expect(b.total.spentP).toBe(overview(m, customPeriod("2026-11-01", "2026-11-30"), "2026-11-15").totalP);
    expect(b.total.spentP).toBe(1250000 - 9900);
  });
  it("category lines: over, ahead of pace, unbudgeted", () => {
    const shop = b.categories.find((c) => c.key === "shopping")!;
    expect([shop.status, shop.leftP]).toEqual(["over", -100000]);
    const food = b.categories.find((c) => c.key === "food & delivery")!;
    expect(food.paceP).toBe(500000); // half the month gone
    expect(food.status).toBe("ok");
    expect(b.unbudgetedP).toBe(50000); // health
  });
  it("payment-type limit (credit card)", () => {
    expect(b.payments[0]).toMatchObject({ key: "credit", label: "Credit card", spentP: 900000, status: "over" });
  });
  it("income, savings goal and what's left", () => {
    expect(b.income.actualP).toBe(8500000);
    expect(b.savings.goalP).toBe(2550000); // 30% of ₹85,000
    expect(b.savings.savedP).toBe(8500000 - b.total.spentP);
    expect(b.total.limitP).toBe(1800000); // sum of category limits
    expect(b.daysLeft).toBe(15);
    expect(b.perDayLeftP).toBe(Math.floor((1800000 - b.total.spentP) / 15 / 100) * 100); // whole rupees
  });
  it("no category limits: income minus the savings goal is the spending limit", () => {
    const b2 = budgetMonth(m, plan({ expectedIncomeP: 8500000, savingsGoalP: 2000000 }), "2026-11", "2026-11-15");
    expect(b2.total.limitP).toBe(6500000);
  });
  it("alerts once per line and threshold, honouring the reminder switches", () => {
    const a = budgetAlerts(b, p);
    // Milestones (owner, 1 Dec): one alert per line for the highest step reached; both lines are past 100%.
    expect(a.map((x) => [x.key.replace(/:\d+$/, ""), x.status]).slice(0, 2)).toEqual([["budget:2026-11:shopping", "over"], ["budget:2026-11:credit", "over"]]);
    expect(a[2]!.key.startsWith("budget:2026-11:total:")).toBe(true); // the overall total has reached a milestone too
    expect(a.slice(0, 2).every((x) => x.milestone >= 100 && x.milestone % 5 === 0 && x.key.endsWith(`:${x.milestone}`))).toBe(true);
    expect(budgetAlerts(b, { ...p, reminders: { near: true, over: false, monthStart: true } }).map((x) => x.status)).toEqual(["near", "near", "near"]); // over lines fall back to their 95% step
  });
  it("milestones: 50%, 75%, then every 5%; exact paise maths at the edges", async () => {
    const { milestoneOf, BUDGET_MILESTONES } = await import("./budget");
    expect(BUDGET_MILESTONES.slice(0, 8)).toEqual([50, 75, 80, 85, 90, 95, 100, 105]);
    expect(BUDGET_MILESTONES.at(-1)).toBe(200);
    expect(milestoneOf(49999, 100000)).toBeNull();
    expect(milestoneOf(50000, 100000)).toBe(50);
    expect(milestoneOf(74999, 100000)).toBe(50);
    expect(milestoneOf(75000, 100000)).toBe(75);
    expect(milestoneOf(84999, 100000)).toBe(80);
    expect(milestoneOf(100000, 100000)).toBe(100);
    expect(milestoneOf(117000, 100000)).toBe(115);
    expect(milestoneOf(999999, 100000)).toBe(200);
    expect(milestoneOf(0, 100000)).toBeNull();
    expect(milestoneOf(500, 0)).toBeNull();
  });
  it("an empty plan has no plan", () => {
    expect(budgetMonth(m, EMPTY_PLAN, "2026-11", "2026-11-15").hasPlan).toBe(false);
  });
});

describe("suggested limits", () => {
  it("average of the last 3 full months, rounded up to ₹500, small categories left out", () => {
    const m = sheet([T("2026-10-03", 3200, "food & delivery"), T("2026-09-03", 2800, "food & delivery"), T("2026-08-03", 3000, "food & delivery"), T("2026-10-05", 50, "health"), T("2026-11-03", 99999, "shopping")]);
    expect(suggestLimits(m, "2026-11-15")).toEqual({ "food & delivery": 300000 });
  });
});

describe("plan validation", () => {
  it("rejects unknown fields and negative limits", () => {
    expect(BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, extra: 1 }).success).toBe(false);
    expect(BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, categories: { food: -1 } }).success).toBe(false);
    expect(BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, payments: { bitcoin: 1 } }).success).toBe(false);
  });
});
