import { describe, expect, it } from "vitest";
import { FIXTURE_NOW, FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet, parseTxn, parseSplit, statusMismatches, type DataIssue } from "./model";
import {
  brothersP,
  consumptionP,
  iOweSharesNotIncludedP,
  isNamePrefix,
  outstanding,
  personBalances,
  possibleSamePeople,
  pairKey,
  recoveryCheck,
} from "./rules";
import type { RawSheet } from "./schema";

const model = () => parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" });
const NOV = { start: "2026-11-01", end: "2026-11-30" };
const OCT = { start: "2026-10-01", end: "2026-10-31" };

const tx = (v: unknown[], issues: DataIssue[] = []) => parseTxn({ row: 2, v }, issues);
//              A             B      C     D           E       F   G   H   I   J   K   L   M   N   O
const T = (o: Partial<Record<"date" | "amt" | "cat" | "pay" | "split" | "his" | "attr", unknown>>) =>
  [o.date ?? "2026-11-01", o.amt ?? 100, "M", o.cat ?? "groceries", o.pay ?? "HSBC credit card xx1111", "", "", o.split ?? "", "", o.his ?? "", "", "", "", "", o.attr ?? ""];

describe("rules 1–3, 6, 7: per-transaction", () => {
  it("transfers are not spending (rule 1)", () => {
    const t = tx(T({ cat: "Transfers ", amt: 5000 }));
    expect(t.excluded).toBe("transfer");
    expect(t.mineP).toBe(0);
  });
  it("brother's orders excluded by category or attribution (rule 2)", () => {
    expect(tx(T({ cat: "excluded (brother's)" })).mineP).toBe(0);
    const byO = tx(T({ cat: "shopping", attr: "brother's (Hyd) - excluded" }));
    expect(byO.excluded).toBe("brother");
    expect(byO.mineP).toBe(0);
  });
  it("mine = J on split rows, falls back to B with a data-quality issue (rule 3)", () => {
    expect(tx(T({ split: "Y", amt: 1800, his: 600 })).mineP).toBe(60000);
    expect(tx(T({ split: "y", amt: "1,800", his: "₹600" })).mineP).toBe(60000);
    const issues: DataIssue[] = [];
    const blank = tx(T({ split: "Y", amt: 1200, his: "" }), issues);
    expect(blank.mineP).toBe(120000);
    expect(blank.flags).toContain("missing_share");
    expect(issues.map((i) => i.kind)).toContain("split_missing_share");
    expect(tx(T({ split: "Y", amt: 1200, his: 0 })).flags).toContain("missing_share");
    // Paid entirely for someone else: J = 0 and K (recoverable) = the full amount → none of it is mine.
    const forThem = tx(["2026-11-17", 4616, "Swiggy - Domino's Pizza", "food & delivery", "HSBC credit card xx4417", "", "", "Y", "Ananya Iyer", 0, 4616, 0, "pending", "", ""]);
    expect(forThem.amountP).toBe(461600);
    expect(forThem.mineP).toBe(0);
    expect(forThem.flags).not.toContain("missing_share");
    expect(tx(T({ split: "N", amt: 300, his: 100 })).mineP).toBe(30000);
  });
  it("attribution and payment flags (rules 6, 7), still counted", () => {
    const p = tx(T({ attr: "attribution pending - Hyderabad", amt: 260 }));
    expect(p.flags).toContain("attribution_pending");
    expect(p.mineP).toBe(26000);
    expect(tx(T({ attr: "no order email - unverified" })).flags).toContain("unverified_order");
    expect(tx(T({ pay: "unknown (no bank alert email)" })).flags).toContain("unknown_payment");
    expect(tx(T({ attr: "his - Bengaluru" })).flags).toEqual([]);
  });
  it("malformed rows never crash and are collected", () => {
    const issues: DataIssue[] = [];
    const t = tx(["garbage", "12abc", null, undefined], issues);
    expect(t.mineP).toBe(0);
    expect(issues.map((i) => i.kind).sort()).toEqual(["bad_date", "malformed_row"]);
    expect(() => parseTxn({ row: 3, v: [] }, [])).not.toThrow();
  });
  it("unknown categories are flagged but counted", () => {
    const t = tx(T({ cat: "misc stuff", amt: 150 }));
    expect(t.flags).toContain("unknown_category");
    expect(t.mineP).toBe(15000);
  });
  it("Date-object dates are read as IST calendar dates", () => {
    expect(tx(T({ date: new Date("2026-10-31T19:00:00Z") })).date).toBe("2026-11-01");
  });
});

describe("rule 4: consumption on the fixture (hand-computed)", () => {
  it("Nov ₹13,461.17, Oct ₹15,004; brother's rows (₹2,298 in Oct) never enter the app", () => {
    const m = model();
    expect(consumptionP(m.txns, NOV)).toBe(1346117);
    expect(consumptionP(m.txns, OCT)).toBe(1500400);
    expect(brothersP(m.txns, OCT)).toBe(0); // owner: "anything that's not mine should not be seen"
    expect(m.txns.some((t) => t.excluded === "brother")).toBe(false);
  });
  it("a payback leaves consumption unchanged (rule 11)", () => {
    const raw = structuredClone(FIXTURE_SHEET);
    const before = consumptionP(parseSheet(raw).txns);
    raw.splits[1].v[5] = 600; // Priya pays back
    raw.splits[1].v[6] = 0;
    raw.income.rows.push({ row: 6, v: ["2026-11-14", 600, "payback (split recovery)", "Priya", "Zomato"] });
    expect(consumptionP(parseSheet(raw).txns)).toBe(before);
  });
  it("Income is never part of spend and paybacks are listed newest first (rule 12)", () => {
    const m = model();
    expect(m.paybacks.map((p) => p.amountP)).toEqual([86667, 100000, 60000]);
    expect(m.paybacks.every((p) => p.date)).toBe(true);
    expect(m.incomeLayout).toEqual({ date: 0, amount: 1, type: 2, note: 4, from: 3, txnRow: null, account: null });
  });
});

describe("Splits reading", () => {
  const S = (d: unknown, over: Partial<Record<number, unknown>> = {}) => {
    const v: unknown[] = ["2026-11-01", "Test", "Event", d, 600, 0, 600, "", 1200, "Vishu", "pending"];
    for (const [k, x] of Object.entries(over)) v[Number(k)] = x;
    return v;
  };
  it("direction by D: 'i owe', 'I Owe ', other, blank", () => {
    const dir = (d: unknown) => parseSplit({ row: 2, v: S(d, { 9: "Someone" }) }, "vishu", []).direction;
    expect(dir("i owe")).toBe("i_owe");
    expect(dir("I Owe ")).toBe("i_owe");
    expect(dir("owed to me")).toBe("owed_to_me");
    expect(dir("")).toBe("owed_to_me");
  });
  it("direction mismatches are data-quality issues, direction stays as D says", () => {
    const issues: DataIssue[] = [];
    const a = parseSplit({ row: 2, v: S("i owe", { 9: "vishu" }) }, "vishu", issues);
    const b = parseSplit({ row: 3, v: S("i owe", { 9: "" }) }, "vishu", issues);
    const c = parseSplit({ row: 4, v: S("", { 9: "Dev" }) }, "vishu", issues);
    expect([a.direction, b.direction, c.direction]).toEqual(["i_owe", "i_owe", "owed_to_me"]);
    expect(issues.filter((i) => i.kind === "direction_mismatch").map((i) => i.row)).toEqual([2, 3, 4]);
  });
  it("status/balance cross-checks, including G = E − F", () => {
    const chk = (e: number, f: number, g: number, k: string) =>
      statusMismatches({ shareP: e, settledP: f, balanceP: g, statusKey: (["pending", "partially paid", "paid"].includes(k) ? k : null) as never, statusLabel: k }).map((x) => x.kind);
    expect(chk(600, 0, 600, "pending")).toEqual([]);
    expect(chk(600, 200, 400, "partially paid")).toEqual([]);
    expect(chk(600, 600, 0, "paid")).toEqual([]);
    expect(chk(600, 200, 400, "paid")).toEqual(["status_mismatch"]);
    expect(chk(600, 100, 600, "pending")).toEqual(["balance_mismatch", "status_mismatch"]);
    expect(chk(600, 0, 600, "partially paid")).toEqual(["status_mismatch"]);
    expect(chk(60000, 0, 59999, "pending")).toEqual([]); // ±1 paisa tolerance
    expect(chk(60000, 0, 59998, "pending")).toEqual(["balance_mismatch"]);
    expect(chk(600, 0, 600, "settled")).toEqual(["status_mismatch"]);
  });
  it("stored status label is kept as written", () => {
    const m = model();
    const r13 = m.splits.find((s) => s.row === 13)!;
    expect(r13.statusLabel).toBe("Paid");
    expect(m.issues.some((i) => i.row === 13 && i.kind === "status_mismatch")).toBe(true);
  });
  it("balance floored at 0; unnamed rows counted and flagged (rules 5, 14)", () => {
    const issues: DataIssue[] = [];
    const neg = parseSplit({ row: 2, v: S("", { 6: -50 }) }, "vishu", issues);
    expect(neg.outstandingP).toBe(0);
    const m = model();
    const unnamed = m.splits.filter((s) => s.unnamed).map((s) => s.row);
    expect(unnamed).toEqual([5, 12]);
    expect(m.issues.filter((i) => i.kind === "unnamed").map((i) => i.row)).toEqual([5, 12]);
  });
  it("headline totals stay separate: owed to me ₹5,255, I owe ₹4,300 (never netted)", () => {
    const o = outstanding(model().splits);
    expect(o.owedToMeP).toBe(525500);
    expect(o.iOweP).toBe(430000);
    expect(o.unnamedCount).toBe(2);
    expect(Object.keys(o)).not.toContain("netP");
  });
  it("'i owe' shares are reported, not added to consumption (rule 11)", () => {
    const m = model();
    expect(iOweSharesNotIncludedP(m.splits, NOV)).toBe(400000 + 35000 + 20000 + 10000);
    expect(iOweSharesNotIncludedP(m.splits, OCT)).toBe(150000);
  });
});

describe("rule 13: recovery cross-check with sync grace", () => {
  it("F vs L mismatch is Syncing inside the grace window (pendingMirror fresh)", () => {
    const c = recoveryCheck(model(), FIXTURE_NOW, 45);
    expect(c.rowState.get(7)).toBe("syncing");
    expect(c.rowState.get(8)).toBe("syncing");
    expect(c.rowState.get(2)).toBe("ok");
    expect(c.issues.some((i) => i.kind === "out_of_sync")).toBe(false);
  });
  it("…and out of sync after the window", () => {
    const later = new Date(FIXTURE_NOW.getTime() + 40 * 60000); // mirror entry now 60 min old
    const c = recoveryCheck(model(), later, 45);
    expect(c.rowState.get(8)).toBe("out_of_sync");
    const oos = c.issues.find((i) => i.kind === "out_of_sync")!;
    expect(oos.row).toBe(32);
    expect(oos.amountP).toBe(86666);
  });
  it("…and out of sync without any pendingMirror entry", () => {
    const raw = structuredClone(FIXTURE_SHEET);
    raw.pendingMirror = [];
    expect(recoveryCheck(parseSheet(raw), FIXTURE_NOW, 45).rowState.get(8)).toBe("out_of_sync");
  });
  it("'i owe' rows are exempt; unlinked owed-to-me rows and split txns without rows are flagged", () => {
    const c = recoveryCheck(model(), FIXTURE_NOW, 45);
    for (const r of [9, 10, 11, 14, 15]) expect(c.rowState.has(r)).toBe(false);
    expect(c.issues.filter((i) => i.kind === "unlinked_split").map((i) => i.row)).toEqual([12, 13, 16, 17]);
    expect(c.issues.filter((i) => i.kind === "split_without_rows").map((i) => i.row)).toEqual([36]);
  });
  it("links by date + merchant when H has no row number", () => {
    const raw = structuredClone(FIXTURE_SHEET);
    raw.splits[2].v[7] = ""; // Rohan / Toit, H blank
    raw.splits[2].v[2] = "Toit dinner";
    const c = recoveryCheck(parseSheet(raw), FIXTURE_NOW, 45);
    expect(c.rowState.get(4)).toBe("ok");
  });
});

describe("rule 15: per-person net", () => {
  const net = (rows: Array<[string, string, number, string?]>) => {
    // [name, D, G, J]
    const raw: RawSheet = {
      fetchedAt: "", writesEnabled: false, transactions: [], income: { header: [], rows: [] }, pendingMirror: [],
      splits: rows.map(([b, d, g, j], i) => ({ row: i + 2, v: ["2026-11-01", b, "E", d, g, 0, g, "", "", j ?? (d === "i owe" ? b : "Vishu"), "pending"] })),
    };
    return personBalances(parseSheet(raw).splits);
  };
  it("owes me only / I owe only / both / square", () => {
    const { people } = net([
      ["A", "", 100], // owes me only
      ["B", "i owe", 50], // I owe only
      ["C", "", 300], ["C", "i owe", 100], // both, positive net
      ["D", "", 100], ["D", "i owe", 400], // both, negative net
      ["E", "", 200], ["E", "i owe", 200], // exactly square
    ]);
    const by = Object.fromEntries(people.map((p) => [p.name, [p.theyOweMeP, p.iOweThemP, p.netP]]));
    expect(by).toEqual({ A: [10000, 0, 10000], B: [0, 5000, -5000], C: [30000, 10000, 20000], D: [10000, 40000, -30000], E: [20000, 20000, 0] });
    expect(people.map((p) => p.name)).toEqual(["D", "C", "A", "B", "E"]); // |net| desc
  });
  it("case / whitespace / diacritics merge automatically", () => {
    const { people } = net([["Ánanya", "", 300], ["ananya ", "i owe", 100, "  ANANYA"], ["Ananya", "", 50]]);
    expect(people).toHaveLength(1);
    expect(people[0].netP).toBe(25000);
  });
  it("fixture people: Kabir −2,500, Arjun Kumar 2,000, Priya 600, Rohan −275; unnamed grouped", () => {
    const { people, unnamed } = personBalances(model().splits);
    const by = Object.fromEntries(people.map((p) => [p.name, p.netP]));
    expect(by).toMatchObject({ Kabir: -250000, "Arjun Kumar": 200000, Priya: 60000, Rohan: -27500, Dev: 15000, Ananya: 10000, Sam: -10000, Arjun: 8000, Meera: 0 });
    expect(people[0].name).toBe("Kabir");
    expect(unnamed).toEqual({ theyOweMeP: 90000, iOweThemP: 0, rows: [5, 12] });
  });
  it("'arjun' / 'Arjun Kumar' are a possible same person, never auto-merged", () => {
    const { people } = personBalances(model().splits);
    expect(people.find((p) => p.key === "arjun")).toBeTruthy();
    expect(people.find((p) => p.key === "arjun kumar")).toBeTruthy();
    const same = possibleSamePeople(people);
    expect(same).toHaveLength(1);
    expect(same[0].canonical).toBe("Arjun Kumar");
    expect(same[0].mergedNetP).toBe(208000);
    expect(possibleSamePeople(people, new Set([pairKey("arjun kumar", "arjun")]))).toHaveLength(0);
  });
  it("prefix match is word-based", () => {
    expect(isNamePrefix("arjun", "arjun kumar")).toBe(true);
    expect(isNamePrefix("arj", "arjun kumar")).toBe(false);
    expect(isNamePrefix("arjun", "arjun")).toBe(false);
  });
});

describe("missing tabs", () => {
  it("missing Splits / Income tabs give empty data and an issue, never a crash", () => {
    const raw: RawSheet = { ...structuredClone(FIXTURE_SHEET), splits: [], splitsMissing: true, income: { header: [], rows: [] }, incomeMissing: true };
    const m = parseSheet(raw);
    expect(m.splits).toEqual([]);
    expect(m.paybacks).toEqual([]);
    expect(m.missing).toEqual({ transactions: false, income: true, splits: true });
    expect(m.issues.filter((i) => i.kind === "tab_missing")).toHaveLength(2);
    expect(outstanding(m.splits)).toMatchObject({ owedToMeP: 0, iOweP: 0 });
  });
  it("unrecognisable Income header hides paybacks with an issue (never guesses)", () => {
    const raw = structuredClone(FIXTURE_SHEET);
    raw.income.header = ["When", "How much", "What"];
    const m = parseSheet(raw);
    expect(m.paybacks).toEqual([]);
    expect(m.issues.some((i) => i.kind === "income_layout_unknown")).toBe(true);
  });
});

describe("owner decisions: refunds, category alias, write-offs", () => {
  it("refunds reduce consumption, except refunds of excluded (brother's/transfer) transactions", async () => {
    const { refundsP, netConsumptionP } = await import("./rules");
    const m = model();
    expect(m.refunds).toEqual([{ row: 6, date: "2026-11-05", amountP: 9900, note: "Refund for a returned item", txnRow: null }]);
    expect(refundsP(m, NOV)).toBe(9900);
    expect(netConsumptionP(m, NOV)).toBe(1346117 - 9900);
    expect(netConsumptionP(m, OCT)).toBe(1500400);
    const linked = { ...m, refunds: [{ ...m.refunds[0], txnRow: 10 }] }; // a refund linked to a transfer or hidden row
    expect(refundsP({ ...linked, txns: [...linked.txns, { ...linked.txns[0]!, row: 10, excluded: "transfer" as const }] }, NOV)).toBe(0);
    // A refund of someone else's order is dropped with the order itself.
    const raw = structuredClone(FIXTURE_SHEET);
    raw.income!.header = [...raw.income!.header, "matched recovery (Transactions row)"];
    const refundRow = raw.income!.rows.find((r) => r.row === 6)!;
    refundRow.v[5] = 10; // row 10 = brother's order
    expect(parseSheet(raw, { userName: "Vishu" }).refunds).toEqual([]);
  });
  it("categories: transport → local travel with subcategory; 'local travel - cabs' accepted", async () => {
    const { parseCategory } = await import("./model");
    expect(parseCategory("Transport")).toEqual({ category: "local travel", sub: null });
    expect(parseCategory("local travel - cabs")).toEqual({ category: "local travel", sub: "cabs" });
    expect(parseCategory("Local Travel > Cabs")).toEqual({ category: "local travel", sub: "cabs" });
    expect(parseCategory("food (dining out)")).toEqual({ category: "food (dining out)", sub: null });
    const issues: DataIssue[] = [];
    const uber = parseTxn({ row: 2, v: ["2026-11-01", 300, "Uber", "transport", "", "", "", "", "", "", "", "", "", "UBER", ""] }, issues);
    expect([uber.category, uber.subcategory, uber.flags]).toEqual(["local travel", "cabs", []]);
    const ev = parseTxn({ row: 3, v: ["2026-11-01", 300, "Tata Power (EV charging wallet)", "transport", "", "", "", "", "", "", "", "", "", "", ""] }, issues);
    expect(ev.subcategory).toBe("EV charging & fuel");
    const uberOne = parseTxn({ row: 4, v: ["2026-11-01", 149, "Uber One (monthly)", "subscriptions", "", "", "", "", "", "", "", "", "", "", ""] }, issues);
    expect([uberOne.category, uberOne.subcategory]).toEqual(["subscriptions", null]);
  });
  it("the sheet's \"food\" category means food & delivery (not flagged)", () => {
    const issues: DataIssue[] = [];
    const t = tx(T({ cat: "Food" }), issues);
    expect(t.category).toBe("food & delivery");
    expect(t.flags).not.toContain("unknown_category");
  });
  it("write-offs zero the outstanding in the app only and leave other rows alone", async () => {
    const { applyWriteOffs, rowIdentity, updateWriteOffs } = await import("./writeoffs");
    const m = model();
    const before = outstanding(m.splits).owedToMeP;
    const r3 = m.splits.find((s) => s.row === 3)!;
    const ids = updateWriteOffs([], [rowIdentity(r3)], false);
    const w = applyWriteOffs(m, new Set(ids));
    expect(w.splits.find((s) => s.row === 3)).toMatchObject({ outstandingP: 0, writtenOff: true, statusLabel: "pending", settledP: 0 });
    expect(outstanding(w.splits).owedToMeP).toBe(before - 60000);
    expect(m.splits.find((s) => s.row === 3)!.outstandingP).toBe(60000); // pure
    // A different row that later reuses row 3 (different share) does not inherit the write-off.
    const moved = { ...r3, v: [...r3.v] };
    moved.v[4] = 999;
    expect(ids).not.toContain(rowIdentity(moved));
    expect(updateWriteOffs(ids, [rowIdentity(r3)], true)).toEqual([]);
  });
});

describe("subcategory written alone", () => {
  it("'ice cream' → food & delivery / ice cream (not an unknown category)", async () => {
    const { parseCategory } = await import("./model");
    expect(parseCategory("ice cream")).toEqual({ category: "food & delivery", sub: "ice cream" });
    expect(parseCategory("Ice Cream")).toEqual({ category: "food & delivery", sub: "ice cream" });
  });
});
