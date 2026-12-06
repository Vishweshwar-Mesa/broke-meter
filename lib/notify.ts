/**
 * Notification evaluator (spec §7.7). Pure: given the parsed sheet, the time, preferences and the set
 * of already-sent event keys, it returns new events and the push messages to send now. It never
 * writes anything; the /api/notify/check route sends the messages and then records `markSent` keys.
 *
 * Event keys use row identity and never values the app itself edits (B/F/G/K), so a payment or name
 * the user sets in the app never produces a new notification. Rows the app wrote recently
 * (`pendingMirror`, plus `ownEditRows` from the caller) are skipped for "needs a name" events. The
 * data-health "out of sync" event is deliberately not suppressed: past the grace window it means
 * Instinct did not mirror an edit, which is exactly what it reports.
 */
import { parseTimeTag } from "./timeAnalysis";
import { budgetAlerts, budgetMonth, type BudgetPlan } from "./budget";
import { categoryLabel } from "./categories";
import { pushTitle } from "./brand";
import { addDays, diffDays, istDate, istMinutes, parseHHMM, weekStart, weekday, type ISODate } from "./dates";
import type { Model } from "./model";
import { formatINR } from "./money";
import { netConsumptionP, recoveryCheck } from "./rules";
import { detectRecurring, knownSubscriptions } from "./subscriptions";

/** Recurring charges found in the data need this many charges before they get renewal reminders. */
export const RECURRING_MIN_CHARGES = 3;

export const NOTIFY_TYPES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type NotifyType = (typeof NOTIFY_TYPES)[number];

export const NOTIFY_TYPE_LABELS: Record<NotifyType, string> = {
  1: "New split needs a name",
  2: "Owed to me over 30 days (weekly)",
  3: "I owe, pending over 7 days (weekly)",
  4: "Subscription renewing or missing",
  5: "Big, unknown-source or unverified transaction",
  6: "Data health",
  7: "Weekly summary (Sunday 9 am)",
  8: "Budget (50%, 75%, then every 5%; new month)",
};

export type NotifyPrefs = {
  enabled: Record<NotifyType, boolean>;
  /** Default ON: lock-screen text shows counts only (no amounts, no names). */
  hideDetails: boolean;
  quietStart: string; // "22:00" IST
  quietEnd: string; // "08:00" IST
};

export const DEFAULT_PREFS: NotifyPrefs = {
  enabled: { 1: true, 2: true, 3: true, 4: true, 5: true, 6: true, 7: false, 8: true },
  hideDetails: true,
  quietStart: "22:00",
  quietEnd: "08:00",
};

export type NotifyEvent = { type: NotifyType; key: string; row?: number; label: string; amountP?: number; detail?: string };

export type PushMessage = { type: NotifyType; title: string; body: string; url: string; tag: string; keys: string[] };

export type NotifyInput = {
  model: Model;
  now: Date;
  prefs: NotifyPrefs;
  sentKeys: ReadonlySet<string>;
  /** Vercel env WRITES_ENABLED: if true while the script reports writes off, writes were paused (W11). */
  envWritesEnabled: boolean;
  graceMinutes: number;
  ownEditRows?: ReadonlySet<number>;
  /** The owner's monthly budget (budget reminders). */
  budget?: BudgetPlan | null;
};

export type NotifyResult = { events: NotifyEvent[]; messages: PushMessage[]; held: boolean; markSent: string[] };

const BIG_TXN_P = 200000;
const NEW_TXN_DAYS = 2;
const SUMMARY_MINUTES = 9 * 60;

/** Quiet window in IST; wraps midnight when start > end. Equal start/end = no quiet hours. */
export function isQuiet(now: Date, start: string, end: string): boolean {
  const s = parseHHMM(start), e = parseHHMM(end);
  if (s === null || e === null || s === e) return false;
  const m = istMinutes(now);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/** Monday of the IST week, used as the key for weekly digests. */
function weekKey(today: ISODate): string {
  return weekStart(today);
}

export function computeEvents(input: Omit<NotifyInput, "prefs" | "sentKeys">): NotifyEvent[] {
  const { model, now, envWritesEnabled, graceMinutes } = input;
  const today = istDate(now);
  const own = new Set<number>([...(input.ownEditRows ?? []), ...model.pendingMirror.map((m) => m.row)]);
  const ev: NotifyEvent[] = [];
  const id = (s: { row: number; v: unknown[] }) => `${s.row}:${String(s.v[0] ?? "")}:${String(s.v[4] ?? "")}`;

  // 1. New split needs a name (Instinct created an unnamed row).
  for (const s of model.splits) {
    if (s.unnamed && !own.has(s.row)) ev.push({ type: 1, key: `t1:${id(s)}`, row: s.row, label: s.description || "Split", amountP: s.outstandingP });
  }
  // 2. Owed-to-me balances over 30 days (weekly digest).
  const wk = weekKey(today);
  const old = model.splits.filter((s) => s.direction === "owed_to_me" && s.outstandingP > 0 && s.statusKey !== "paid" && s.date && diffDays(s.date, today) > 30);
  if (old.length) ev.push({ type: 2, key: `t2:${wk}`, label: `${old.length}`, amountP: old.reduce((a, s) => a + s.outstandingP, 0) });
  // 3. "i owe" balances pending over 7 days (weekly).
  const owe = model.splits.filter((s) => s.direction === "i_owe" && s.outstandingP > 0 && s.date && diffDays(s.date, today) > 7);
  if (owe.length) ev.push({ type: 3, key: `t3:${wk}`, label: `${owe.length}`, amountP: owe.reduce((a, s) => a + s.outstandingP, 0) });
  // 4. Renewal reminders: a subscription renewing in ≤3 days (≤7 for yearly ones, which cost more), or an
  // expected charge missing. Covers known services and recurring charges spotted in the data (3+ charges,
  // so a one-off repeat doesn't nag).
  const subs = [...knownSubscriptions(model.txns, today), ...detectRecurring(model.txns, today).filter((s) => s.charges >= RECURRING_MIN_CHARGES)];
  for (const sub of subs) {
    const lead = sub.cadence === "yearly" ? 7 : 3;
    if (sub.daysUntil >= 0 && sub.daysUntil <= lead) ev.push({ type: 4, key: `t4:due:${sub.id}:${sub.nextDate}`, label: sub.name, amountP: sub.lastP, detail: sub.cadence === "yearly" ? `yearly:${sub.daysUntil}` : undefined });
    else if (sub.status === "overdue" && sub.confirmed) ev.push({ type: 4, key: `t4:missing:${sub.id}:${sub.nextDate}`, label: sub.name, amountP: sub.lastP });
  }
  // 5. New transaction over ₹2,000, unknown payment source, or no order email (last 2 days only).
  const since = addDays(today, -NEW_TXN_DAYS);
  for (const t of model.txns) {
    if (t.excluded || !t.date || t.date < since || t.date > today) continue;
    if (t.amountP > BIG_TXN_P || t.flags.includes("unknown_payment") || t.flags.includes("unverified_order")) {
      ev.push({ type: 5, key: `t5:${t.row}:${t.date}:${t.amountP}`, row: t.row, label: t.merchant || "Transaction", amountP: t.amountP });
    }
  }
  // 6. Data health: writes paused (once a day), recovery out of sync past the grace window.
  if (envWritesEnabled && !model.writesEnabled) ev.push({ type: 6, key: `t6:paused:${today}`, label: "Writes paused, check the log" });
  for (const c of recoveryCheck(model, now, graceMinutes).txnChecks) {
    // Not suppressed for own edits: past the grace window it means Instinct did not mirror the edit.
    if (c.state !== "out_of_sync") continue;
    ev.push({ type: 6, key: `t6:sync:${c.txnRow}:${c.recoveredP}`, row: c.txnRow, label: "Recovery out of sync", amountP: Math.abs(c.splitsSettledP - c.recoveredP) });
  }
  // 6b. Sheet format drift (owner alert): rows from the last 30 days that the app can't read as intended —
  //     unknown category, unreadable date or amount, malformed or doubled [time …] tag. Once per row and problem.
  const recent = addDays(today, -30);
  const recentRows = new Set(model.txns.filter((t) => !t.date || t.date >= recent).map((t) => t.row));
  for (const i of model.issues) {
    if (i.tab !== "Transactions" || !i.row || !recentRows.has(i.row)) continue;
    if (i.kind !== "unknown_category" && i.kind !== "bad_date" && i.kind !== "malformed_row") continue;
    ev.push({ type: 6, key: `t6:drift:${i.row}:${i.kind}:${i.message.slice(0, 40)}`, row: i.row, label: i.message });
  }
  for (const t of model.txns) {
    if (!t.date || t.date < recent) continue;
    const tag = parseTimeTag(t.notes);
    if (tag.status === "malformed" || tag.status === "conflict") ev.push({ type: 6, key: `t6:drift:${t.row}:time:${tag.raw.join("")}`, row: t.row, label: `Row ${t.row}: ${tag.status === "conflict" ? "two time tags" : `time tag "${tag.raw[0]}" not in the [time HH:MM kind IST] form`}` });
  }
  // 8. Budget: a limit 80% used or passed (once per month and line), and a new-month recap on the 1st from 9 am.
  if (input.budget) {
    const b = budgetMonth(model, input.budget, today.slice(0, 7), today);
    if (b.hasPlan) for (const a of budgetAlerts(b, input.budget)) ev.push({ type: 8, key: `t8:${a.key}`, label: a.label === "This month" ? "Your monthly budget" : categoryLabel(a.label), amountP: a.spentP, detail: `${a.status}:${a.milestone}:${a.limitP}` });
    if (b.hasPlan && input.budget.reminders.monthStart && today.endsWith("-01") && istMinutes(now) >= SUMMARY_MINUTES) {
      const last = budgetMonth(model, input.budget, addDays(today, -1).slice(0, 7), addDays(today, -1));
      ev.push({ type: 8, key: `t8:month:${today.slice(0, 7)}`, label: "New month", amountP: last.total.spentP, detail: last.savings.savedP !== null ? `saved:${last.savings.savedP}` : "start" });
    }
  }
  // 7. Weekly summary: Sunday from 9:00 am IST.
  if (weekday(today) === 6 && istMinutes(now) >= SUMMARY_MINUTES) ev.push({ type: 7, key: `t7:${today}`, label: "Weekly summary" });
  return ev;
}

const DEEP_LINK: Record<NotifyType, string> = {
  1: "/?tab=splits&view=events&filter=unnamed",
  2: "/?tab=splits&view=events",
  3: "/?tab=splits&view=events&section=i-owe",
  4: "/?tab=insights&section=subs",
  5: "/?tab=feed",
  6: "/?sheet=flags",
  7: "/?tab=overview",
  8: "/?tab=budget",
};

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Build one message per type from that type's new events. Hidden mode: counts only, no amounts/names. */
export function composeMessage(type: NotifyType, events: NotifyEvent[], hide: boolean, summary?: { spendP: number; owedP: number; iOweP: number }): PushMessage {
  const n = events.length;
  const sum = events.reduce((a, e) => a + (e.amountP ?? 0), 0);
  const names = events.map((e) => e.label).slice(0, 3).join(", ");
  let title = "", body = "";
  switch (type) {
    case 1:
      title = `${plural(n, "split")} need${n === 1 ? "s" : ""} a name`;
      body = hide ? "Open Splits to add names." : `${names}${n > 3 ? "…" : ""}`;
      break;
    case 2: {
      const rows = Number(events[0]?.label ?? 0);
      title = `${plural(rows, "balance")} owed to you for over 30 days`;
      body = hide ? "Open Splits to follow up." : `${formatINR(sum)} outstanding.`;
      break;
    }
    case 3: {
      const rows = Number(events[0]?.label ?? 0);
      title = `You owe ${plural(rows, "balance")} pending over 7 days`;
      body = hide ? "Open Splits to settle up." : `${formatINR(sum)} to pay back.`;
      break;
    }
    case 4:
      title = plural(n, "subscription") + " renewing soon or missing";
      body = hide ? "Open Subscriptions for details." : events.map((e) => `${e.label} ${formatINR(e.amountP ?? 0)}${e.detail?.startsWith("yearly:") ? ` (yearly, in ${plural(Number(e.detail.slice(7)), "day")})` : ""}`).join(", ");
      break;
    case 5:
      title = `${plural(n, "transaction")} to review`;
      body = hide ? "Open the feed to check." : events.map((e) => `${e.label} ${formatINR(e.amountP ?? 0)}`).slice(0, 3).join(", ");
      break;
    case 6:
      title = events.some((e) => e.key.startsWith("t6:paused"))
        ? "Writes paused, check the log"
        : events.every((e) => e.key.startsWith("t6:drift"))
          ? `Sheet format: ${plural(n, "row")} the app can't read as intended`
          : `${plural(n, "data problem")} to check`;
      body = hide ? "Open Flags for details." : events.map((e) => e.label).join(", ");
      break;
    case 8: {
      const month = events.find((e) => e.key.startsWith("t8:month"));
      const over = events.filter((e) => e.detail?.startsWith("over"));
      const near = events.filter((e) => e.detail?.startsWith("near"));
      const pctOf = (e: { detail?: string }) => Number(e.detail?.split(":")[1] ?? 0);
      const limitOf = (e: { detail?: string }) => Number(e.detail?.split(":")[2] ?? 0);
      if (month && events.length === 1) {
        const saved = month.detail?.startsWith("saved:") ? Number(month.detail.slice(6)) : null;
        title = "New month, fresh budget";
        body = hide ? "Open Budget to plan this month." : `Last month you spent ${formatINR(month.amountP ?? 0)}${saved !== null ? ` and saved ${formatINR(saved)}` : ""}.`;
      } else {
        // Hidden details: no category names on the lock screen either (matches type 4 hiding subscription names).
        const top = [...over, ...near].sort((a, b) => pctOf(b) - pctOf(a));
        title = hide
          ? over.length ? "A budget limit was reached" : `A budget is ${pctOf(top[0]!)}% used`
          : over.length ? `${over.some((e) => pctOf(e) > 100) ? "Over budget" : "Budget reached"}: ${over.map((e) => e.label).slice(0, 2).join(", ")}` : `${pctOf(top[0]!)}% of budget used: ${near.map((e) => e.label).slice(0, 2).join(", ")}`;
        body = hide ? "Open Budget for details." : top.map((e) => `${e.label} ${formatINR(e.amountP ?? 0)} of ${formatINR(limitOf(e))} (${pctOf(e)}%)`).slice(0, 3).join(", ");
      }
      break;
    }
    case 7:
      title = "Your weekly summary";
      body = hide || !summary ? "Open the app for this week's numbers." : `Spent ${formatINR(summary.spendP)} · owed to you ${formatINR(summary.owedP)} · you owe ${formatINR(summary.iOweP)}`;
      break;
  }
  return { type, title: pushTitle(title), body, url: DEEP_LINK[type], tag: `t${type}`, keys: events.map((e) => e.key) };
}

/**
 * Full evaluation. During quiet hours nothing is sent and nothing is marked sent (`held`), so the
 * same events go out on the first tick after quiet hours end. One notification per event key.
 */
export function evaluate(input: NotifyInput): NotifyResult {
  const all = computeEvents(input);
  const events = all.filter((e) => input.prefs.enabled[e.type] && !input.sentKeys.has(e.key));
  if (!events.length) return { events, messages: [], held: false, markSent: [] };
  if (isQuiet(input.now, input.prefs.quietStart, input.prefs.quietEnd)) return { events, messages: [], held: true, markSent: [] };

  const byType = new Map<NotifyType, NotifyEvent[]>();
  for (const e of events) byType.set(e.type, [...(byType.get(e.type) ?? []), e]);
  let summary: { spendP: number; owedP: number; iOweP: number } | undefined;
  if (byType.has(7)) {
    const today = istDate(input.now);
    const from = addDays(today, -6);
    summary = {
      spendP: netConsumptionP(input.model, { start: from, end: today }),
      owedP: input.model.splits.filter((s) => s.direction === "owed_to_me").reduce((a, s) => a + s.outstandingP, 0),
      iOweP: input.model.splits.filter((s) => s.direction === "i_owe").reduce((a, s) => a + s.outstandingP, 0),
    };
  }
  const messages = [...byType.entries()].sort((a, b) => a[0] - b[0]).map(([t, evs]) => composeMessage(t, evs, input.prefs.hideDetails, summary));
  return { events, messages, held: false, markSent: events.map((e) => e.key) };
}
