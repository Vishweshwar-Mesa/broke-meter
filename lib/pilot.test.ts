import { describe, expect, it } from "vitest";
import { monthsOf, pilotSummary, type PilotUser } from "./pilot";
import { healthMessage } from "./server/cronHandlers";
import { sheetActiveThisMonth } from "./server/pilotHandlers";

const u = (joined: string, months: string[] = [], o: Partial<PilotUser> = {}): PilotUser => ({ joined, lastSignIn: joined, provider: "google", mode: "app", months, ...o });

describe("pilotSummary", () => {
  it("leaves the owner out and counts sign-ups, this week, data and this month", () => {
    const s = pilotSummary([u("2026-11-17", [], { mode: "owner" }), u("2026-11-17"), u("2026-11-24", ["2026-11"], { lastSignIn: "2026-11-24" }), u("2026-11-20", ["2026-10", "2026-11"], { mode: "own_sheet" })], "2026-11-25");
    expect(s.signups).toBe(3);
    expect(s.newThisWeek).toBe(2); // joined 20 and 24 Nov
    expect(s.signedInThisWeek).toBe(2);
    expect(s.withData).toBe(2);
    expect(s.activeThisMonth).toBe(2);
    expect(s.firstTen).toMatchObject({ size: 3, secondMonth: 1, need: 3, verdict: "collecting", judgeOn: null });
    expect(JSON.stringify(s)).not.toMatch(/@|name/i); // counts and dates only
  });
  it("3 of the first 10 active in a 2nd month → pass, even early", () => {
    const ten = Array.from({ length: 10 }, (_, i) => u(`2026-11-${String(10 + i).padStart(2, "0")}`, i < 3 ? ["2026-11", "2026-12"] : ["2026-11"]));
    expect(pilotSummary(ten, "2026-12-05").firstTen.verdict).toBe("pass");
  });
  it("only 2 of 10 after the 10th invitee has had 60 days → kill; before that → on track", () => {
    const ten = Array.from({ length: 10 }, (_, i) => u(`2026-11-${String(10 + i).padStart(2, "0")}`, i < 2 ? ["2026-11", "2026-12"] : []));
    expect(pilotSummary(ten, "2027-01-18").firstTen).toMatchObject({ verdict: "kill", judgeOn: "2027-01-18" }) // 10th joined 19 Nov + 60 days;
    expect(pilotSummary(ten, "2027-01-17").firstTen.verdict).toBe("on_track");
  });
  it("only the first 10 by sign-up date are judged", () => {
    const users = [...Array.from({ length: 10 }, (_, i) => u(`2026-11-${String(10 + i).padStart(2, "0")}`)), ...Array.from({ length: 5 }, () => u("2026-12-01", ["2026-12", "2027-01"]))];
    expect(pilotSummary(users, "2027-02-01").firstTen.secondMonth).toBe(0);
  });
});

describe("activity helpers", () => {
  it("monthsOf: distinct sorted months, junk ignored", () => {
    expect(monthsOf(["2026-11-24T10:00:00Z", "2026-10-01", "2026-11-02", null, "", "garbage"])).toEqual(["2026-10", "2026-11"]);
  });
  it("a connected sheet is active this month only with rows dated this month", () => {
    expect(sheetActiveThisMonth([{ v: ["2026-11-24", 100] }], "2026-11-25")).toBe(true);
    expect(sheetActiveThisMonth([{ v: ["2026-10-24", 100] }, { v: ["bad"] }], "2026-11-25")).toBe(false);
  });
});

describe("daily owner push: assistant sheets", () => {
  const base = { accounts: 4, newAccounts: 0, imports: 0, importedRows: 0, feedback: 0, brokenSheets: 0, signinFails: 0, importFails: 0, emailFails: 0, dbBytes: 1 };
  it("names sheets with rows to fix and quiet assistants, as counts", () => {
    const m = healthMessage({ ...base, assistantFix: 2, assistantStale: 1 });
    expect(m.body).toContain("2 user sheets have rows to fix");
    expect(m.body).toContain("1 assistant quiet for 4+ days");
    expect(m.title).toBe("Pilot: 2 things to check");
  });
  it("absent counts change nothing", () => {
    expect(healthMessage(base).title).toBe("Pilot: all good");
  });
});
