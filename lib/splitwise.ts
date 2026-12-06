/**
 * Splitwise-style helpers for the Splits module (owner, 19 Nov 2026: "look at how Splitwise works and
 * improve our app" → build 1–6). All pure and in paise.
 *  - searchBills: find a bill by what it was for, who's in it, or an amount.
 *  - reminderText: the one-tap "Remind" message (amount, open bills, UPI pay link).
 *  - simplifyDebts: the fewest payments that settle a group (people can pay each other directly).
 *  - SplitTemplate: a saved way to split (a group's default split, a repeating bill).
 *  - Repeating bills: monthly templates; the app shows them as due and you confirm each month (never auto-written).
 */
import { z } from "zod";
import type { SplitEvent } from "./aggregations";
import type { ISODate } from "./dates";
import { shortDate } from "./dates";
import { formatINR, toPaise } from "./money";
import { SPLIT_METHODS, type SplitMethod } from "./splitMethods";
import { nameKey } from "./text";

/* ------------------------------------------------------------------ search */

const digits = (s: string) => s.replace(/[^\d.]/g, "");

/** Bills whose title or a person's name contains every word of the query, or whose amount matches ("450", "₹1,200"). */
export function searchBills(events: SplitEvent[], query: string): SplitEvent[] {
  const q = query.trim().toLowerCase();
  if (!q) return events;
  const words = q.split(/\s+/).filter(Boolean);
  const amountP = /^[₹\s\d,.]+$/.test(q) ? toPaise(digits(q)) : NaN;
  return events.filter((e) => {
    if (!Number.isNaN(amountP) && amountP > 0) {
      const total = e.rows.reduce((a, r) => a + r.shareP, 0);
      if ([e.outstandingP, total, ...e.rows.map((r) => r.shareP)].includes(amountP)) return true;
    }
    const hay = [e.title, ...e.rows.map((r) => r.name), ...e.rows.map((r) => r.note ?? "")].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/* ------------------------------------------------------------------ remind */

export type ReminderInput = {
  name: string;
  amountP: number;
  /** The amount in the person's currency, e.g. "S$40.12" (owner, 25 Nov). */
  alt?: string;
  bills: Array<{ title: string; date: ISODate | null; outstandingP: number }>;
  me: { name: string; upi: string | null } | null;
  payLink: string | null;
  /** What I owe them, already taken off amountP. */
  offsetP?: number;
};

/** Friendly WhatsApp-ready reminder. Lists up to 3 open bills (oldest first) and the UPI link when known. */
export function reminderText(r: ReminderInput): string {
  const first = r.name.split(" ")[0] || r.name;
  const bills = [...r.bills].filter((b) => b.outstandingP > 0).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const lines = [`Hi ${first}, a quick reminder: you owe me ${formatINR(r.amountP)}${r.alt ? ` (about ${r.alt})` : ""}.`];
  if (r.offsetP) lines.push(`(That's after the ${formatINR(r.offsetP)} I owe you.)`);
  if (bills.length) {
    lines.push("");
    for (const b of bills.slice(0, 3)) lines.push(`• ${b.title}${b.date ? ` (${shortDate(b.date)})` : ""}: ${formatINR(b.outstandingP)}`);
    if (bills.length > 3) lines.push(`• and ${bills.length - 3} more`);
  }
  if (r.me?.upi) {
    lines.push("", `UPI: ${r.me.upi}`);
    if (r.payLink) lines.push(`Pay in one tap: ${r.payLink}`);
  }
  lines.push("", "Thanks!");
  return lines.join("\n");
}

/* ------------------------------------------------------------------ simplify debts */

export const ME = "__me";
export type Transfer = { from: string; fromName: string; to: string; toName: string; amountP: number };

/**
 * Fewest payments to settle a group (Splitwise's "simplify debts"). Input: each person's net with you
 * (positive = they owe you). You are a node too. Amounts that cancel exactly are paired first, then the
 * largest payer pays the largest receiver; e.g. Rahul owes you ₹300 and you owe Asha ₹300 → "Rahul pays Asha
 * ₹300" (1 payment, not 2).
 */
export function simplifyDebts(people: Array<{ key: string; name: string; netP: number }>): Transfer[] {
  const myNet = people.reduce((a, p) => a + p.netP, 0); // > 0: I'm owed overall
  const nodes = [...people.filter((p) => p.netP !== 0).map((p) => ({ key: p.key, name: p.name, bal: -p.netP })), { key: ME, name: "You", bal: myNet }];
  // bal > 0: should receive; bal < 0: should pay.
  let payers = nodes.filter((n) => n.bal < 0).map((n) => ({ ...n, bal: -n.bal }));
  let receivers = nodes.filter((n) => n.bal > 0).map((n) => ({ ...n }));
  const out: Transfer[] = [];
  const pay = (p: { key: string; name: string }, r: { key: string; name: string }, amt: number) => out.push({ from: p.key, fromName: p.name, to: r.key, toName: r.name, amountP: amt });
  // 1. Exact matches settle two people with one payment.
  for (const p of [...payers].sort((a, b) => b.bal - a.bal || a.name.localeCompare(b.name))) {
    const r = receivers.filter((x) => x.bal === p.bal).sort((a, b) => a.name.localeCompare(b.name))[0];
    if (!r) continue;
    pay(p, r, p.bal);
    payers = payers.filter((x) => x !== p);
    receivers = receivers.filter((x) => x !== r);
  }
  // 2. Greedy for the rest.
  const order = (a: { bal: number; name: string }, b: { bal: number; name: string }) => b.bal - a.bal || a.name.localeCompare(b.name);
  while (payers.length && receivers.length) {
    payers.sort(order);
    receivers.sort(order);
    const p = payers[0]!, r = receivers[0]!;
    const amt = Math.min(p.bal, r.bal);
    pay(p, r, amt);
    p.bal -= amt;
    r.bal -= amt;
    if (!p.bal) payers.shift();
    if (!r.bal) receivers.shift();
  }
  return out;
}

/** Everyone settles with you (no simplifying). */
export function directPlan(people: Array<{ key: string; name: string; netP: number }>): Transfer[] {
  return people
    .filter((p) => p.netP !== 0)
    .sort((a, b) => Math.abs(b.netP) - Math.abs(a.netP) || a.name.localeCompare(b.name))
    .map((p) => (p.netP > 0 ? { from: p.key, fromName: p.name, to: ME, toName: "You", amountP: p.netP } : { from: ME, fromName: "You", to: p.key, toName: p.name, amountP: -p.netP }));
}

/** The plan to show: the simplified one only when it really saves payments; otherwise everyone settles with you. */
export function settlePlan(people: Array<{ key: string; name: string; netP: number }>): { transfers: Transfer[]; saved: number } {
  const direct = directPlan(people);
  const simple = simplifyDebts(people);
  return simple.length < direct.length ? { transfers: simple, saved: direct.length - simple.length } : { transfers: direct, saved: 0 };
}

/** Payments needed without simplifying: everyone settles with you. */
export const directTransfers = (people: Array<{ netP: number }>) => people.filter((p) => p.netP !== 0).length;

/* ------------------------------------------------------------------ split templates */

const METHOD_IDS = SPLIT_METHODS.map((m) => m.id) as [SplitMethod, ...SplitMethod[]];
export const SplitTemplateSchema = z.strictObject({
  method: z.enum(METHOD_IDS),
  members: z
    .array(z.strictObject({ name: z.string().trim().min(1).max(60), me: z.boolean().optional(), value: z.string().max(12) }))
    .min(1)
    .max(30),
});
export type SplitTemplate = z.infer<typeof SplitTemplateSchema>;

/** One line summary: "You 60% · Riya 40%" / "Equally: You, Riya, Kabir". */
export function describeTemplate(t: SplitTemplate): string {
  if (t.method === "equal") return `Equally: ${t.members.map((m) => m.name).join(", ")}`;
  const part = (v: string) => {
    const n = v || "0";
    if (t.method === "percent") return `${n}%`;
    if (t.method === "shares") return `${n} ${n === "1" ? "share" : "shares"}`;
    if (t.method === "exact") return `₹${n}`;
    return `${n.startsWith("-") ? "−" : "+"}₹${n.replace(/^[-+]/, "")}`;
  };
  return t.members.map((m) => `${m.name} ${part(m.value)}`).join(" · ");
}

/* ------------------------------------------------------------------ repeating bills */

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const RecurringSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]{4,40}$/),
  description: z.string().trim().min(1).max(120),
  totalP: z.number().int().positive().max(1e10),
  /** "me" = I pay and others owe me; otherwise the name of who pays (I owe them my part). */
  payer: z.string().trim().min(1).max(60),
  day: z.number().int().min(1).max(28),
  split: SplitTemplateSchema,
  groupId: z.string().max(40).optional(),
  startMonth: month,
  /** Last month added or skipped. */
  lastMonth: month.optional(),
  createdAt: z.string().max(40),
});
export type Recurring = z.infer<typeof RecurringSchema>;
export const RECURRING_MAX = 30;

export type RecurringOp =
  | { op: "create"; item: Omit<Recurring, "id" | "createdAt" | "lastMonth">; id: string }
  | { op: "delete"; id: string }
  | { op: "done"; id: string; month: string };

export function applyRecurringOp(list: Recurring[], op: RecurringOp, now: string): { ok: true; list: Recurring[]; summary: string } | { ok: false; error: string } {
  switch (op.op) {
    case "create": {
      if (list.length >= RECURRING_MAX) return { ok: false, error: "too_many" };
      const item = RecurringSchema.safeParse({ ...op.item, id: op.id, createdAt: now });
      if (!item.success) return { ok: false, error: "invalid" };
      if (list.some((x) => nameKey(x.description) === nameKey(item.data.description))) return { ok: false, error: "taken" };
      return { ok: true, list: [...list, item.data], summary: `Repeating bill "${item.data.description}" every month on day ${item.data.day}` };
    }
    case "delete": {
      const x = list.find((r) => r.id === op.id);
      if (!x) return { ok: false, error: "missing" };
      return { ok: true, list: list.filter((r) => r.id !== op.id), summary: `Stopped repeating "${x.description}"` };
    }
    case "done": {
      const x = list.find((r) => r.id === op.id);
      if (!x) return { ok: false, error: "missing" };
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(op.month)) return { ok: false, error: "invalid" };
      return { ok: true, list: list.map((r) => (r.id === op.id ? { ...r, lastMonth: op.month > (r.lastMonth ?? "") ? op.month : r.lastMonth } : r)), summary: `"${x.description}" handled for ${op.month}` };
    }
  }
}

/** Repeating bills due this month (its day has come, not yet added or skipped this month). */
export function dueRecurring(list: Recurring[], today: ISODate): Recurring[] {
  const m = today.slice(0, 7);
  const d = Number(today.slice(8, 10));
  return list.filter((r) => r.startMonth <= m && (r.lastMonth ?? "") < m && d >= r.day).sort((a, b) => a.day - b.day || a.description.localeCompare(b.description));
}
