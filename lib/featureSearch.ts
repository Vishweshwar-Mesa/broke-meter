/**
 * Search box in the header: find a feature by what you'd call it ("split a bill", "dark mode", "upload statement"),
 * plus quick jumps into your data (transactions by merchant, a person in Splits). Pure; the shell runs the actions.
 */
import type { Model } from "./model";
import { FAQS } from "./help";

export type FeatureAction =
  | { kind: "tab"; tab: "overview" | "feed" | "budget" | "balances" | "income" | "insights" | "splits"; sub?: "categories" | "trends" | "subs"; view?: "people" | "events" }
  | { kind: "sheet"; sheet: "settings" | "notifications" | "flags" | "profile" | "pilot" | "voice" }
  | { kind: "feedback"; type: FeedbackKind }
  | { kind: "href"; href: string }
  | { kind: "add_expense" }
  | { kind: "feed_search"; query: string };

export type FeedbackKind = "feedback" | "request" | "problem";
/** Who sees a feature: the sheet owner, an app account (uploads/by hand), an own-sheet account, everyone. */
export type Audience = "owner" | "app" | "own_sheet" | "demo";

export type Feature = { id: string; title: string; where: string; words: string; action: FeatureAction; only?: Audience[] };

export const FEATURES: Feature[] = [
  { id: "overview", title: "Overview", where: "Expenses", words: "home dashboard total spent this month summary", action: { kind: "tab", tab: "overview" } },
  { id: "transactions", title: "Transactions", where: "Expenses", words: "feed list expenses payments history search spends", action: { kind: "tab", tab: "feed" } },
  { id: "budget", title: "Budget", where: "Expenses", words: "limit plan savings goal left to spend daily allowance income target", action: { kind: "tab", tab: "budget" } },
  { id: "balances", title: "Balances", where: "Accounts", words: "bank balance account card dues credit card cash wallet net worth money in bank", action: { kind: "tab", tab: "balances" } },
  { id: "money-in", title: "Money in", where: "Accounts", words: "income salary refunds paybacks cashback deposits received", action: { kind: "tab", tab: "income" } },
  { id: "categories", title: "Categories", where: "Insights", words: "food delivery dining shopping travel brands restaurants where money goes breakdown", action: { kind: "tab", tab: "insights", sub: "categories" } },
  { id: "trends", title: "Trends", where: "Insights", words: "time of day week weekday hourly pattern night morning chart", action: { kind: "tab", tab: "insights", sub: "trends" } },
  { id: "subscriptions", title: "Subscriptions", where: "Insights", words: "recurring renewals netflix memberships monthly charges cancel", action: { kind: "tab", tab: "insights", sub: "subs" } },
  { id: "splits", title: "Splits", where: "Splits", words: "split a bill owe owes friends splitwise share settle up remind payback group", action: { kind: "tab", tab: "splits" } },
  { id: "people", title: "Who owes whom", where: "Splits → People", words: "people friends balances owe me i owe net settle", action: { kind: "tab", tab: "splits", view: "people" } },
  { id: "add", title: "Add an expense", where: "+ button", words: "add new expense manual cash entry log spend", action: { kind: "add_expense" }, only: ["app"] },
  { id: "upload", title: "Upload a statement", where: "Your data", words: "import pdf csv excel bank statement upload file", action: { kind: "href", href: "/setup" }, only: ["app", "own_sheet"] },
  { id: "assistant", title: "Let an assistant fill it", where: "Your data", words: "instinct claude chatgpt gemini bot ai automatic email prompts setup sheet", action: { kind: "href", href: "/setup" }, only: ["app", "own_sheet"] },
  { id: "sheet", title: "Connect a Google Sheet", where: "Your data", words: "google sheet apps script connect link", action: { kind: "href", href: "/setup" }, only: ["app", "own_sheet"] },
  { id: "voice", title: "Say a command", where: "Mic at the top", words: "voice speak say mic microphone dictate command talk speech", action: { kind: "sheet", sheet: "voice" } },
  { id: "tags", title: "One-time, regular or family", where: "Transactions → tap a payment", words: "one time one-off regular recurring family mom parent exclude not mine big payment massage budget average", action: { kind: "tab", tab: "feed" }, only: ["owner", "app", "own_sheet"] },
  { id: "review", title: "Needs attention", where: "Inbox", words: "flags problems review data quality check issues", action: { kind: "sheet", sheet: "flags" } },
  { id: "notifications", title: "Notifications", where: "Inbox", words: "alerts push bell reminders inbox", action: { kind: "sheet", sheet: "notifications" } },
  { id: "currency", title: "Currency", where: "Menu → Settings", words: "currency dollar usd euro eur german sgd singapore pound gbp chf swiss exchange rate foreign", action: { kind: "sheet", sheet: "settings" } },
  { id: "settings", title: "Settings", where: "Menu", words: "appearance dark mode light theme notifications push quiet hours preferences currency", action: { kind: "sheet", sheet: "settings" } },
  { id: "profile", title: "Profile", where: "Menu", words: "account name upi id sign out log out export download delete my data", action: { kind: "sheet", sheet: "profile" }, only: ["owner", "app", "own_sheet"] },
  { id: "share", title: "Share a view-only link", where: "Menu → Settings", words: "share link show someone view only", action: { kind: "sheet", sheet: "settings" }, only: ["owner"] },
  { id: "pilot", title: "Pilot numbers", where: "Menu", words: "users sign ups pilot tracking new users active", action: { kind: "sheet", sheet: "pilot" }, only: ["owner"] },
  { id: "faq", title: "FAQs", where: "Help", words: "help questions answers how faq support", action: { kind: "href", href: "/faq" } },
  { id: "features", title: "What Broke Meter can do", where: "Help", words: "features capabilities what can tour guide overview everything", action: { kind: "href", href: "/features" } },
  { id: "privacy", title: "Privacy", where: "Help", words: "privacy data policy dpdp safe", action: { kind: "href", href: "/privacy" } },
  { id: "request", title: "Request a feature", where: "Feedback", words: "feature request idea suggestion wish add please want", action: { kind: "feedback", type: "request" }, only: ["owner", "app", "own_sheet"] },
  { id: "problem", title: "Report a problem", where: "Feedback", words: "bug broken wrong error issue not working report", action: { kind: "feedback", type: "problem" }, only: ["owner", "app", "own_sheet"] },
  { id: "feedback", title: "Send feedback", where: "Feedback", words: "feedback comment tell contact help support", action: { kind: "feedback", type: "feedback" }, only: ["owner", "app", "own_sheet"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9₹ ]+/g, " ").replace(/\s+/g, " ").trim();

/** Score: every query word must prefix-match a word in the title or keywords; title hits rank higher. */
function score(f: Feature, words: string[]): number {
  const title = norm(f.title).split(" ");
  const all = [...title, ...norm(`${f.words} ${f.where}`).split(" ")];
  let s = 0;
  for (const w of words) {
    if (title.some((t) => t.startsWith(w))) s += 3;
    else if (all.some((t) => t.startsWith(w))) s += 1;
    else return 0;
  }
  return s + (norm(f.title).startsWith(words.join(" ")) ? 2 : 0);
}

export type SearchHit = { id: string; title: string; where: string; action: FeatureAction };

export function searchFeatures(query: string, audience: Audience, model: Model | null): SearchHit[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const features = FEATURES.filter((f) => !f.only || f.only.includes(audience))
    .map((f) => ({ f, s: score(f, words) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 6)
    .map(({ f }) => ({ id: f.id, title: f.title, where: f.where, action: f.action }));
  const hits: SearchHit[] = [...features];
  // Answers from the FAQ (every word must appear in the question, answer or tags).
  for (const f of FAQS.filter((f) => words.every((w) => norm(`${f.q} ${f.a.join(" ")} ${f.tags}`).split(" ").some((t) => t.startsWith(w)))).slice(0, 3))
    hits.push({ id: `faq:${f.id}`, title: f.q, where: "FAQ", action: { kind: "href", href: `/faq#${f.id}` } });
  if (model && query.trim().length >= 2) {
    const q = query.trim().toLowerCase();
    const n = model.txns.filter((t) => !t.excluded && `${t.merchant} ${t.notes} ${t.rawMerchant}`.toLowerCase().includes(q)).length;
    if (n) hits.push({ id: "data:txns", title: `Transactions matching “${query.trim()}”`, where: `${n} found`, action: { kind: "feed_search", query: query.trim() } });
    const people = [...new Set(model.splits.map((s) => s.name).filter((name) => name && name.toLowerCase().includes(q)))].slice(0, 3);
    for (const p of people) hits.push({ id: `data:person:${p}`, title: p, where: "Splits → People", action: { kind: "tab", tab: "splits", view: "people" } });
  }
  return hits;
}
