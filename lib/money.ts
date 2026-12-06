/** Money in integer paise. toPaise mirrors Code.gs exactly (shared behaviour, tested on both). */
import { curInfo, formatCur, type Cur } from "./currency";

/** Tolerant amount → integer paise. Strips ₹, INR, Rs, commas, spaces. Blank = 0. Unparseable = NaN. */
export function toPaise(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? decimalToPaise(String(v)) : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/₹|INR|Rs\.?|,|\s/gi, "");
  if (s === "") return 0;
  return decimalToPaise(s);
}

/** Exact decimal-string → paise, rounding half away from zero (avoids 1.005*100 float errors). */
function decimalToPaise(s: string): number {
  if (/e/i.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  }
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === "" && !m[3])) return NaN;
  const frac = (m[3] || "") + "000";
  let p = (m[2] === "" ? 0 : parseInt(m[2], 10)) * 100 + parseInt(frac.slice(0, 2), 10);
  if (parseInt(frac.charAt(2), 10) >= 5) p += 1;
  return p === 0 ? 0 : m[1] === "-" ? -p : p;
}

/** Paise → rupees as a JS number (what the sheet stores). */
export function fromPaise(p: number): number {
  return p / 100;
}

/** 1234567 → "12,34,567" (Indian digit grouping). */
export function groupIndian(n: number): string {
  const s = String(Math.trunc(Math.abs(n)));
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last3}`;
}

/**
 * Paise → "₹1,23,456" or "₹5,028.75" (paise only when non-zero). Rounding to 2 decimals happens only here.
 * `signed`: prefix "+" for positive values; negatives always get "−".
 */
export function formatINR(p: number, opts: { signed?: boolean; symbol?: boolean } = {}): string {
  const neg = p < 0;
  const abs = Math.abs(Math.round(p));
  const rupees = Math.floor(abs / 100);
  const paise = abs % 100;
  const body = groupIndian(rupees) + (paise ? "." + String(paise).padStart(2, "0") : "");
  const sign = neg ? "−" : opts.signed && abs > 0 ? "+" : "";
  return `${sign}${opts.symbol === false ? "" : "₹"}${body}`;
}

/* ------------------------------------------------------------------ Display currency (client only) */

/**
 * The currency amounts are SHOWN in (owner, 25 Nov). Data stays in INR; screens convert at the latest ECB rate.
 * Set once by the app shell (null = INR). formatINR always stays rupees (UPI links, reminders, the sheet).
 */
let display: { cur: Cur; perInr: number; date: string } | null = null;
export function setDisplayCurrency(d: { cur: Cur; perInr: number; date: string } | null): void {
  display = d && d.cur !== "INR" && d.perInr > 0 ? d : null;
}
export const displayCur = (): Cur => display?.cur ?? "INR";
export const displayInfo = () => display;
/** INR paise → minor units of the display currency. */
export const toDisplayMinor = (p: number): number => (display ? Math.round(p * display.perInr) : p);
/** Like formatINR, in the display currency. */
export function formatMoney(p: number, opts: { signed?: boolean; symbol?: boolean } = {}): string {
  if (!display) return formatINR(p, opts);
  const s = formatCur(toDisplayMinor(p) / 100, display.cur, { signed: opts.signed });
  return opts.symbol === false ? s.replace(curInfo(display.cur).symbol, "") : s;
}

/** Sum helper for paise arrays. */
export function sumP(xs: number[]): number {
  let t = 0;
  for (const x of xs) t += x;
  return t;
}

/** Axis ticks in rupees: 50, 950, 1.5k, 12k, 1.2L. */
export function compactRupees(p: number): string {
  if (display) {
    const v = toDisplayMinor(p) / 100;
    const t1 = (n: number) => (Math.round(n * 10) / 10).toString();
    if (v >= 1e6) return `${t1(v / 1e6)}M`;
    if (v >= 1000) return `${t1(v / 1000)}k`;
    return String(Math.round(v));
  }
  const r = p / 100;
  const trim = (n: number) => (Math.round(n * 10) / 10).toString();
  if (r >= 100000) return `${trim(r / 100000)}L`;
  if (r >= 1000) return `${trim(r / 1000)}k`;
  return String(Math.round(r));
}
