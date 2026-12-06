import { describe, expect, it } from "vitest";
import { dayLabel, describeEntry, type LogEntry } from "./activity";
import type { SplitRow } from "./model";

const sr = (row: number, name: string, description: string, direction: SplitRow["direction"], outstandingP = 0) => ({ row, name, description, direction, outstandingP, unnamed: !name }) as SplitRow;
const byRow = new Map([
  [77, sr(77, "Ananya Iyer", "Domino's Pizza", "owed_to_me", 461600)],
  [9, sr(9, "Rohan", "Concert tickets", "i_owe", 150000)],
  [12, sr(12, "", "Goa villa", "owed_to_me")],
]);
const at = "2026-11-19T10:00:00Z";
const E = (o: Partial<LogEntry>): LogEntry => ({ at, action: "x", ok: true, summary: "", ...o });

describe("Activity in plain words", () => {
  it("payments: who paid whom, how much, for which bill", () => {
    const got = describeEntry(E({ action: "set_paid", rows: [77], changes: [[77, "F", 0, 250], [77, "K", "pending", "partially paid"]], summary: "Payment on row 77: paid so far ₹250 (partially paid)" }), byRow);
    expect(got.title).toBe("Ananya Iyer paid you ₹250 · Domino's Pizza");
    expect(got.lines[0]).toBe("Domino's Pizza: ₹0 → ₹250 paid (partially paid)");
    expect(describeEntry(E({ action: "set_paid", rows: [9], changes: [[9, "F", 0, 1500]] }), byRow).title).toBe("You paid Rohan ₹1,500 · Concert tickets");
    expect(describeEntry(E({ action: "set_paid", rows: [77], changes: [[77, "F", 500, 0]] }), byRow).title).toBe("Payment from Ananya Iyer reduced by ₹500");
  });
  it("a failed change says it wasn't saved and why", () => {
    const got = describeEntry(E({ action: "set_paid", ok: false, rows: [77], changes: [], error: "stale" }), byRow);
    expect(got.title).toMatch(/^Not saved: /);
    expect(got.lines[0]).toMatch(/sheet had changed/);
  });
  it("new split, changed shares, removed person, names, write-off", () => {
    expect(describeEntry(E({ action: "add_split", summary: 'Added split "Photo booth" (2 people)', added: [["Asha", "Photo booth", 100], ["Ben", "Photo booth", 200]] }), byRow)).toMatchObject({ title: "New split · Photo booth", lines: ["With Asha ₹100, Ben ₹200"] });
    expect(describeEntry(E({ action: "edit_split", rows: [77], changes: [[77, "E", 4616, 2308]] }), byRow)).toMatchObject({ title: "Changed shares · Domino's Pizza", lines: ["Ananya Iyer: share ₹4,616 → ₹2,308"] });
    expect(describeEntry(E({ action: "remove_from_split", rows: [9] }), byRow).title).toBe("Took Rohan off · Concert tickets");
    expect(describeEntry(E({ action: "set_name", rows: [12], changes: [[12, "B", "", "Kabir"]], summary: 'Named 1 row "Kabir"' }), byRow).title).toBe("Named Kabir · Goa villa");
    expect(describeEntry(E({ action: "write_off", rows: [77], summary: "Wrote off 1 share (app only; sheet unchanged)" }), byRow).title).toBe("Wrote off for Ananya Iyer (₹4,616) · Domino's Pizza");
  });
  it("non-splits entries are kept but marked, so they can be hidden", () => {
    expect(describeEntry(E({ action: "unlock", summary: "Unlocked changes on this device (90 days)" }), byRow).splits).toBe(false);
    expect(describeEntry(E({ action: "set_paid", rows: [77], changes: [[77, "F", 0, 1]] }), byRow).splits).toBe(true);
  });
  it("day labels", () => {
    const now = new Date("2026-11-19T12:00:00Z");
    expect(dayLabel("2026-11-19T01:00:00Z", now)).toBe("Today");
    expect(dayLabel("2026-11-18T05:00:00Z", now)).toBe("Yesterday");
    expect(dayLabel("2026-11-16T05:00:00Z", now)).toMatch(/16 Nov/);
  });
});
