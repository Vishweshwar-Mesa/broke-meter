/**
 * Pilot tracking (owner only; Part A metric, 17 Nov): monthly active uploaders. A user is "active" in a month when
 * they uploaded a statement, added an expense, or their connected sheet had rows dated that month. Kill criterion:
 * fewer than 3 of the first 10 invitees active in a 2nd month → stop and interview. Counts and dates only: no names
 * or emails ever leave the server.
 */
import type { ISODate } from "./dates";

export type PilotMode = "owner" | "app" | "own_sheet" | "no_profile";
export type PilotUser = { joined: ISODate; lastSignIn: ISODate | null; provider: string; mode: PilotMode; months: string[] };

export const FIRST_N = 10;
export const NEED_SECOND_MONTH = 3;
/** Give the 10th invitee two months before the kill criterion can be judged. */
export const JUDGE_AFTER_DAYS = 60;

const days = (a: ISODate, b: ISODate) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export type PilotSummary = {
  signups: number;
  newThisWeek: number;
  signedInThisWeek: number;
  withData: number;
  activeThisMonth: number;
  firstTen: { size: number; secondMonth: number; need: number; verdict: "collecting" | "on_track" | "pass" | "kill"; judgeOn: ISODate | null };
  users: PilotUser[];
};

export function pilotSummary(all: PilotUser[], today: ISODate): PilotSummary {
  const users = all.filter((u) => u.mode !== "owner").sort((a, b) => a.joined.localeCompare(b.joined));
  const month = today.slice(0, 7);
  const first = users.slice(0, FIRST_N);
  const secondMonth = first.filter((u) => new Set(u.months).size >= 2).length;
  const last = first[FIRST_N - 1];
  const judgeOn = last ? new Date(Date.parse(`${last.joined}T00:00:00Z`) + JUDGE_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10) : null;
  const canJudge = !!last && days(last.joined, today) >= JUDGE_AFTER_DAYS;
  const verdict: PilotSummary["firstTen"]["verdict"] =
    secondMonth >= NEED_SECOND_MONTH ? "pass" : canJudge ? "kill" : first.length < FIRST_N ? "collecting" : "on_track";
  return {
    signups: users.length,
    newThisWeek: users.filter((u) => days(u.joined, today) < 7).length,
    signedInThisWeek: users.filter((u) => u.lastSignIn && days(u.lastSignIn, today) < 7).length,
    withData: users.filter((u) => u.months.length > 0).length,
    activeThisMonth: users.filter((u) => u.months.includes(month)).length,
    firstTen: { size: first.length, secondMonth, need: NEED_SECOND_MONTH, verdict, judgeOn },
    users,
  };
}

/** Distinct YYYY-MM months from timestamps / dates. */
export function monthsOf(stamps: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const s of stamps) {
    const m = /^(\d{4}-\d{2})/.exec(String(s ?? ""));
    if (m) out.add(m[1]!);
  }
  return [...out].sort();
}
