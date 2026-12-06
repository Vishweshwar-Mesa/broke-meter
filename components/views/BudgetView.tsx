"use client";
/**
 * Budget tab (owner, 17 Nov 2026): this month's plan vs. what was spent (same numbers as Overview),
 * income and savings, per-category and per-payment-type limits, and the plan editor.
 */
import { useEffect, useMemo, useState } from "react";
import { budgetRate, type RateUnit } from "@/lib/spendRate";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Badge, Card, CategoryDot, MoneyText, SegmentedControl, Switch, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { budgetMonth, EMPTY_PLAN, INCOME_KINDS, suggestForTotal, suggestLimits, type BudgetLine, type BudgetPlan } from "@/lib/budget";
import { BROTHERS, CATEGORIES, categoryLabel, TRANSFERS } from "@/lib/categories";
import { addMonths, monthKey, monthLabel, monthStart, type ISODate } from "@/lib/dates";
import type { Model } from "@/lib/model";
import { formatMoney, toPaise } from "@/lib/money";
import type { PaymentType } from "@/lib/payments";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const field = "h-11 w-full rounded-[12px] border border-border bg-raised px-3 text-t16 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
const SPEND_CATEGORIES = CATEGORIES.filter((c) => c !== TRANSFERS && c !== BROTHERS);
const PAY_LIMITS: Array<{ id: PaymentType; label: string }> = [
  { id: "credit", label: "Credit card" },
  { id: "upi", label: "UPI" },
  { id: "debit", label: "Debit card" },
  { id: "cash", label: "Cash" },
];
const STATUS: Record<BudgetLine["status"], { text: string; bar: string; tone: "accent" | "flag" | "bad" | "muted" }> = {
  ok: { text: "On track", bar: "bg-accent", tone: "accent" },
  ahead: { text: "Spending fast", bar: "bg-flag", tone: "flag" },
  near: { text: "Nearly used", bar: "bg-flag", tone: "flag" },
  over: { text: "Over", bar: "bg-bad", tone: "bad" },
};

function Bar({ l }: { l: BudgetLine }) {
  const w = Math.min(100, l.pct);
  const pace = l.limitP > 0 ? Math.min(100, (l.paceP / l.limitP) * 100) : 0;
  return (
    <div className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-raised" aria-hidden="true">
      {/* Owner, 1 Dec: amber from 80% used, red over 100%. */}
      <div className={cx("h-full rounded-full", l.pct > 100 ? "bg-bad" : l.pct >= 80 ? "bg-flag" : "bg-accent")} style={{ width: `${w}%` }} />
      {pace > 0 && pace < 100 && <span className="absolute top-0 h-full w-0.5 bg-text/40" style={{ left: `${pace}%` }} title="Where you'd be at an even pace" />}
    </div>
  );
}

function Line({ l, dot, current }: { l: BudgetLine; dot?: boolean; current?: boolean }) {
  return (
    <li className="py-2.5">
      <div className="flex items-baseline justify-between gap-3 text-t14">
        <span className="flex min-w-0 items-center gap-2">
          {dot && <CategoryDot category={l.key} />}
          <span className="truncate">{dot ? categoryLabel(l.label) : l.label}</span>
          {l.status !== "ok" && <Badge tone={STATUS[l.status].tone === "accent" ? "accent" : STATUS[l.status].tone === "bad" ? "bad" : "flag"}>{STATUS[l.status].text}</Badge>}
        </span>
        <span className="money shrink-0 text-right">
          {formatMoney(l.spentP)} <span className="text-t12 text-muted">of {formatMoney(l.limitP)}</span>
        </span>
      </div>
      <Bar l={l} />
      <p className={cx("mt-1 flex justify-between gap-2 text-t12", l.leftP < 0 ? "text-bad" : "text-muted")}>
        <span>{l.leftP >= 0 ? `${formatMoney(l.leftP)} left` : `${formatMoney(-l.leftP)} over`}</span>
        {current && l.regularP !== undefined ? (
          // Regular spends (a massage every few weeks) aren't a daily pace: show what's used and roughly how many more fit.
          <span>
            {formatMoney(l.regularP)} regular
            {l.regularLeft !== null && l.regularLeft !== undefined ? ` · about ${l.regularLeft} more ${l.regularLeft === 1 ? "fits" : "fit"}` : ""}
          </span>
        ) : current && (
          <span className={cx(l.allowanceLeftP > 0 && l.runRateP > l.allowanceLeftP && "text-flag")}>
            {formatMoney(l.runRateP)}/day so far · {l.allowanceLeftP > 0 ? `${formatMoney(l.allowanceLeftP)}/day left` : "nothing left"}
          </span>
        )}
      </p>
    </li>
  );
}

export function BudgetView({ model, today, plan, canEdit, refresh, onNeedUnlock }: { model: Model; today: ISODate; plan: BudgetPlan | null; isApp?: boolean; canEdit: boolean; refresh: () => Promise<unknown>; onNeedUnlock: () => void }) {
  const [month, setMonth] = useState(monthKey(today));
  const [editing, setEditing] = useState(false);
  const p = plan ?? EMPTY_PLAN;
  const b = useMemo(() => budgetMonth(model, p, month, today), [model, p, month, today]);
  const thisMonth = monthKey(today);
  const firstMonth = useMemo(() => model.txns.reduce<string>((m, t) => (t.date && monthKey(t.date) < m ? monthKey(t.date) : m), thisMonth), [model, thisMonth]);
  const t = b.total;

  return (
    <div className="flex flex-col gap-3" data-view="budget">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="Previous month" disabled={month <= firstMonth} onClick={() => setMonth(monthKey(addMonths(monthStart(month), -1)))} className="h-11 w-11 rounded-full text-t20 text-muted disabled:opacity-30">
          ‹
        </button>
        <p className="text-t15 font-semibold">
          {monthLabel(month)}
          {month === thisMonth ? " · this month" : ""}
        </p>
        <button type="button" aria-label="Next month" disabled={month >= thisMonth} onClick={() => setMonth(monthKey(addMonths(monthStart(month), 1)))} className="h-11 w-11 rounded-full text-t20 text-muted disabled:opacity-30">
          ›
        </button>
      </div>

      {!b.hasPlan ? (
        <section className="surface rounded-[20px] p-5">
          <h2 className="text-t20 font-semibold tracking-[-0.01em]">Plan your month</h2>
          <p className="mt-1 text-t14 text-muted">Set what you earn, what you want to save, and how much to spend on each category. Broke Meter suggests limits from your last 3 months and warns you at 80% and 100%.</p>
          <button type="button" onClick={() => (canEdit ? setEditing(true) : onNeedUnlock())} className="mt-4 h-12 w-full rounded-[12px] bg-accent text-t15 font-semibold text-canvas">
            Set up my budget
          </button>
          <p className="mt-3 text-t13 text-muted">
            Spent so far in {monthLabel(month)}: <MoneyText p={t.spentP} />
          </p>
        </section>
      ) : (
        <section className="surface rounded-[20px] p-4">
          <p className="label">{month === thisMonth ? "Left to spend" : "Result"}</p>
          <p className={cx("money-hero mt-1 text-t36 font-semibold leading-[40px]", t.leftP < 0 && "text-bad")}>{formatMoney(Math.abs(t.leftP))}</p>
          <p className="text-t13 text-muted">
            {t.leftP < 0 ? "over" : "left"} of {formatMoney(t.limitP)} · spent {formatMoney(t.spentP)}
            {b.refundsP > 0 ? ` (after ${formatMoney(b.refundsP)} refunds)` : ""}
          </p>
          <Bar l={t} />
          {(b.oneTimeP > 0 || b.regularP > 0) && (
            <p className="mt-1 text-t12 text-muted">
              Includes {[b.oneTimeP > 0 && `${formatMoney(b.oneTimeP)} one-time`, b.regularP > 0 && `${formatMoney(b.regularP)} regular`].filter(Boolean).join(" and ")}; the daily pace leaves {b.oneTimeP > 0 && b.regularP > 0 ? "them" : "it"} out.
            </p>
          )}
          {month === thisMonth && <BudgetRates spentP={t.spentP} habitSpentP={b.everydayP} limitP={t.limitP} elapsed={b.elapsed} daysLeft={b.daysLeft} />}
          {month === thisMonth && b.daysLeft > 0 && (
            <p className="mt-2 text-t14">
              {t.leftP > 0 ? (
                <>
                  About <MoneyText p={b.perDayLeftP} className="font-semibold" /> a day for the next {b.daysLeft} days
                </>
              ) : (
                <span className="text-bad">You&apos;ve used this month&apos;s budget.</span>
              )}
              {t.status === "ahead" && <span className="block text-t12 text-flag">You&apos;re spending faster than an even pace (the line on the bar).</span>}
            </p>
          )}
        </section>
      )}

      <Card
        title="Savings"
      >
        <dl className="grid grid-cols-2 gap-3 text-t14">
          <div>
            <dt className="text-t12 text-muted">Came in</dt>
            <dd className="money text-t18 font-semibold">{formatMoney(b.income.actualP)}</dd>
            {b.income.plannedP !== null && <dd className="text-t12 text-muted">expected {formatMoney(b.income.plannedP)}</dd>}
          </div>
          <div>
            <dt className="text-t12 text-muted">Saved so far</dt>
            <dd className={cx("money text-t18 font-semibold", (b.savings.savedP ?? 0) < 0 && "text-bad")}>{b.savings.savedP === null ? "—" : formatMoney(b.savings.savedP)}</dd>
            {b.savings.goalP !== null && (
              <dd className={cx("text-t12", b.savings.onTrack === false ? "text-flag" : "text-muted")}>
                goal {formatMoney(b.savings.goalP)}
                {b.savings.onTrack === false ? " · at this pace you'll miss it" : b.savings.onTrack ? " · on track" : ""}
              </dd>
            )}
          </div>
        </dl>
        <p className="mt-3 text-t12 text-muted">Income and other money in (salary, refunds, paybacks…) is in Accounts → Money in.</p>
      </Card>

      {b.categories.length > 0 && (
        <Card title="Categories">
          <ul className="divide-y divide-border">
            {b.categories.map((l) => (
              <Line key={l.key} l={l} dot current={month === thisMonth} />
            ))}
          </ul>
          {b.unbudgetedP > 0 && <p className="mt-2 text-t12 text-muted">Not budgeted: {formatMoney(b.unbudgetedP)} in other categories.</p>}
          {b.oneTimeP > 0 && <p className="mt-2 text-t12 text-muted">One-time spends ({formatMoney(b.oneTimeP)}) count against the month&apos;s total only, not a category.</p>}
        </Card>
      )}
      {b.payments.length > 0 && (
        <Card title="Paid with">
          <ul className="divide-y divide-border">
            {b.payments.map((l) => (
              <Line key={l.key} l={l} current={month === thisMonth} />
            ))}
          </ul>
        </Card>
      )}

      {b.hasPlan && (
        <button type="button" onClick={() => (canEdit ? setEditing(true) : onNeedUnlock())} className="min-h-[48px] rounded-[12px] border border-border text-t15 font-medium">
          Edit budget
        </button>
      )}

      {editing && <BudgetEditor model={model} today={today} plan={p} onClose={() => setEditing(false)} onSaved={refresh} />}
    </div>
  );
}

const rupees = (p: number | null | undefined) => (p ? String(p / 100) : "");
const paise = (s: string): number | null => {
  if (!s.trim()) return null;
  const p = toPaise(s);
  return Number.isNaN(p) || p < 0 ? NaN : p;
};

function BudgetEditor({ model, today, plan, onClose, onSaved }: { model: Model; today: ISODate; plan: BudgetPlan; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const toast = useToast();
  const suggested = useMemo(() => suggestLimits(model, today), [model, today]);
  const fresh = Object.keys(plan.categories).length === 0;
  const [income, setIncome] = useState(rupees(plan.expectedIncomeP));
  const [goalMode, setGoalMode] = useState<"amount" | "pct">(plan.savingsGoalPct !== null ? "pct" : "amount");
  const [goal, setGoal] = useState(plan.savingsGoalPct !== null ? String(plan.savingsGoalPct) : rupees(plan.savingsGoalP));
  const [cats, setCats] = useState<Record<string, string>>(() => Object.fromEntries(SPEND_CATEGORIES.map((c) => [c, rupees(fresh ? suggested[c] : plan.categories[c])])));
  const [pays, setPays] = useState<Record<string, string>>(() => Object.fromEntries(PAY_LIMITS.map((x) => [x.id, rupees(plan.payments[x.id])])));
  const [reminders, setReminders] = useState(plan.reminders);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const total = Object.values(cats).reduce((a, v) => a + (paise(v) || 0), 0);
  // Owner, 1 Dec: pick a monthly total and spread it over categories by your last 4 months' averages.
  const [totalInput, setTotalInput] = useState(total ? String(total / 100) : "");
  const spreadMonths = useMemo(() => suggestForTotal(model, today, 1).months, [model, today]);
  const spread = () => {
    const t = paise(totalInput);
    if (!t || Number.isNaN(t)) return setErr("Enter the monthly total first, like 40000.");
    const s = suggestForTotal(model, today, t);
    if (!Object.keys(s.limits).length) return setErr("Not enough past spending to suggest limits yet.");
    setErr(null);
    setCats(Object.fromEntries(SPEND_CATEGORIES.map((c) => [c, rupees(s.limits[c])])));
  };

  async function save() {
    setErr(null);
    const inc = paise(income);
    const g = goalMode === "pct" ? (goal.trim() ? Number(goal) : null) : paise(goal);
    const categories: Record<string, number> = {};
    for (const [c, v] of Object.entries(cats)) {
      const x = paise(v);
      if (Number.isNaN(x as number)) return setErr(`Check the amount for ${categoryLabel(c)}.`);
      if (x) categories[c] = x;
    }
    const payments: Record<string, number> = {};
    for (const [k, v] of Object.entries(pays)) {
      const x = paise(v);
      if (Number.isNaN(x as number)) return setErr("Check the payment limits.");
      if (x) payments[k] = x;
    }
    if (Number.isNaN(inc as number) || (g !== null && Number.isNaN(g)) || (goalMode === "pct" && g !== null && (g < 0 || g > 100))) return setErr("Check income and the savings goal.");
    setBusy(true);
    const r = await fetch("/api/budget", {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ expectedIncomeP: inc, savingsGoalP: goalMode === "amount" ? g : null, savingsGoalPct: goalMode === "pct" ? g : null, categories, payments, reminders }),
    }).catch(() => null);
    const body = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
    setBusy(false);
    if (r?.ok && body?.ok) {
      toast("Budget saved");
      await onSaved();
      onClose();
    } else setErr(body?.message ?? "Couldn't save. Try again.");
  }

  return (
    <BottomSheet open onClose={onClose} title="Monthly budget">
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-t12 text-muted">
          What you earn in a month (₹, optional)
          <input inputMode="decimal" placeholder="e.g. 60000" value={income} onChange={(e) => setIncome(e.target.value)} className={`${field} money`} />
        </label>
        <div className="flex flex-col gap-2">
          <p className="text-t12 text-muted">Savings goal each month</p>
          <SegmentedControl
            label="Savings goal as"
            value={goalMode}
            onChange={(v) => setGoalMode(v)}
            options={[
              { value: "amount", label: "Amount (₹)" },
              { value: "pct", label: "% of income" },
            ]}
          />
          <input inputMode="decimal" placeholder={goalMode === "pct" ? "e.g. 20" : "e.g. 10000"} value={goal} onChange={(e) => setGoal(e.target.value)} aria-label="Savings goal" className={`${field} money`} />
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <p className="label">Spending limits by category</p>
            <span className="money text-t13 text-muted">total {formatMoney(total)}</span>
          </div>
          <div className="mt-2 flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 text-t12 text-muted">
              Monthly total
              <input inputMode="decimal" placeholder="e.g. 40000" value={totalInput} onChange={(e) => setTotalInput(e.target.value)} className={`${field} money`} />
            </label>
            <button type="button" onClick={spread} className="h-11 shrink-0 rounded-[12px] bg-accent px-3 text-t13 font-semibold text-canvas">
              Spread it
            </button>
          </div>
          <p className="mt-1 text-t12 text-muted">
            Spreads the total over categories in proportion to your average monthly spend in {monthLabel(spreadMonths[0]!)}–{monthLabel(spreadMonths.at(-1)!)} (one-time and not-mine spends left out). Edit any category after.
          </p>
          {Object.keys(suggested).length > 0 && (
            <button type="button" onClick={() => setCats(Object.fromEntries(SPEND_CATEGORIES.map((c) => [c, rupees(suggested[c])])))} className="mt-1 min-h-[40px] text-t13 text-accent">
              Or fill with your last 3 months&apos; averages
            </button>
          )}
          <ul className="mt-1 flex flex-col gap-2">
            {SPEND_CATEGORIES.map((c) => (
              <li key={c} className="flex items-center gap-3">
                <CategoryDot category={c} />
                <span className="min-w-0 flex-1 truncate text-t14">{categoryLabel(c)}</span>
                <input inputMode="decimal" aria-label={`${categoryLabel(c)} limit`} placeholder={suggested[c] ? String(suggested[c] / 100) : "—"} value={cats[c] ?? ""} onChange={(e) => setCats({ ...cats, [c]: e.target.value })} className="money h-11 w-28 rounded-[12px] border border-border bg-raised px-3 text-right text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
              </li>
            ))}
          </ul>
          <p className="mt-1 text-t12 text-muted">Leave a category empty to not budget it.</p>
        </div>

        <div>
          <p className="label">Limits by how you pay (optional)</p>
          <ul className="mt-1 flex flex-col gap-2">
            {PAY_LIMITS.map((x) => (
              <li key={x.id} className="flex items-center gap-3">
                <span className="min-w-0 flex-1 text-t14">{x.label}</span>
                <input inputMode="decimal" aria-label={`${x.label} limit`} placeholder="—" value={pays[x.id] ?? ""} onChange={(e) => setPays({ ...pays, [x.id]: e.target.value })} className="money h-11 w-28 rounded-[12px] border border-border bg-raised px-3 text-right text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-col gap-1">
          <p className="label">Reminders</p>
          {(
            [
              ["near", "At 50%, 75%, then every 5% of a limit"],
              ["over", "When a limit is reached, then every 5% over"],
              ["monthStart", "At the start of each month"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex min-h-[48px] items-center justify-between gap-3 text-t14">
              {label}
              <Switch checked={reminders[k]} onChange={(v) => setReminders({ ...reminders, [k]: v })} label={label} />
            </label>
          ))}
        </div>

        {err && <p className="text-t13 text-bad">{err}</p>}
        <button type="button" disabled={busy} onClick={() => void save()} className="sticky bottom-0 h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas disabled:opacity-50">
          {busy ? "Saving…" : "Save budget"}
        </button>
      </div>
    </BottomSheet>
  );
}

export function IncomeSheet({ today, onClose, onSaved }: { today: ISODate; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const toast = useToast();
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<(typeof INCOME_KINDS)[number]>("salary");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <BottomSheet open onClose={onClose} title="Add income">
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          const r = await fetch("/api/income", { method: "POST", headers: H, body: JSON.stringify({ date, amount, kind, from, note: "" }) }).catch(() => null);
          const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
          setBusy(false);
          if (r?.ok && b?.ok) {
            toast("Income added");
            await onSaved();
            onClose();
          } else setErr(b?.message ?? "Couldn't save. Try again.");
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Amount (₹)
            <input inputMode="decimal" autoFocus placeholder="25000" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${field} money`} />
          </label>
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Date
            <input type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} className={field} />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Type
          <select value={kind} onChange={(e) => setKind(e.target.value as (typeof INCOME_KINDS)[number])} className={field}>
            {INCOME_KINDS.map((k) => (
              <option key={k} value={k}>
                {categoryLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-t12 text-muted">
          From (optional)
          <input placeholder={kind === "salary" ? "Employer" : kind === "pocket money" ? "e.g. Mom" : ""} maxLength={80} value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
        </label>
        {err && <p className="text-t13 text-bad">{err}</p>}
        <button type="submit" disabled={busy || !amount.trim()} className="h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas disabled:opacity-50">
          {busy ? "Saving…" : "Add income"}
        </button>
      </form>
    </BottomSheet>
  );
}

/** Your average vs the budget's even pace, per day / week / month (owner, 25 Nov). Unit shared with Overview. */
function BudgetRates({ spentP, habitSpentP, limitP, elapsed, daysLeft }: { spentP: number; habitSpentP: number; limitP: number; elapsed: number; daysLeft: number }) {
  const [unit, setUnit] = useState<RateUnit>("day");
  useEffect(() => {
    try {
      const u = localStorage.getItem("bm.avgUnit");
      if (u === "day" || u === "week" || u === "month") setUnit(u);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const pick = (u: RateUnit) => {
    setUnit(u);
    try {
      localStorage.setItem("bm.avgUnit", u);
    } catch {
      /* storage unavailable */
    }
  };
  const r = budgetRate({ spentP, habitSpentP, limitP, elapsed, daysLeft }, unit);
  if (!r) return null;
  const per = unit === "day" ? "a day" : unit === "week" ? "a week" : "this month";
  return (
    <div className="mt-3 rounded-[14px] bg-raised p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-t12 text-muted">Your pace</p>
        <div role="radiogroup" aria-label="Budget per" className="flex rounded-[10px] border border-border bg-card p-0.5">
          {(["day", "week", "month"] as const).map((u) => (
            <button key={u} type="button" role="radio" aria-checked={unit === u} onClick={() => pick(u)} className={cx("min-h-[32px] min-w-[44px] rounded-[8px] px-2 text-t12 font-semibold", unit === u ? "bg-raised text-text" : "text-muted")}>
              /{u}
            </button>
          ))}
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-t13">
        <div>
          <dt className="text-t12 text-muted">{unit === "month" ? "On pace for" : "You average"}</dt>
          <dd className={cx("money font-semibold", r.over ? "text-bad" : "text-good")}>{formatMoney(r.avgP)}</dd>
        </div>
        <div>
          <dt className="text-t12 text-muted">{unit === "month" ? "Budget" : "Budget allows"}</dt>
          <dd className="money font-semibold">{formatMoney(r.allowedP)}</dd>
        </div>
        <div>
          <dt className="text-t12 text-muted">{unit === "month" ? "Left" : `Left ${per}`}</dt>
          <dd className="money font-semibold">{r.leftPerP > 0 ? formatMoney(r.leftPerP) : "—"}</dd>
        </div>
      </dl>
      <p className={cx("mt-1 text-t12", r.over ? "text-bad" : "text-muted")}>
        {r.over ? `${formatMoney(r.diffP)} ${per} more than the budget's even pace.` : `${formatMoney(-r.diffP)} ${per} under the budget's even pace.`}
        {unit !== "month" && daysLeft > 0 ? ` Over ${elapsed} days so far, ${daysLeft} to go.` : ""}
      </p>
    </div>
  );
}
