import { describe, expect, it } from "vitest";
import { ME, applyRecurringOp, describeTemplate, directTransfers, dueRecurring, reminderText, searchBills, settlePlan, simplifyDebts, type Recurring } from "./splitwise";
import { applyGroupOp } from "./groups";
import type { SplitEvent } from "./aggregations";

const row = (o: Record<string, unknown>) => ({ row: 1, name: "Riya", shareP: 50000, note: "", ...o }) as never;
const ev = (key: string, title: string, rows: unknown[], outstandingP: number): SplitEvent => ({ key, title, date: "2026-11-01", txnRow: null, direction: "owed_to_me", rows: rows as never, outstandingP, unnamedCount: 0 });

describe("searchBills", () => {
  const events = [ev("a", "Goa villa", [row({ name: "Riya" }), row({ name: "Kabir Shah", shareP: 120000 })], 170000), ev("b", "Dinner at Toit", [row({ name: "Asha", shareP: 45000 })], 0)];
  it("matches title words, people and amounts; empty query returns all", () => {
    expect(searchBills(events, "goa").map((e) => e.key)).toEqual(["a"]);
    expect(searchBills(events, "kabir").map((e) => e.key)).toEqual(["a"]);
    expect(searchBills(events, "dinner toit").map((e) => e.key)).toEqual(["b"]);
    expect(searchBills(events, "450").map((e) => e.key)).toEqual(["b"]);
    expect(searchBills(events, "₹1,200").map((e) => e.key)).toEqual(["a"]);
    expect(searchBills(events, "  ")).toHaveLength(2);
    expect(searchBills(events, "zzz")).toEqual([]);
  });
});

describe("reminderText", () => {
  it("names the amount, oldest bills first (max 3), UPI link, and what I owe them", () => {
    const t = reminderText({
      name: "Riya Sen",
      amountP: 70000,
      offsetP: 10000,
      bills: [
        { title: "Cab", date: "2026-11-10", outstandingP: 20000 },
        { title: "Movie", date: "2026-11-01", outstandingP: 30000 },
        { title: "Paid one", date: "2026-10-01", outstandingP: 0 },
        { title: "Snacks", date: "2026-11-12", outstandingP: 10000 },
        { title: "Chai", date: "2026-11-15", outstandingP: 20000 },
      ],
      me: { name: "Vishu", upi: "v@okaxis" },
      payLink: "upi://pay?pa=v@okaxis",
    });
    expect(t).toMatch(/^Hi Riya, a quick reminder: you owe me ₹700\./);
    expect(t).toContain("after the ₹100 I owe you");
    expect(t.indexOf("Movie")).toBeLessThan(t.indexOf("Cab"));
    expect(t).not.toContain("Paid one");
    expect(t).toContain("and 1 more");
    expect(t).toContain("UPI: v@okaxis");
    expect(t).toContain("upi://pay");
  });
  it("without a UPI ID, no link lines", () => {
    expect(reminderText({ name: "A", amountP: 100, bills: [], me: { name: "V", upi: null }, payLink: null })).not.toMatch(/UPI/);
  });
});

describe("simplifyDebts", () => {
  it("Rahul owes me 300, I owe Asha 300 → Rahul pays Asha directly (1 payment, not 2)", () => {
    const p = [{ key: "rahul", name: "Rahul", netP: 30000 }, { key: "asha", name: "Asha", netP: -30000 }];
    expect(simplifyDebts(p)).toEqual([{ from: "rahul", fromName: "Rahul", to: "asha", toName: "Asha", amountP: 30000 }]);
    expect(directTransfers(p)).toBe(2);
  });
  it("only people owing me → each pays me", () => {
    const t = simplifyDebts([{ key: "a", name: "A", netP: 500 }, { key: "b", name: "B", netP: 200 }]);
    expect(t).toEqual([{ from: "a", fromName: "A", to: ME, toName: "You", amountP: 500 }, { from: "b", fromName: "B", to: ME, toName: "You", amountP: 200 }]);
  });
  it("always balances everyone and never needs more payments than settling through me", () => {
    const people = [{ key: "a", name: "A", netP: 700 }, { key: "b", name: "B", netP: -300 }, { key: "c", name: "C", netP: -100 }, { key: "d", name: "D", netP: 0 }];
    const t = simplifyDebts(people);
    const bal = new Map<string, number>([[ME, 0], ...people.map((p) => [p.key, 0] as [string, number])]);
    for (const x of t) {
      bal.set(x.from, bal.get(x.from)! - x.amountP);
      bal.set(x.to, bal.get(x.to)! + x.amountP);
    }
    // Paying settles each person's net with me: A pays 700 total, B and C receive what I owe them.
    expect(bal.get("a")).toBe(-700);
    expect(bal.get("b")).toBe(300);
    expect(bal.get("c")).toBe(100);
    expect(bal.get(ME)).toBe(300);
    expect(t.length).toBeLessThanOrEqual(directTransfers(people));
    expect(t.every((x) => x.amountP > 0)).toBe(true);
  });
  it("settlePlan: only routes people to each other when it saves a payment", () => {
    const hub = [{ key: "a", name: "A", netP: 700 }, { key: "b", name: "B", netP: -300 }, { key: "c", name: "C", netP: 100 }];
    const h = settlePlan(hub);
    expect(h.saved).toBe(0);
    expect(h.transfers.every((t) => t.from === ME || t.to === ME)).toBe(true);
    const s = settlePlan([{ key: "r", name: "Rahul", netP: 30000 }, { key: "a", name: "Asha", netP: -30000 }, { key: "k", name: "Kabir", netP: 5000 }]);
    expect(s.saved).toBe(1);
    expect(s.transfers).toContainEqual({ from: "r", fromName: "Rahul", to: "a", toName: "Asha", amountP: 30000 });
  });
  it("nobody owes anything → no payments", () => {
    expect(simplifyDebts([{ key: "a", name: "A", netP: 0 }])).toEqual([]);
  });
});

describe("split templates and group default", () => {
  it("describes templates in plain words", () => {
    expect(describeTemplate({ method: "percent", members: [{ name: "You", me: true, value: "60" }, { name: "Riya", value: "40" }] })).toBe("You 60% · Riya 40%");
    expect(describeTemplate({ method: "equal", members: [{ name: "You", me: true, value: "" }, { name: "Riya", value: "" }] })).toBe("Equally: You, Riya");
    expect(describeTemplate({ method: "shares", members: [{ name: "You", me: true, value: "1" }, { name: "Riya", value: "2" }] })).toBe("You 1 share · Riya 2 shares");
  });
  it("group set_default sets and clears", () => {
    const g = [{ id: "g1", name: "Flat", createdAt: "", bills: [] }];
    const split = { method: "percent" as const, members: [{ name: "You", me: true, value: "60" }, { name: "Riya", value: "40" }] };
    const r = applyGroupOp(g, { op: "set_default", id: "g1", split }, "now");
    expect(r.ok && r.groups[0]!.defaultSplit).toEqual(split);
    const c = r.ok ? applyGroupOp(r.groups, { op: "set_default", id: "g1", split: null }, "now") : r;
    expect(c.ok && "defaultSplit" in c.groups[0]!).toBe(false);
    expect(applyGroupOp(g, { op: "set_default", id: "nope", split }, "now").ok).toBe(false);
  });
});

describe("repeating bills", () => {
  const item = { description: "Rent", totalP: 3000000, payer: "me", day: 5, split: { method: "equal" as const, members: [{ name: "You", me: true, value: "" }, { name: "Riya", value: "" }] }, startMonth: "2026-12" };
  const made = applyRecurringOp([], { op: "create", item, id: "r1abc" }, "2026-11-19T00:00:00Z");
  const list = (made.ok ? made.list : []) as Recurring[];
  it("create validates and refuses duplicates", () => {
    expect(list).toHaveLength(1);
    expect(applyRecurringOp(list, { op: "create", item: { ...item, description: " rent " }, id: "r2abc" }, "x").ok).toBe(false);
    expect(applyRecurringOp([], { op: "create", item: { ...item, day: 31 }, id: "r3abc" }, "x").ok).toBe(false);
  });
  it("due from its day in its start month, until added or skipped that month", () => {
    expect(dueRecurring(list, "2026-11-30")).toEqual([]); // starts December
    expect(dueRecurring(list, "2026-12-04")).toEqual([]);
    expect(dueRecurring(list, "2026-12-05").map((r) => r.id)).toEqual(["r1abc"]);
    const done = applyRecurringOp(list, { op: "done", id: "r1abc", month: "2026-12" }, "x");
    const l2 = done.ok ? done.list : [];
    expect(dueRecurring(l2, "2026-12-20")).toEqual([]);
    expect(dueRecurring(l2, "2027-01-05").map((r) => r.id)).toEqual(["r1abc"]);
    // Marking an older month never moves it backwards.
    const back = applyRecurringOp(l2, { op: "done", id: "r1abc", month: "2026-11" }, "x");
    expect(back.ok && back.list[0]!.lastMonth).toBe("2026-12");
  });
  it("delete removes it", () => {
    const d = applyRecurringOp(list, { op: "delete", id: "r1abc" }, "x");
    expect(d.ok && d.list).toEqual([]);
  });
});

describe("/api/splits/recurring", () => {
  const req = (body: unknown) => new Request("https://app.example.test/api/splits/recurring", { method: "POST", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  const env = { sessionSecret: "s", passcode: "1", kvUrl: "", kvToken: "" } as never;
  const item = { description: "Netflix", totalP: 64900, payer: "me", day: 3, split: { method: "equal", members: [{ name: "You", me: true, value: "" }, { name: "Kabir", value: "" }] }, startMonth: "2026-12" };
  it("owner creates; guests and strangers can't", async () => {
    const { handleRecurring } = await import("./server/handlers");
    const { MemoryKV, Store } = await import("./server/store");
    const store = new Store(new MemoryKV());
    const owner = async () => ({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }) as never;
    const r = await handleRecurring(req({ op: "create", item }), { env, store, viewer: owner, backend: {} as never });
    expect(r.status).toBe(200);
    expect((await store.recurring()).map((x) => x.description)).toEqual(["Netflix"]);
    const guest = async () => ({ kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null, shared: { until: 1 } }) as never;
    expect((await handleRecurring(req({ op: "delete", id: "x" }), { env, store, viewer: guest, backend: {} as never })).status).toBe(401);
    expect((await handleRecurring(req({ op: "create", item: { ...item, totalP: -5 } }), { env, store, viewer: owner, backend: {} as never })).status).toBe(400);
  });
});
