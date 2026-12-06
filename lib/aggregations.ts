/**
 * View aggregations (spec §7): periods, Overview, Food & delivery, weekly bucketing, Splits events,
 * aging and Flags. Pure functions over the parsed Model; "today" is an IST calendar date passed in.
 */
import { DINING_OUT, FOOD_DELIVERY, categoryColorKey, categoryLabel } from "./categories";
import { everyday, familyRows } from "./spendTags";
import { brandOf } from "./brands";
import { paymentTypeTotals } from "./payments";
import {
  addDays,
  dateRange,
  diffDays,
  monthEnd,
  monthKey,
  monthLabel,
  monthStart,
  weekStart,
  type ISODate,
} from "./dates";
import type { DataIssue, Model, SplitRow, Txn } from "./model";
import {
  brothersP,
  netConsumptionP,
  refundsP,
  iOweSharesNotIncludedP,
  inPeriod,
  jVariantIssues,
  linkSplits,
  outstanding,
  personBalances,
  possibleSamePeople,
  recoveryCheck,
  type SyncState,
} from "./rules";

/* ------------------------------------------------------------------ Periods */

export type Period = { id: string; label: string; start: ISODate; end: ISODate; partial: boolean };

/** Calendar months present in the data (newest first) plus "Last 30 days". */
export function listPeriods(txns: Txn[], today: ISODate): Period[] {
  const months = new Set<string>();
  for (const t of txns) if (t.date && t.date <= today) months.add(monthKey(t.date));
  months.add(monthKey(today));
  const list: Period[] = [...months]
    .sort()
    .reverse()
    .map((k) => {
      const end = monthEnd(k);
      return { id: k, label: monthLabel(k), start: monthStart(k), end, partial: today >= monthStart(k) && today < end };
    });
  list.push({ id: "last30", label: "Last 30 days", start: addDays(today, -29), end: today, partial: false });
  return list;
}

/** Default = the latest month (marked partial when it has not ended). */
export function defaultPeriod(periods: Period[]): Period {
  return periods[0];
}

/** A custom date range (inclusive). Dates are swapped if given backwards. */
export function customPeriod(a: ISODate, b: ISODate): Period {
  const [start, end] = a <= b ? [a, b] : [b, a];
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const fmt = (d: ISODate, withYear: boolean) => `${Number(d.slice(8))} ${monthLabel(monthKey(d)).split(" ")[0]}${withYear ? ` ${d.slice(0, 4)}` : ""}`;
  return { id: `custom:${start}:${end}`, label: `${fmt(start, !sameYear)} – ${fmt(end, true)}`, start, end, partial: false };
}

/** Previous comparable period: previous calendar month; for "Last 30 days" or a custom range, the same number of days just before it. */
export function previousPeriod(p: Period): Period {
  if (p.id.startsWith("custom:")) {
    const days = diffDays(p.start, p.end) + 1;
    const end = addDays(p.start, -1);
    return { ...customPeriod(addDays(end, -(days - 1)), end), label: `previous ${days} days` };
  }
  if (p.id === "last30") return { id: "prev30", label: "Previous 30 days", start: addDays(p.start, -30), end: addDays(p.start, -1), partial: false };
  const [y, m] = p.id.split("-").map(Number);
  const k = `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, "0")}`;
  return { id: k, label: monthLabel(k), start: monthStart(k), end: monthEnd(k), partial: false };
}

/**
 * Like-for-like comparison window (owner feedback: a month in progress must not be compared with a whole
 * month). Month in progress → the same days of the previous month (1–14 Nov vs 1–14 Oct, clamped to that
 * month's length). Complete month → whole previous month. Last 30 days / custom → equal-length window before.
 */
export function comparisonPeriod(p: Period, today: ISODate): Period {
  const prev = previousPeriod(p);
  if (p.id === "last30" || p.id.startsWith("custom:")) return prev;
  if (!(today >= p.start && today < p.end)) return prev;
  const n = elapsedDays(p, today);
  const end = addDays(prev.start, n - 1) < prev.end ? addDays(prev.start, n - 1) : prev.end;
  const mon = prev.label.split(" ")[0];
  return { id: `${prev.id}:to:${end}`, label: `${Number(prev.start.slice(8))}–${Number(end.slice(8))} ${mon}`, start: prev.start, end, partial: false };
}

/** Days of the period that have happened (for averages). */
export function elapsedDays(p: Period, today: ISODate): number {
  const end = p.end < today ? p.end : today;
  return Math.max(0, diffDays(p.start, end) + 1);
}

/* ------------------------------------------------------------------ Overview */

export type CategorySlice = { category: string; colorKey: string | null; p: number; pct: number; count: number };
export type HeatCell = { date: ISODate; p: number; level: 0 | 1 | 2 | 3 | 4; inPeriod: boolean };

/** Level 0 = no spend; 1–4 = quarters of the period's max day. */
export function heatLevel(p: number, max: number): HeatCell["level"] {
  if (p <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((p / max) * 4))) as HeatCell["level"];
}

/**
 * Heatmap grid: full Mon–Sun weeks covering the period; cells outside it (or in the future) are blank.
 * Shading uses ONE scale for all months (the biggest single day in the data up to today), so the same
 * colour means the same spend whichever month you switch to.
 */
export function heatmapFor(model: Model, period: Pick<Period, "start" | "end">, today: ISODate): HeatCell[] {
  const lastDay = period.end < today ? period.end : today;
  const allDays = new Map<string, number>();
  for (const t of model.txns) {
    if (t.excluded || !t.date || t.date > today) continue;
    allDays.set(t.date, (allDays.get(t.date) ?? 0) + t.mineP);
  }
  const perDay = new Map([...allDays].filter(([d]) => d >= period.start && d <= lastDay));
  const max = Math.max(0, ...allDays.values());
  return dateRange(weekStart(period.start), addDays(weekStart(period.end), 6)).map((d) => {
    const inP = d >= period.start && d <= lastDay;
    const p = inP ? perDay.get(d) ?? 0 : 0;
    return { date: d, p, level: inP ? heatLevel(p, max) : 0, inPeriod: inP };
  });
}

/** Months that have data (oldest → newest), for the heatmap's own month switcher. */
export function heatmapMonths(periods: Period[]): Period[] {
  return periods.filter((p) => p.id !== "last30").reverse();
}

export function overview(model: Model, period: Period, today: ISODate) {
  const counted = model.txns.filter((t) => !t.excluded && inPeriod(t.date, period.start, period.end));
  // Hero = consumption net of refunds; the category split stays gross (refunds shown as their own line).
  const grossP = counted.reduce((a, t) => a + t.mineP, 0);
  const refunds = refundsP(model, period);
  const totalP = netConsumptionP(model, period);
  const prev = comparisonPeriod(period, today);
  const prevP = netConsumptionP(model, prev);

  const byCat = new Map<string, { p: number; count: number }>();
  for (const t of counted) {
    const c = byCat.get(t.category || "other") ?? { p: 0, count: 0 };
    c.p += t.mineP;
    c.count++;
    byCat.set(t.category || "other", c);
  }
  const categories: CategorySlice[] = [...byCat.entries()]
    .map(([category, c]) => ({ category, colorKey: categoryColorKey(category), p: c.p, count: c.count, pct: grossP > 0 ? (c.p / grossP) * 100 : 0 }))
    .sort((a, b) => b.p - a.p || a.category.localeCompare(b.category));

  const lastDay = period.end < today ? period.end : today;
  const days = period.start <= lastDay ? dateRange(period.start, lastDay) : [];
  // The daily trend line leaves one-time and regular spends out (they'd look like a spike in a habit); totals keep them.
  const perDay = new Map<string, number>();
  for (const t of counted) if (everyday(t)) perDay.set(t.date!, (perDay.get(t.date!) ?? 0) + t.mineP);
  const oneTime = counted.filter((t) => t.oneTime).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const oneTimeP = oneTime.reduce((a, t) => a + t.mineP, 0);
  const regular = counted.filter((t) => t.regular && !t.oneTime).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const regularP = regular.reduce((a, t) => a + t.mineP, 0);
  const family = familyRows(model, period.start, period.end > today ? today : period.end);
  const familyP = family.reduce((a, t) => a + t.amountP, 0);
  const daily = days.map((d) => ({ date: d, p: perDay.get(d) ?? 0 }));
  const heatmap = heatmapFor(model, period, today);

  const biggest = counted.reduce<Txn | null>((b, t) => (!b || t.mineP > b.mineP ? t : b), null);
  const elapsed = elapsedDays(period, today);
  const out = outstanding(model.splits);
  return {
    period,
    previous: prev,
    totalP,
    grossP,
    refundsP: refunds,
    prevP,
    deltaP: totalP - prevP,
    deltaPct: prevP > 0 ? ((totalP - prevP) / prevP) * 100 : null,
    categories,
    /** Owner: spend by Cash / UPI / Credit card / Debit card / … over the same counted rows. */
    paymentTypes: paymentTypeTotals(counted.map((t) => ({ payment: t.payment, p: t.mineP }))),
    daily,
    heatmap,
    /** One-time spends in this period (included in totalP). */
    oneTime,
    oneTimeP,
    /** Regular spends (merchant tagged "regular"): included in totalP, left out of the pace. */
    regular,
    regularP,
    /** Paid for family (merchant tagged "family"): not in totalP. */
    family,
    familyP,
    stats: {
      count: counted.length,
      avgPerDayP: elapsed > 0 ? Math.round((totalP - oneTimeP - regularP) / elapsed) : 0,
      biggest: biggest ? { row: biggest.row, merchant: biggest.merchant, p: biggest.mineP, date: biggest.date } : null,
      owedToMeP: out.owedToMeP,
      iOweP: out.iOweP,
      brothersP: brothersP(model.txns, period),
      iOweNotIncludedP: iOweSharesNotIncludedP(model.splits, period),
    },
  };
}

/* ------------------------------------------------------------------ Weekly */

export type WeekBucket = { start: ISODate; end: ISODate; p: number; orders: number; partial: boolean };

/** Weeks start Monday; the first/last week is partial when the period cuts it. */
export function weeklyBuckets(items: Array<{ date: ISODate | null; p: number }>, period: Period, today: ISODate): WeekBucket[] {
  const lastDay = period.end < today ? period.end : today;
  if (lastDay < period.start) return [];
  const buckets: WeekBucket[] = [];
  for (let ws = weekStart(period.start); ws <= lastDay; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6);
    const s = ws < period.start ? period.start : ws;
    const e = we > lastDay ? lastDay : we;
    buckets.push({ start: s, end: e, p: 0, orders: 0, partial: s !== ws || e !== we });
  }
  for (const it of items) {
    if (!it.date || it.date < period.start || it.date > lastDay) continue;
    const b = buckets.find((x) => it.date! >= x.start && it.date! <= x.end);
    if (b) {
      b.p += it.p;
      b.orders++;
    }
  }
  return buckets;
}

/* ------------------------------------------------------------------ Food */

/**
 * Delivery platform from merchant C and raw merchant N (owner feedback: "Cream Stone" came via Zomato per
 * N; "CTRLX Technologies (Ownly)" and "Ownly (CTRLX)" are one platform). Unknown → the merchant itself.
 */
const PLATFORMS: Array<[RegExp, string]> = [
  [/swiggy|instamart/i, "Swiggy"],
  [/zomato|blinkit/i, "Zomato"],
  [/ownly|ctrl\s*x/i, "Ownly"],
  [/swish/i, "Swish"],
  [/zepto/i, "Zepto"],
  [/eatsure/i, "EatSure"],
  [/magicpin/i, "magicpin"],
];
export function platformOf(t: Pick<Txn, "merchant" | "rawMerchant">): string {
  const hay = `${t.merchant} | ${t.rawMerchant}`;
  for (const [re, name] of PLATFORMS) if (re.test(hay)) return name;
  return t.merchant || t.rawMerchant || "Unknown";
}

export const ALL_FOOD = "all food";

/** Categories with spending in the period (biggest first), with "all food" offered when both food categories exist. */
export function categoryOptions(model: Model, period: Period): Array<{ id: string; label: string; p: number }> {
  const by = new Map<string, number>();
  for (const t of model.txns) {
    if (t.excluded || !inPeriod(t.date, period.start, period.end)) continue;
    const c = t.category || "other";
    by.set(c, (by.get(c) ?? 0) + t.mineP);
  }
  const list = [...by.entries()].map(([id, p]) => ({ id, label: categoryLabel(id), p })).sort((a, b) => b.p - a.p || a.label.localeCompare(b.label));
  const foodP = (by.get(FOOD_DELIVERY) ?? 0) + (by.get(DINING_OUT) ?? 0);
  if (by.has(FOOD_DELIVERY) || by.has(DINING_OUT)) list.unshift({ id: ALL_FOOD, label: "All food (delivery + dining out)", p: foodP });
  return list;
}

function inCategory(t: Txn, category: string): boolean {
  return category === ALL_FOOD ? t.category === FOOD_DELIVERY || t.category === DINING_OUT : (t.category || "other") === category;
}

/**
 * One category over a period: total, like-for-like comparison, count, per-week rate, average, breakdown by
 * subcategory (when the category has them, e.g. local travel → cabs), by merchant/platform, and weekly trend.
 */
export function categoryView(model: Model, category: string, period: Period, today: ISODate) {
  const rows = model.txns.filter((t) => !t.excluded && inCategory(t, category) && inPeriod(t.date, period.start, period.end));
  const totalP = rows.reduce((a, t) => a + t.mineP, 0);
  const prev = comparisonPeriod(period, today);
  const prevP = model.txns.filter((t) => !t.excluded && inCategory(t, category) && inPeriod(t.date, prev.start, prev.end)).reduce((a, t) => a + t.mineP, 0);
  const group = (keyOf: (t: Txn) => string | null) => {
    const m = new Map<string, { name: string; p: number; count: number }>();
    for (const t of rows) {
      const k = keyOf(t);
      if (k === null) continue;
      const e = m.get(k) ?? { name: k, p: 0, count: 0 };
      e.p += t.mineP;
      e.count++;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.p - a.p || a.name.localeCompare(b.name));
  };
  const isFood = category === ALL_FOOD || category === FOOD_DELIVERY || category === DINING_OUT;
  // Rows without a subcategory show as "Everything else" once any row has one, so the slices add up.
  const anySub = rows.some((t) => t.subcategory);
  const subcategories = group((t) => (t.subcategory ? categoryLabel(t.subcategory) : category === ALL_FOOD ? categoryLabel(t.category) : anySub ? "Everything else" : null));
  const brands = group((t) => brandOf(t));
  const platforms = isFood ? group((t) => (t.category === FOOD_DELIVERY ? platformOf(t) : null)) : [];
  const elapsed = elapsedDays(period, today);
  return {
    category,
    label: category === ALL_FOOD ? "All food" : categoryLabel(category),
    colorKey: category === ALL_FOOD ? categoryColorKey(FOOD_DELIVERY) : categoryColorKey(category),
    totalP,
    previous: prev,
    prevP,
    deltaPct: prevP > 0 ? ((totalP - prevP) / prevP) * 100 : null,
    count: rows.length,
    // Averages and the weekly trend leave one-time and regular spends out (owner, 1 + 7 Dec); totals keep them.
    perWeek: elapsed > 0 ? (rows.filter(everyday).length / elapsed) * 7 : 0,
    avgP: (() => { const r = rows.filter(everyday); return r.length ? Math.round(r.reduce((a, t) => a + t.mineP, 0) / r.length) : 0; })(),
    oneTimeP: rows.filter((t) => t.oneTime).reduce((a, t) => a + t.mineP, 0),
    subcategories,
    brands,
    platforms,
    weekly: weeklyBuckets(rows.filter(everyday).map((t) => ({ date: t.date, p: t.mineP })), period, today),
  };
}

/* ------------------------------------------------------------------ Splits events */

export type SplitEvent = {
  key: string;
  title: string;
  date: ISODate | null;
  txnRow: number | null;
  direction: SplitRow["direction"];
  rows: Array<SplitRow & { sync: SyncState | null }>;
  outstandingP: number;
  unnamedCount: number;
};

/** Event key: the linked Transactions row, else date + description (also used for "i owe" rows). */
export function eventKeyOf(s: SplitRow, links: Map<number, Txn>): string {
  const t = links.get(s.row);
  return t ? `t${t.row}` : `${s.direction}|${s.date ?? ""}|${s.description.toLowerCase()}`;
}

export function splitEvents(model: Model, now: Date, graceMinutes: number) {
  const links = linkSplits(model);
  const check = recoveryCheck(model, now, graceMinutes);
  const map = new Map<string, SplitEvent>();
  for (const s of model.splits) {
    const t = links.get(s.row);
    const key = eventKeyOf(s, links);
    const e = map.get(key) ?? {
      key,
      title: s.description || (t ? t.merchant + (t.notes ? ` · ${t.notes}` : "") : "Untitled"),
      date: s.date ?? t?.date ?? null,
      txnRow: t?.row ?? null,
      direction: s.direction,
      rows: [],
      outstandingP: 0,
      unnamedCount: 0,
    };
    e.rows.push({ ...s, sync: check.rowState.get(s.row) ?? null });
    e.outstandingP += s.outstandingP;
    if (s.unnamed) e.unnamedCount++;
    map.set(key, e);
  }
  const events = [...map.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.title.localeCompare(b.title));
  return {
    owedToMe: events.filter((e) => e.direction === "owed_to_me"),
    iOwe: events.filter((e) => e.direction === "i_owe"),
    totals: outstanding(model.splits),
    recovery: check,
  };
}

/* ------------------------------------------------------------------ Aging */

export const AGING_BUCKETS = [
  { id: "0-7", min: 0, max: 7 },
  { id: "8-30", min: 8, max: 30 },
  { id: "31-60", min: 31, max: 60 },
  { id: "60+", min: 61, max: Infinity },
] as const;

/** Days since the expense date; owed-to-me rows with balance > 0 only (a "paid" row still counts while a balance remains, so aging matches the outstanding total). */
export function aging(model: Model, today: ISODate) {
  const links = linkSplits(model);
  const buckets = AGING_BUCKETS.map((b) => ({ id: b.id, p: 0, count: 0 }));
  let undated = 0;
  for (const s of model.splits) {
    // Same definition as the "Others owe me" total (rules.outstanding): any share with money still owed.
    // A share marked "paid" that still has a balance is a data problem shown in Flags, but the money is still owed.
    if (s.direction !== "owed_to_me" || s.outstandingP <= 0) continue;
    const d = s.date ?? links.get(s.row)?.date ?? null;
    if (!d) {
      undated++;
      continue;
    }
    const age = Math.max(0, diffDays(d, today));
    const i = AGING_BUCKETS.findIndex((b) => age >= b.min && age <= b.max);
    buckets[i].p += s.outstandingP;
    buckets[i].count++;
  }
  return { buckets, undated };
}

/* ------------------------------------------------------------------ Flags (§7.6) */

export const NOTABLE_THRESHOLD_P = 200000; // ₹2,000

export type ReviewItem = { kind: "attribution_pending" | "unverified_order" | "unknown_payment" | "unnamed_split"; tab: "Transactions" | "Splits"; row: number; label: string; atStakeP: number };

export function flags(model: Model, now: Date, graceMinutes: number, dismissedPairs: Set<string> = new Set()) {
  const notable = model.txns
    .filter((t) => !t.excluded && t.amountP > NOTABLE_THRESHOLD_P)
    .map((t) => ({ row: t.row, date: t.date, merchant: t.merchant, amountP: t.amountP, mineP: t.mineP, isSplit: t.isSplit }))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));

  const needsReview: ReviewItem[] = [];
  for (const t of model.txns) {
    if (t.excluded) continue;
    if (t.flags.includes("attribution_pending")) needsReview.push({ kind: "attribution_pending", tab: "Transactions", row: t.row, label: `${t.merchant}: attribution pending`, atStakeP: t.mineP });
    if (t.flags.includes("unverified_order")) needsReview.push({ kind: "unverified_order", tab: "Transactions", row: t.row, label: `${t.merchant}: no order email, unverified`, atStakeP: t.mineP });
    if (t.flags.includes("unknown_payment")) needsReview.push({ kind: "unknown_payment", tab: "Transactions", row: t.row, label: `${t.merchant}: unknown payment source`, atStakeP: t.mineP });
  }
  for (const s of model.splits) {
    if (s.unnamed) needsReview.push({ kind: "unnamed_split", tab: "Splits", row: s.row, label: `${s.description || "Split"}: needs a name`, atStakeP: s.outstandingP });
  }

  const check = recoveryCheck(model, now, graceMinutes);
  const { people } = personBalances(model.splits);
  const same = possibleSamePeople(people, dismissedPairs);
  const dataQuality: DataIssue[] = [
    ...model.issues.filter((i) => i.kind !== "unnamed"), // unnamed rows live under Needs review
    ...check.issues,
    ...jVariantIssues(model.splits, people),
    ...same.map<DataIssue>((c) => ({
      kind: "possible_same_person",
      tab: "Splits",
      message: `Possible same person: ${c.a.name} and ${c.b.name}`,
      amountP: Math.abs(c.mergedNetP),
    })),
  ];
  return {
    notable,
    needsReview,
    dataQuality,
    syncing: check.txnChecks.filter((c) => c.state === "syncing"), // informational, not a flag
    count: notable.length + needsReview.length + dataQuality.length,
  };
}

/* ------------------------------------------------------------------ Feed helpers */

/** Feed rows: newest first; row order breaks ties (later sheet row = newer). */
export function feedOrder(txns: Txn[]): Txn[] {
  return [...txns].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.row - a.row);
}
