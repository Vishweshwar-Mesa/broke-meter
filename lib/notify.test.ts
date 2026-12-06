import { describe, expect, it } from "vitest";
import { FIXTURE_NOW, FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet } from "./model";
import { BRAND } from "./brand";
import { DEFAULT_PREFS, composeMessage, computeEvents, evaluate, isQuiet, type NotifyInput } from "./notify";

const model = (mut?: (raw: typeof FIXTURE_SHEET) => void) => {
  const raw = structuredClone(FIXTURE_SHEET);
  mut?.(raw);
  return parseSheet(raw, { userName: "Vishu" });
};
const input = (over: Partial<NotifyInput> = {}): NotifyInput => ({
  model: model(),
  now: FIXTURE_NOW, // Sat 14 Nov 2026, 15:50 IST
  prefs: structuredClone(DEFAULT_PREFS),
  sentKeys: new Set(),
  envWritesEnabled: false,
  graceMinutes: 45,
  ...over,
});
const keys = (i: NotifyInput) => computeEvents(i).map((e) => e.key);

describe("notification events", () => {
  it("fixture: unnamed splits, i-owe digest, iCloud renewal, yearly Prime a week ahead, new unknown-source transaction", () => {
    expect(keys(input()).sort()).toEqual(
      ["t1:12:2026-11-09:300", "t1:5:2026-10-29:600", "t3:2026-11-09", "t4:due:icloud:2026-11-16", "t4:due:prime:2026-11-20", "t5:37:2026-11-14:250000", 't6:drift:29:unknown_category:Unknown category "misc stuff" (still cou', 't6:drift:31:bad_date:Unparseable date "not a date"'].sort(),
    );
  });
  it("type 2: owed-to-me balances over 30 days (weekly key)", () => {
    const k = keys(input({ now: new Date("2026-11-20T06:00:00Z") }));
    expect(k).toContain("t2:2026-11-16");
  });
  it("type 6: writes paused, and out of sync past the grace window", () => {
    expect(keys(input({ envWritesEnabled: true }))).toContain("t6:paused:2026-11-14");
    const later = new Date(FIXTURE_NOW.getTime() + 40 * 60000);
    expect(keys(input({ now: later }))).toContain("t6:sync:32:86667");
    expect(keys(input()).some((k) => k.startsWith("t6:sync"))).toBe(false); // still syncing
  });
  it("type 7: Sunday from 9:00 IST only", () => {
    expect(keys(input({ now: new Date("2026-11-15T03:40:00Z") }))).toContain("t7:2026-11-15"); // 09:10 IST
    expect(keys(input({ now: new Date("2026-11-15T03:20:00Z") })).some((k) => k.startsWith("t7"))).toBe(false); // 08:50
  });
});

describe("evaluate", () => {
  it("each event fires once per key", () => {
    const first = evaluate(input());
    expect(first.messages).toHaveLength(5); // types 1, 3, 4, 5, 6 (sheet-format drift in the fixture) (7 off by default)
    const again = evaluate(input({ sentKeys: new Set(first.markSent) }));
    expect(again.events).toEqual([]);
    expect(again.messages).toEqual([]);
  });
  it("titles start with the app name; deep links per type", () => {
    const r = evaluate(input());
    for (const m of r.messages) expect(m.title.startsWith(`${BRAND.name}: `)).toBe(true);
    expect(r.messages.find((m) => m.type === 1)).toMatchObject({ title: `${BRAND.name}: 2 splits need a name`, url: "/?tab=splits&view=events&filter=unnamed" });
  });
  it("hide amounts and names (default ON): counts only", () => {
    const r = evaluate(input({ envWritesEnabled: true }));
    const text = r.messages.map((m) => `${m.title} ${m.body}`).join(" | ");
    expect(text).not.toMatch(/₹|\d+\.\d\d/);
    for (const name of ["Team lunch", "Movie night", "iCloud", "Decathlon", "Kabir", "Rohan"]) expect(text).not.toContain(name);
  });
  it("with hiding off, details are included", () => {
    const prefs = { ...structuredClone(DEFAULT_PREFS), hideDetails: false };
    const r = evaluate(input({ prefs }));
    expect(r.messages.find((m) => m.type === 1)!.body).toContain("Team lunch at Social");
    expect(r.messages.find((m) => m.type === 4)!.body).toContain("₹75");
  });
  it("quiet hours hold messages, then send them in the morning", () => {
    const night = evaluate(input({ now: new Date("2026-11-14T17:00:00Z") })); // 22:30 IST
    expect(night.held).toBe(true);
    expect(night.messages).toEqual([]);
    expect(night.markSent).toEqual([]);
    const morning = evaluate(input({ now: new Date("2026-11-15T02:40:00Z") })); // 08:10 IST
    expect(morning.held).toBe(false);
    expect(morning.markSent).toEqual(expect.arrayContaining(night.events.map((e) => e.key)));
  });
  it("quiet window maths (wraps midnight)", () => {
    const at = (h: number, m: number) => new Date(Date.UTC(2026, 10, 14, h, m) - 330 * 60000);
    expect(isQuiet(at(22, 0), "22:00", "08:00")).toBe(true);
    expect(isQuiet(at(7, 59), "22:00", "08:00")).toBe(true);
    expect(isQuiet(at(8, 0), "22:00", "08:00")).toBe(false);
    expect(isQuiet(at(13, 0), "12:00", "14:00")).toBe(true);
    expect(isQuiet(at(13, 0), "bad", "08:00")).toBe(false);
  });
  it("disabled types never fire", () => {
    const prefs = structuredClone(DEFAULT_PREFS);
    prefs.enabled[1] = false;
    expect(evaluate(input({ prefs })).events.some((e) => e.type === 1)).toBe(false);
  });
  it("never notifies about my own edits", () => {
    const before = evaluate(input());
    // I mark Kabir's "i owe" row partly paid and name the unnamed row 5 in the app.
    const after = model((raw) => {
      raw.splits[8].v[5] = 2000;
      raw.splits[8].v[6] = 2000;
      raw.splits[3].v[1] = "Neha";
    });
    const r = evaluate(input({ model: after, sentKeys: new Set(before.markSent) }));
    expect(r.events).toEqual([]);
    // A recent app write on an unnamed row (ownEditRows) suppresses its "needs a name" event.
    expect(keys(input({ ownEditRows: new Set([5]) })).some((k) => k.startsWith("t1:5:"))).toBe(false);
  });
  it("the evaluator only reads: the model is unchanged after evaluation", () => {
    const i = input({ envWritesEnabled: true });
    const snapshot = JSON.stringify(i.model);
    evaluate(i);
    expect(JSON.stringify(i.model)).toBe(snapshot);
  });
  it("weekly summary body (when enabled and not hidden)", () => {
    const prefs = { ...structuredClone(DEFAULT_PREFS), hideDetails: false };
    prefs.enabled[7] = true;
    const r = evaluate(input({ prefs, now: new Date("2026-11-15T03:40:00Z") }));
    expect(r.messages.find((m) => m.type === 7)!.body).toMatch(/^Spent ₹.* · owed to you ₹5,255 · you owe ₹4,300$/);
  });
});

describe("sheet format drift (owner alert)", () => {
  it("one alert per row and problem, with a readable message", () => {
    const r = evaluate(input());
    const m = r.messages.find((x) => x.type === 6)!;
    expect(m.title).toContain("Sheet format: 2 rows the app can't read as intended");
    expect(m.url).toBe("/?sheet=flags");
  });
});

describe("budget reminders (type 8)", () => {
  it("80% / over once per month and line; a new-month recap on the 1st", async () => {
    const { EMPTY_PLAN } = await import("./budget");
    const plan = { ...EMPTY_PLAN, categories: { travel: 250000, shopping: 1000000 } };
    const ev = computeEvents({ ...input(), budget: plan });
    const t8 = ev.filter((e) => e.type === 8);
    expect(t8.some((e) => e.label === "Travel" && e.detail?.startsWith("over:"))).toBe(true);
    expect(t8.every((e) => e.key.startsWith("t8:budget:2026-11:"))).toBe(true);
    const m = composeMessage(8, t8, false);
    expect(m.title).toContain("Over budget: Travel");
    expect(m.url).toBe("/?tab=budget");
    const first = computeEvents({ ...input(), now: new Date("2026-12-01T04:00:00Z"), budget: plan });
    expect(first.some((e) => e.key === "t8:month:2026-12")).toBe(true);
    expect(computeEvents({ ...input(), budget: { ...plan, reminders: { near: false, over: false, monthStart: false } } }).filter((e) => e.type === 8)).toEqual([]);
  });
});
