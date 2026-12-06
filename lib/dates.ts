/**
 * Plain calendar dates ("YYYY-MM-DD") in Asia/Kolkata. Arithmetic is done on UTC midnights of the
 * calendar date, so there is never a timezone shift. "now" is always passed in (pure, testable).
 */
export type ISODate = string;

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+5:30, no DST
const DAY_MS = 86400000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;
const DMY_RE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

function valid(y: number, m: number, d: number): ISODate | null {
  const t = Date.UTC(y, m - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** Calendar date in IST for an instant. */
export function istDate(d: Date): ISODate {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Minutes since IST midnight for an instant. */
export function istMinutes(d: Date): number {
  const t = new Date(d.getTime() + IST_OFFSET_MS);
  return t.getUTCHours() * 60 + t.getUTCMinutes();
}

/**
 * Tolerant date cell → ISODate or null. Accepts "YYYY-MM-DD" (optionally with a time part, date taken
 * as written), Date objects (calendar date in IST), and Indian "DD/MM/YYYY", "DD-MM-YYYY", "DD.MM.YYYY".
 */
export function parseDateCell(v: unknown): ISODate | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : istDate(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  // A full timestamp with a zone ("…T23:59:00Z", "+05:30") is an instant: take its IST calendar day.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : istDate(new Date(t));
  }
  let m = ISO_RE.exec(s);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = DMY_RE.exec(s);
  if (m) return valid(+m[3], +m[2], +m[1]);
  return null;
}

const toT = (d: ISODate) => Date.parse(d + "T00:00:00Z");
const fromT = (t: number): ISODate => new Date(t).toISOString().slice(0, 10);

export function addDays(d: ISODate, n: number): ISODate {
  return fromT(toT(d) + n * DAY_MS);
}

/** Whole days from a to b (b − a). */
export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((toT(b) - toT(a)) / DAY_MS);
}

/** 0 = Monday … 6 = Sunday. */
export function weekday(d: ISODate): number {
  return (new Date(toT(d)).getUTCDay() + 6) % 7;
}

/** Monday of the week containing d. */
export function weekStart(d: ISODate): ISODate {
  return addDays(d, -weekday(d));
}

export function monthKey(d: ISODate): string {
  return d.slice(0, 7);
}

export function monthStart(key: string): ISODate {
  return `${key}-01`;
}

export function monthEnd(key: string): ISODate {
  const [y, m] = key.split("-").map(Number);
  return fromT(Date.UTC(y, m, 0));
}

/** Add months, clamping the day (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(d: ISODate, n: number): ISODate {
  const [y, m, day] = d.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return fromT(target.getTime());
}

export function addYears(d: ISODate, n: number): ISODate {
  return addMonths(d, 12 * n);
}

/** Inclusive list of dates from a to b. */
export function dateRange(a: ISODate, b: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** "14 Nov" */
export function shortDate(d: ISODate): string {
  const [, m, day] = d.split("-").map(Number);
  return `${day} ${MONTHS[m - 1]}`;
}

/** "HH:MM" → minutes, or null. */
export function parseHHMM(s: string | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s || "").trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

/** "14 Nov", or "20 Nov 2025" when the year differs from the reference date's. */
export function dateLabel(d: ISODate, ref: ISODate): string {
  return d.slice(0, 4) === ref.slice(0, 4) ? shortDate(d) : `${shortDate(d)} ${d.slice(0, 4)}`;
}
