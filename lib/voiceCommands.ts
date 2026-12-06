/**
 * Voice and typed commands (owner, 7 Dec): "split 600 dinner with Priya and Meera", "Priya paid me 300",
 * "mark H&M as one-time", "set personal care budget to 6000", "show budget". No AI: speech-to-text gives plain
 * text, and these fixed patterns turn it into one command. Nothing runs from here: every command opens the
 * normal screen pre-filled (or a confirm card), so the usual preview → confirm still applies.
 * Pure and tested (lib/voiceCommands.test.ts).
 */
import { CATEGORIES, TRANSFERS, BROTHERS } from "./categories";
import { merchantKey } from "./spendTags";

export type CountAs = "normal" | "one_time" | "regular" | "family";
export type VoiceTab = "overview" | "feed" | "budget" | "balances" | "income" | "insights" | "splits";

export type VoiceCommand =
  | { kind: "split"; totalP: number | null; description: string; people: Array<{ name: string; known: boolean }> }
  | { kind: "settle"; person: string; amountP: number | null; direction: "they_paid" | "i_paid" }
  | { kind: "count_as"; as: CountAs; row: number; merchant: string; amountP: number; date: string | null }
  | { kind: "add_expense"; amountP: number; merchant: string; category: string | null; payType: string | null }
  | { kind: "change"; row: number; merchant: string; field: "category" | "amount"; category?: string; amountP?: number }
  | { kind: "budget"; category: string; limitP: number }
  | { kind: "open"; tab: VoiceTab; sub?: "categories" | "trends" | "subs"; label: string }
  | { kind: "search"; query: string }
  | { kind: "unknown"; text: string; hint: string };

export type VoiceTxn = { row: number; date: string | null; merchant: string; amountP: number; category: string };
export type VoiceContext = { people: string[]; txns: VoiceTxn[] };

/* ------------------------------------------------------------------ numbers */

const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, k: 1000, lakh: 100000, lakhs: 100000, lac: 100000 };

/** "fifteen hundred" → "1500", "2 thousand 500" → "2500", "1.5k" → "1500", "1,500" → "1500", "₹600" → "600". */
export function normalizeNumbers(text: string): string {
  let s = text.toLowerCase().replace(/₹\s*/g, " ").replace(/(\d),(?=\d{2,3}\b)/g, "$1");
  s = s.replace(/\b(\d+(?:\.\d+)?)\s*(k|thousand|lakhs?|lac|hundred)\b/g, (_, n: string, u: string) => String(Math.round(parseFloat(n) * SCALES[u]!)));
  s = s.replace(/\b(rs\.?|inr|rupees?|bucks)\b/g, " ");
  // Runs of number words (and digits joined by them): "two thousand five hundred", "2000 and 500" stays apart.
  const tokens = s.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let total = 0, cur = 0, inNum = false;
  const flush = () => {
    if (inNum) out.push(String(total + cur));
    total = 0; cur = 0; inNum = false;
  };
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!.replace(/[^\w.&'-]/g, "");
    if (w in UNITS) {
      cur += UNITS[w]!;
      inNum = true;
    } else if (w in SCALES && inNum) {
      const sc = SCALES[w]!;
      if (sc === 100) cur = (cur || 1) * 100;
      else {
        total += (cur || 1) * sc;
        cur = 0;
      }
    } else if (/^\d+(\.\d+)?$/.test(w) && inNum && cur === 0 && total > 0) {
      cur = parseFloat(w); // "2 thousand 500"
    } else if (w === "and" && inNum && i + 1 < tokens.length && (tokens[i + 1]! in UNITS)) {
      continue; // "two hundred and fifty"
    } else {
      flush();
      out.push(tokens[i]!);
    }
  }
  flush();
  return out.join(" ").replace(/\s+/g, " ").trim();
}

const NUM = String.raw`(\d+(?:\.\d{1,2})?)`;
const toP = (n: string) => Math.round(parseFloat(n) * 100);

/* ------------------------------------------------------------------ matching */

function lev(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length]!;
}

/** A spoken name → a known person (exact, first name, or one letter off), else the name as said. */
export function matchPerson(said: string, people: string[]): { name: string; known: boolean } {
  const s = said.trim().toLowerCase().replace(/[^a-z\s]/g, "").replace(/\s+/g, " ");
  const title = said.trim().replace(/\b\w/g, (c) => c.toUpperCase());
  if (!s) return { name: title, known: false };
  const lower = people.map((p) => ({ p, l: p.toLowerCase(), f: p.toLowerCase().split(/\s+/)[0]! }));
  const hit =
    lower.find((x) => x.l === s) ??
    lower.find((x) => x.f === s) ??
    lower.find((x) => x.l.startsWith(s + " ")) ??
    (s.length >= 4 ? lower.find((x) => lev(x.f, s) <= 1) : undefined);
  return hit ? { name: hit.p, known: true } : { name: title, known: false };
}

/** Spoken merchant (+ optional amount) → the most recent matching transaction. "h and m" finds "H&M". */
export function matchTxn(said: string, txns: VoiceTxn[], amountP: number | null = null): VoiceTxn | null {
  const variants = [...new Set([merchantKey(said), merchantKey(said.replace(/\band\b/g, "")), merchantKey(said.replace(/\band\b/g, "&"))])].filter((k) => k.length >= 2);
  if (!variants.length) return null;
  const hits = txns.filter((t) => {
    const k = merchantKey(t.merchant);
    return k && variants.some((v) => k === v || k.includes(v) || (v.length >= 4 && v.includes(k)));
  });
  const byAmount = amountP !== null ? hits.filter((t) => t.amountP === amountP) : hits;
  const pool = byAmount.length ? byAmount : hits;
  return [...pool].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.row - a.row)[0] ?? null;
}

const SPEND_CATEGORIES = CATEGORIES.filter((c) => c !== TRANSFERS && c !== BROTHERS) as string[];
const CATEGORY_ALIASES: Array<[RegExp, string]> = [
  [/^(wellness|massage|spa|salon|grooming|personal care)$/, "personal care"],
  [/^(food delivery|delivery|food and delivery|food & delivery|swiggy|zomato)$/, "food & delivery"],
  [/^(dining|dining out|eating out|restaurants?|food dining out|food \(dining out\))$/, "food (dining out)"],
  [/^(quick commerce|instamart|blinkit|zepto)$/, "quick commerce"],
  [/^(local travel|cabs?|uber|ola|auto|metro|rides?)$/, "local travel"],
  [/^(subscriptions?|subs)$/, "subscriptions"],
  [/^(groceries|grocery)$/, "groceries"],
  [/^(travel|trips?|flights?)$/, "travel"],
  [/^(shopping|clothes)$/, "shopping"],
  [/^(entertainment|movies?)$/, "entertainment"],
  [/^(health|medical|medicine|pharmacy|gym)$/, "health"],
  [/^(other|others|misc|miscellaneous)$/, "other"],
];
export function matchCategory(said: string): string | null {
  const s = said.trim().toLowerCase().replace(/\s+/g, " ").replace(/^(the|my) /, "");
  if (SPEND_CATEGORIES.includes(s)) return s;
  for (const [re, c] of CATEGORY_ALIASES) if (re.test(s)) return c;
  return null;
}

const TABS: Array<[RegExp, Extract<VoiceCommand, { kind: "open" }>]> = [
  [/^(home|overview|dashboard|expenses|summary)$/, { kind: "open", tab: "overview", label: "Overview" }],
  [/^(transactions?|payments?|feed|spends?|spending)$/, { kind: "open", tab: "feed", label: "Transactions" }],
  [/^(budgets?|plan)$/, { kind: "open", tab: "budget", label: "Budget" }],
  [/^(balances?|accounts?|bank|banks|cards?|cash)$/, { kind: "open", tab: "balances", label: "Balances" }],
  [/^(money in|income|salary|refunds|paybacks)$/, { kind: "open", tab: "income", label: "Money in" }],
  [/^(insights|categories|category)$/, { kind: "open", tab: "insights", sub: "categories", label: "Insights → Categories" }],
  [/^(trends?)$/, { kind: "open", tab: "insights", sub: "trends", label: "Insights → Trends" }],
  [/^(subscriptions?|renewals)$/, { kind: "open", tab: "insights", sub: "subs", label: "Insights → Subscriptions" }],
  [/^(splits?|friends|who owes( me)?|owed|people)$/, { kind: "open", tab: "splits", label: "Splits" }],
];

const PAY_TYPES: Array<[RegExp, string]> = [
  [/^cash$/, "Cash"],
  [/^(upi|gpay|google pay|phonepe|paytm)$/, "UPI"],
  [/^(credit card|credit|card)$/, "Credit card"],
  [/^(debit card|debit)$/, "Debit card"],
  [/^(net banking|netbanking|bank transfer|neft|imps)$/, "Net banking"],
];

const AS: Array<[RegExp, CountAs]> = [
  [/^(one[ -]?time|1[ -]?time|one[ -]?off|1[ -]?off|once)$/, "one_time"],
  [/^(regular|recurring|repeat(ing)?)$/, "regular"],
  [/^(family|mom'?s|mum'?s|parents?'?)$/, "family"],
  [/^(normal|everyday|usual)$/, "normal"],
];
const asOf = (s: string) => AS.find(([re]) => re.test(s.trim()))?.[1] ?? null;

function splitNames(s: string): string[] {
  return s
    .split(/\s*(?:,|\band\b|&|\bplus\b)\s*/)
    .map((x) => x.replace(/^(the|my)\s+/, "").trim())
    .filter((x) => x && !/^(me|myself|i)$/.test(x));
}
/** "250 swiggy" / "swiggy 250" → merchant + amount. */
function merchantAndAmount(s: string): { merchant: string; amountP: number | null } {
  const m = s.match(new RegExp(String.raw`^(.*?)\s*\b${NUM}\b\s*(.*)$`));
  if (!m) return { merchant: s.trim(), amountP: null };
  return { merchant: `${m[1]} ${m[3]}`.replace(/\b(of|for|the)\b/g, " ").replace(/\s+/g, " ").trim(), amountP: toP(m[2]!) };
}

/* ------------------------------------------------------------------ parse */

export const EXAMPLES = [
  "Split 600 dinner with Priya and Meera",
  "Priya paid me 300",
  "I paid Rahul 450",
  "Mark H&M as one-time",
  "YesMadam is regular",
  "Spent 250 on Swiggy by UPI",
  "Change Swiggy 250 to dining out",
  "Set personal care budget to 6000",
  "Show budget",
];

export function parseVoice(raw: string, ctx: VoiceContext): VoiceCommand {
  const text = normalizeNumbers(raw).replace(/[.!?]+$/g, "").replace(/^(please|hey|ok|okay|can you|could you)\s+/g, "").replace(/\s+please$/, "").trim();
  const unknown = (hint = "Try one of the examples below."): VoiceCommand => ({ kind: "unknown", text: raw, hint });
  if (!text) return unknown("Say or type a command.");
  let m: RegExpMatchArray | null;

  // Budget: "set personal care budget to 6000", "budget for wellness 6000"
  if ((m = text.match(new RegExp(String.raw`^(?:set|change|make|update)?\s*(?:the |my )?(?:budget for |budget of )?(.+?)(?: budget)? (?:to|at|as|=)? ?${NUM}$`))) && /budget/.test(text)) {
    const cat = matchCategory(m[1]!.replace(/\bbudget\b/g, "").trim());
    if (!cat) return unknown(`I don't know the category "${m[1]!.replace(/\bbudget\b/g, "").trim()}".`);
    return { kind: "budget", category: cat, limitP: toP(m[2]!) };
  }

  // Split: "split 600 dinner with A and B", "add a split of 600 for dinner with A, B"
  if ((m = text.match(/^(?:add |create |new |make )?(?:a )?(?:new )?split(?: the bill| a bill| bill)?(?: of)?\s*(.*?)\s+with\s+(.+)$/))) {
    const { merchant, amountP } = merchantAndAmount(m[1]!.replace(/^(for|on|at)\s+/, ""));
    const names = splitNames(m[2]!);
    if (!names.length) return unknown("Who is it with? e.g. “split 600 dinner with Priya and Meera”.");
    return { kind: "split", totalP: amountP, description: merchant.replace(/^(for|on|at)\s+/, ""), people: names.map((n) => matchPerson(n, ctx.people)) };
  }

  // Settle: "Priya paid me 300", "got 300 from Priya", "I paid Rahul 450", "settle up with Priya"
  if ((m = text.match(/^settle(?: up)? with (.+)$/))) return { kind: "settle", person: matchPerson(m[1]!, ctx.people).name, amountP: null, direction: "they_paid" };
  if ((m = text.match(new RegExp(String.raw`^(?:i )?(?:got|received) ${NUM} from (.+)$`)))) return { kind: "settle", person: matchPerson(m[2]!, ctx.people).name, amountP: toP(m[1]!), direction: "they_paid" };
  if ((m = text.match(new RegExp(String.raw`^i (?:paid|sent|gave|returned) (?:back )?(?:${NUM} (?:to )?(.+)|(.+?) (?:back )?${NUM})$`)))) {
    const who = (m[2] ?? m[3])!.replace(/^to\s+/, "");
    const p = matchPerson(who, ctx.people);
    if (p.known) return { kind: "settle", person: p.name, amountP: toP((m[1] ?? m[4])!), direction: "i_paid" };
    // "I paid 250 to Swiggy" is an expense, not a friend: fall through.
  }
  if ((m = text.match(new RegExp(String.raw`^(.+?) (?:paid|sent|gave|returned|transferred) (?:me )?(?:back )?${NUM}(?: back)?$`)))) {
    const p = matchPerson(m[1]!, ctx.people);
    if (p.known || !/^i\b/.test(m[1]!)) return { kind: "settle", person: p.name, amountP: toP(m[2]!), direction: "they_paid" };
  }

  // Count as: "mark H&M as one-time", "YesMadam is regular", "treat apple care mom as family"
  if ((m = text.match(/^(?:mark|tag|set|count|make|treat|put)\s+(?:the\s+)?(.+?)\s+(?:as|to|under)\s+(?:a |an )?(.+?)(?:\s+(?:spend|expense|payment|purchase))?$/)) || (m = text.match(/^(?:the\s+)?(.+?)\s+is\s+(?:a |an )?(.+?)(?:\s+(?:spend|expense|payment|purchase))?$/))) {
    const as = asOf(m[2]!);
    if (as) {
      const { merchant, amountP } = merchantAndAmount(m[1]!);
      const t = matchTxn(merchant, ctx.txns, amountP);
      if (!t) return unknown(`I couldn't find a payment to "${merchant}".`);
      return { kind: "count_as", as, row: t.row, merchant: t.merchant, amountP: t.amountP, date: t.date };
    }
  }

  // Change: "change Swiggy 250 to dining out", "change the category of Swiggy to dining", "change Uber amount to 320"
  if ((m = text.match(/^(?:change|update|edit|fix|move)\s+(?:the\s+)?(?:category of\s+)?(.+?)\s+(?:category\s+|amount\s+)?(?:to|into)\s+(.+)$/))) {
    const isAmount = /\bamount\b/.test(text) || /^\d+(\.\d+)?$/.test(m[2]!.trim());
    const { merchant, amountP } = merchantAndAmount(m[1]!.replace(/\b(category|amount)\b/g, "").trim());
    const t = matchTxn(merchant, ctx.txns, isAmount ? null : amountP);
    if (!t) return unknown(`I couldn't find a payment to "${merchant}".`);
    if (isAmount) {
      const v = m[2]!.match(new RegExp(NUM));
      if (!v) return unknown("What should the amount be?");
      return { kind: "change", row: t.row, merchant: t.merchant, field: "amount", amountP: toP(v[1]!) };
    }
    const cat = matchCategory(m[2]!);
    if (!cat) return unknown(`I don't know the category "${m[2]}".`);
    return { kind: "change", row: t.row, merchant: t.merchant, field: "category", category: cat };
  }

  // Add expense: "spent 250 on Swiggy by UPI", "add 250 for lunch at Swiggy", "paid 120 for auto in cash"
  if ((m = text.match(new RegExp(String.raw`^(?:i\s+)?(?:spent|paid|add(?:ed)?(?:\s+an?)?(?:\s+expense)?(?:\s+of)?|log|new expense(?: of)?)\s+${NUM}\s+(?:on|for|at|to)?\s*(.+?)(?:\s+(?:by|with|using|via|through|in|on)\s+(cash|upi|gpay|google pay|phonepe|paytm|credit card|debit card|card|credit|debit|net banking|netbanking))?$`)))) {
    const merchant = m[2]!.replace(/^(?:lunch|dinner|breakfast|snacks)\s+(?:at|from)\s+/, "").trim();
    const pay = m[3] ? PAY_TYPES.find(([re]) => re.test(m![3]!))?.[1] ?? null : null;
    return { kind: "add_expense", amountP: toP(m[1]!), merchant: merchant.replace(/\b\w/g, (c) => c.toUpperCase()), category: null, payType: pay };
  }

  // Open / search: "show budget", "open balances", "show Swiggy transactions", "search Uber"
  if ((m = text.match(/^(?:open|show|go to|take me to|view|see)(?: me)?(?: the| my)?\s+(.+)$/))) {
    const what = m[1]!.trim();
    const tab = TABS.find(([re]) => re.test(what));
    if (tab) return tab[1];
    const q = what.replace(/\s+(transactions?|payments?|spends?|expenses?)$/, "").replace(/^(all|my)\s+/, "");
    if (q) return { kind: "search", query: q };
  }
  if ((m = text.match(/^(?:search|find|look up)(?: for)?\s+(.+)$/))) return { kind: "search", query: m[1]!.replace(/\s+(transactions?|payments?)$/, "").trim() };
  const tab = TABS.find(([re]) => re.test(text));
  if (tab) return tab[1];
  return unknown();
}

/** One line for the confirm card: what will happen. */
export function describe(c: VoiceCommand, fmt: (p: number) => string): string {
  switch (c.kind) {
    case "split":
      return `Split ${c.totalP !== null ? fmt(c.totalP) + " " : ""}${c.description ? `“${c.description}” ` : ""}equally between you and ${c.people.map((p) => p.name + (p.known ? "" : " (new)")).join(", ")}`;
    case "settle":
      return c.direction === "they_paid" ? `Record ${c.amountP !== null ? fmt(c.amountP) : "a payment"} from ${c.person}` : `Record ${c.amountP !== null ? fmt(c.amountP) : "a payment"} you paid ${c.person}`;
    case "count_as":
      return `Count ${c.merchant} (${fmt(c.amountP)}${c.date ? `, ${c.date}` : ""}) as ${c.as === "one_time" ? "one-time (this payment)" : c.as === "normal" ? "normal" : `${c.as} (every ${c.merchant} payment)`}`;
    case "add_expense":
      return `Add ${fmt(c.amountP)} at ${c.merchant}${c.payType ? ` by ${c.payType}` : ""}`;
    case "change":
      return c.field === "category" ? `Change ${c.merchant}'s category to ${c.category}` : `Change ${c.merchant}'s amount to ${fmt(c.amountP!)}`;
    case "budget":
      return `Set the ${c.category} budget to ${fmt(c.limitP)} a month`;
    case "open":
      return `Open ${c.label}`;
    case "search":
      return `Show transactions matching “${c.query}”`;
    case "unknown":
      return `Didn't catch a command in “${c.text}”`;
  }
}
