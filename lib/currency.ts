/**
 * Currencies (owner, 25 Nov): INR is the default and what the sheet stores; USD, EUR, SGD, GBP and CHF can be used
 * for accounts, people in Splits, hand-added expenses and the display. Foreign amounts are converted at the ECB
 * daily rate for the day they happened (owner decision, replacing "never convert"); weekends and holidays use the
 * last published rate before that day (up to 7 days back). No rate → not converted (stays "No INR amount").
 * Amounts are integers in minor units (paise / cents / rappen), like the rest of the app.
 */
import type { ISODate } from "./dates";

export const CURRENCIES = [
  { code: "INR", symbol: "₹", name: "Indian rupee", locale: "en-IN" },
  { code: "USD", symbol: "$", name: "US dollar", locale: "en-US" },
  { code: "EUR", symbol: "€", name: "Euro (Germany and the euro area)", locale: "de-DE" },
  { code: "SGD", symbol: "S$", name: "Singapore dollar", locale: "en-SG" },
  { code: "GBP", symbol: "£", name: "British pound", locale: "en-GB" },
  { code: "CHF", symbol: "CHF ", name: "Swiss franc", locale: "de-CH" },
] as const;
export type Cur = (typeof CURRENCIES)[number]["code"];
export const CUR_CODES = CURRENCIES.map((c) => c.code) as readonly Cur[];
export const isCur = (x: unknown): x is Cur => typeof x === "string" && (CUR_CODES as readonly string[]).includes(x);
export const curInfo = (c: Cur) => CURRENCIES.find((x) => x.code === c)!;

/** ECB rates: per date, units of each currency for 1 EUR (EUR itself = 1). */
export type FxTable = { rates: Record<ISODate, Partial<Record<Cur, number>>>; latest?: ISODate };

/** The rate table entry for a day, or the closest earlier published day within 7 days. */
export function ratesOn(fx: FxTable | null | undefined, date: ISODate | null): { date: ISODate; r: Partial<Record<Cur, number>> } | null {
  if (!fx || !date) return null;
  const days = Object.keys(fx.rates).filter((d) => d <= date).sort();
  const d = days.at(-1);
  if (!d) return null;
  if ((Date.parse(date) - Date.parse(d)) / 86_400_000 > 7) return null;
  return { date: d, r: fx.rates[d]! };
}

const perEur = (r: Partial<Record<Cur, number>>, c: Cur) => (c === "EUR" ? 1 : r[c]);

/** amount (minor units of `from`) → minor units of `to` at the rate for `date`. null when a rate is missing. */
export function convert(minor: number, from: Cur, to: Cur, fx: FxTable | null | undefined, date: ISODate | null): number | null {
  if (from === to) return minor;
  const day = ratesOn(fx, date);
  if (!day) return null;
  const a = perEur(day.r, from), b = perEur(day.r, to);
  if (!a || !b) return null;
  return Math.round((minor / a) * b);
}

/** The latest rate as "1 USD = ₹91.23" for labels. */
export function rateLabel(from: Cur, to: Cur, fx: FxTable | null | undefined, date: ISODate | null): string | null {
  const one = convert(10000, from, to, fx, date);
  return one === null ? null : `1 ${from} = ${formatCur(Math.round(one / 100) / 100, to)}`;
}

/**
 * A foreign amount written as text: "USD 23.60", "23.60 USD", "$23.60", "US$ 5", "€40", "EUR 1.234,50", "S$40",
 * "SGD40", "£12", "GBP 12", "CHF 9.90". INR text ("Rs 500", "₹500", "INR 500") is not foreign → null.
 */
export function parseForeign(text: unknown): { cur: Cur; minor: number } | null {
  const s = String(text ?? "").trim();
  if (!s || s.length > 40) return null;
  const SYM: Array<[RegExp, Cur]> = [
    [/^(?:usd|us\$)\s*/i, "USD"], [/\s*(?:usd)$/i, "USD"],
    [/^(?:sgd|s\$)\s*/i, "SGD"], [/\s*sgd$/i, "SGD"],
    [/^(?:eur|€)\s*/i, "EUR"], [/\s*(?:eur|€)$/i, "EUR"],
    [/^(?:gbp|£)\s*/i, "GBP"], [/\s*gbp$/i, "GBP"],
    [/^(?:chf)\s*/i, "CHF"], [/\s*chf$/i, "CHF"],
    [/^\$\s*/, "USD"],
  ];
  for (const [re, cur] of SYM) {
    if (!re.test(s)) continue;
    const num = s.replace(re, "").trim();
    // 1,234.50 or 1.234,50 (euro style) or 1234
    let n: number;
    if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(num) || /^\d+,\d{1,2}$/.test(num)) n = Number(num.replace(/\./g, "").replace(",", "."));
    else if (/^\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$/.test(num) || /^\d+(?:\.\d{1,2})?$/.test(num)) n = Number(num.replace(/,/g, ""));
    else return null;
    if (!Number.isFinite(n) || n <= 0 || n > 1e9) return null;
    return { cur, minor: Math.round(n * 100) };
  }
  return null;
}

/** "$1,234.50", "€40", "S$12.30", "CHF 9.90", "₹1,23,456" (INR uses Indian grouping). Whole units hide .00. */
export function formatCur(units: number, cur: Cur, opts: { signed?: boolean } = {}): string {
  const neg = units < 0;
  const abs = Math.abs(units);
  const info = curInfo(cur);
  const whole = Math.abs(abs - Math.round(abs)) < 0.005;
  const body = new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(whole ? Math.round(abs) : abs);
  const sign = neg ? "−" : opts.signed && abs > 0 ? "+" : "";
  return `${sign}${info.symbol}${body}`;
}

/** Text for an amount in a currency, for storing in the sheet / amount_text ("USD 23.60"). */
export const foreignText = (minor: number, cur: Cur) => `${cur} ${(minor / 100).toFixed(2)}`;
