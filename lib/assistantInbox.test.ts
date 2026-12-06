import { describe, expect, it } from "vitest";
import { assistantAlerts, newSince } from "./assistantInbox";
import { sheetHealth } from "./assistantSetup";
import { parseSheet } from "./model";
import type { RawSheet } from "./schema";

const T = (row: number, v: unknown[]) => ({ row, v });
const ok = (row: number, date: string, amt: unknown, cat = "food & delivery", notes = "") => T(row, [date, amt, "Swiggy", cat, "HDFC UPI", "", notes, "", "", "", "", "", "", "", ""]);
const sheet = (tx: Array<{ row: number; v: unknown[] }>) => parseSheet({ fetchedAt: "", writesEnabled: false, transactions: tx, income: { header: ["Date", "Amount (INR)", "Type"], rows: [] }, splits: [], pendingMirror: [] } as unknown as RawSheet, { userName: "A" });

describe("newSince", () => {
  const m = sheet([ok(2, "2026-11-20", 100), ok(3, "2026-11-24", 250), ok(4, "2026-11-24", "USD 5"), ok(5, "bad", 40)]);
  it("first visit: nothing is new (the existing sheet counts as looked at)", () => {
    const n = newSince(m, null);
    expect(n.rows).toEqual([]);
    expect(n.maxRow).toBe(5);
  });
  it("rows after the marker, newest first; counted total and rows held out of totals", () => {
    const n = newSince(m, 2);
    expect(n.rows.map((t) => t.row)).toEqual([5, 4, 3]);
    expect(n.heldOut).toBe(2); // USD amount and unreadable date
    expect(n.countedP).toBe(25000 + 4000); // the bad-date row still has a rupee amount, but no date puts it in no period
  });
  it("marker at the end → nothing new", () => {
    expect(newSince(m, 5).rows).toEqual([]);
  });
});

describe("assistantAlerts", () => {
  it("clean and fresh → no alerts", () => {
    const m = sheet([ok(2, "2026-11-24", 100, "food & delivery", "[time 09:05 transaction IST]")]);
    expect(assistantAlerts(sheetHealth(m, "2026-11-25"), "2026-11-25")).toEqual([]);
  });
  it("problems → one fix alert naming the rows; stale → update-now prompt", () => {
    const m = sheet([ok(2, "2026-11-10", 100, "snacks"), ok(3, "2026-11-10", 50, "food & delivery", "[time 9:05 am]")]);
    const a = assistantAlerts(sheetHealth(m, "2026-11-25"), "2026-11-25");
    const fix = a.find((x) => x.kind === "fix")!;
    expect(fix.kind === "fix" && fix.rows).toBe(2);
    expect(fix.prompt).toContain("rows 2");
    const stale = a.find((x) => x.kind === "stale")!;
    expect(stale.kind === "stale" && stale.days).toBe(15);
    expect(stale.prompt).toMatch(/^Update my Broke Meter sheet/);
  });
  it("exactly the threshold is not stale", () => {
    const m = sheet([ok(2, "2026-11-21", 100)]);
    expect(assistantAlerts(sheetHealth(m, "2026-11-25"), "2026-11-25").some((x) => x.kind === "stale")).toBe(false);
  });
});
