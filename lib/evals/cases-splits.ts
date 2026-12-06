/** Eval cases: Splitwise-style splits (search, remind, simplify debts, templates, repeating bills, groups,
 * part payments, activity, split methods, rule 3 "my share", write-offs). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import type { SplitEvent } from "../aggregations";
import { dayLabel, describeEntry, type LogEntry } from "../activity";
import { planPayment } from "../distribute";
import { applyGroupOp, type Group } from "../groups";
import { parseTxn, type DataIssue, type Model, type SplitRow } from "../model";
import { apportion, splitBill } from "../splitMethods";
import { ME, applyRecurringOp, describeTemplate, directTransfers, dueRecurring, reminderText, searchBills, settlePlan, simplifyDebts, type Recurring, type SplitTemplate, type Transfer } from "../splitwise";
import { applyWriteOffs, rowIdentity, updateWriteOffs } from "../writeoffs";

/* ------------------------------------------------------------------ helpers */

type P = { key: string; name: string; netP: number };
/** Every person ends exactly settled: what they pay minus what they receive equals their net with me. */
const balances = (people: P[], t: Transfer[]) => {
  const bal = new Map<string, number>([[ME, 0], ...people.map((p) => [p.key, 0] as [string, number])]);
  for (const x of t) {
    bal.set(x.from, (bal.get(x.from) ?? 0) - x.amountP);
    bal.set(x.to, (bal.get(x.to) ?? 0) + x.amountP);
  }
  const myNet = people.reduce((a, p) => a + p.netP, 0);
  return people.every((p) => bal.get(p.key) === -p.netP) && bal.get(ME) === myNet && t.every((x) => x.amountP > 0 && x.from !== x.to);
};

const srow = (o: Record<string, unknown>) => ({ row: 1, name: "Riya", shareP: 50000, note: "", ...o }) as never;
const ev = (key: string, title: string, rows: unknown[], outstandingP: number): SplitEvent => ({ key, title, date: "2026-11-01", txnRow: null, direction: "owed_to_me", rows: rows as never, outstandingP, unnamedCount: 0 });
const EVENTS = [
  ev("goa", "Goa villa", [srow({ name: "Riya" }), srow({ name: "Kabir Shah", shareP: 120000, note: "paid deposit" })], 170000),
  ev("toit", "Dinner at Toit", [srow({ name: "Asha", shareP: 45000 })], 0),
];
const keys = (q: string) => searchBills(EVENTS, q).map((e) => e.key).join(",");

const REMIND = { name: "Riya Sen", amountP: 70000, bills: [] as Array<{ title: string; date: string | null; outstandingP: number }>, me: { name: "Vishu", upi: "v@okaxis" }, payLink: "upi://pay?pa=v@okaxis" };

const TPL_EQ: SplitTemplate = { method: "equal", members: [{ name: "You", me: true, value: "" }, { name: "Riya", value: "" }] };
const REC_ITEM = { description: "Rent", totalP: 3000000, payer: "me", day: 5, split: TPL_EQ, startMonth: "2026-12" };
const recCreate = (o: Record<string, unknown> = {}, list: Recurring[] = [], id = "r1abc") => applyRecurringOp(list, { op: "create", item: { ...REC_ITEM, ...o } as never, id }, "2026-11-25T00:00:00Z");
const REC_LIST: Recurring[] = (() => { const r = recCreate(); return r.ok ? r.list : []; })();
const recDone = (month: string, list = REC_LIST) => applyRecurringOp(list, { op: "done", id: "r1abc", month }, "x");
const dueIds = (list: Recurring[], today: string) => dueRecurring(list, today).map((r) => r.id).join(",");

const GROUPS: Group[] = [
  { id: "g1", name: "Flat", createdAt: "", bills: ["t12"] },
  { id: "g2", name: "Goa trip", createdAt: "", bills: ["t40"], defaultSplit: TPL_EQ },
];
const TPL_6040: SplitTemplate = { method: "percent", members: [{ name: "You", me: true, value: "60" }, { name: "Riya", value: "40" }] };

const R = (row: number, date: string | null, shareP: number, settledP = 0, writtenOff = false) => ({ row, date, shareP, settledP, writtenOff }) as never;
const PAY_ROWS = [R(5, "2026-11-02", 30000), R(3, "2026-10-17", 60000, 10000), R(9, "2026-10-17", 20000), R(7, "2026-10-01", 50000, 0, true)];

const sr = (row: number, name: string, description: string, direction: SplitRow["direction"], outstandingP = 0) => ({ row, name, description, direction, outstandingP, unnamed: !name }) as SplitRow;
const BY_ROW = new Map([
  [77, sr(77, "Ananya Iyer", "Domino's Pizza", "owed_to_me", 461600)],
  [9, sr(9, "Rohan", "Concert tickets", "i_owe", 150000)],
  [12, sr(12, "", "Goa villa", "owed_to_me")],
]);
const E = (o: Partial<LogEntry>): LogEntry => ({ at: "2026-11-19T10:00:00Z", action: "x", ok: true, summary: "", ...o });
const desc = (o: Partial<LogEntry>) => describeEntry(E(o), BY_ROW);
const NOW = new Date("2026-11-19T12:00:00Z"); // 17:30 IST, 19 Nov

const split = (...a: Parameters<typeof splitBill>) => { const r = splitBill(...a); return r.ok ? r.amountsP : null; };
const sum = (xs: number[] | null) => (xs ?? []).reduce((a, x) => a + x, 0);

//              A             B      C     D           E   F   G   H      I       J      K    L   M   N   O
const T = (amt: unknown, split: unknown, his: unknown, rec: unknown = "", cat = "food & delivery") => ["2026-11-17", amt, "Swiggy", cat, "HSBC credit card xx4417", "", "", split, "Ananya", his, rec, "", "", "", ""];
const tx = (v: unknown[]) => { const issues: DataIssue[] = []; const t = parseTxn({ row: 2, v }, issues); return { ...t, issues: issues.map((i) => i.kind) }; };

const SPLIT_V = ["2026-11-01", "Riya", "Goa villa", "", 60000 / 100, 0, 600, 12, "", "Vishu", "pending"];
const MROW = { row: 3, v: SPLIT_V, outstandingP: 60000, settledP: 0, statusLabel: "pending" } as unknown as SplitRow;
const MODEL = { splits: [MROW, { ...MROW, row: 4, v: ["2026-11-01", "Asha", "Goa villa", "", 400, 0, 400, 12, "", "Vishu", "pending"], outstandingP: 40000 }] } as unknown as Model;

export const SPLITS_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Rule 3: my share on split rows (critical: my spending) */
  { point: "My share (rule 3)", kind: "deep valid", input: "Split Y, ₹1,800 bill, J = 600", expected: "Mine = ₹600, not flagged", assertion: "J is my share on a split row", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1800, "Y", 600)); return t.mineP === 60000 && !t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "deep valid", input: "Split Y, ₹4,616 Domino's, J = 0, K = 4616", expected: "Mine = ₹0, not flagged", assertion: "A 0 share counts only when everything is recoverable", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(4616, "Y", 0, 4616)); return t.mineP === 0 && !t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "deep invalid", input: "Split Y, ₹1,200, J = 0, K blank", expected: "Counted in full (₹1,200), flagged missing_share", assertion: "A bare 0 is not proof the bill was all someone else's", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 0)); return t.mineP === 120000 && t.flags.includes("missing_share") && t.issues.includes("split_missing_share"); } },
  { point: "My share (rule 3)", kind: "deep invalid", input: "Split Y, ₹1,200, J = 0, K = 600 (half)", expected: "Counted in full, flagged", assertion: "K must equal the FULL amount for a 0 share", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 0, 600)); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "boundary low", input: "Split Y, ₹1,200, J blank", expected: "Counted in full, flagged", assertion: "Blank share = missing, never guessed", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", "")); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "boundary low", input: "Split Y, ₹1,200, J = 0, K = 1199.99", expected: "Counted in full, flagged", assertion: "One paisa short of the full amount is not 'all recoverable'", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 0, "1199.99")); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "boundary low", input: "Split Y, ₹1,200, J = 0.01", expected: "Mine = 1 paisa", assertion: "Any positive share is taken as typed", severity: "critical", assert: "hard",
    run: () => tx(T(1200, "Y", "0.01")).mineP === 1 },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: J larger than the bill is taken as my share, so my spending exceeds what was paid.
  { point: "My share (rule 3)", kind: "boundary high", input: "Split Y, ₹1,200 bill, J = 5,000", expected: "Counted in full (₹1,200) and flagged missing_share", assertion: "My share of a bill cannot exceed the bill; a typo is flagged, never silently zero", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 5000)); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "boundary high", input: "Split Y, ₹1,200 bill, J = 1,200", expected: "Mine = ₹1,200", assertion: "Share equal to the bill is valid", severity: "critical", assert: "hard",
    run: () => tx(T(1200, "Y", 1200)).mineP === 120000 },
  { point: "My share (rule 3)", kind: "deep valid", input: "Split N, ₹300, J = 100", expected: "Mine = ₹300", assertion: "J is ignored when the row is not a split", severity: "critical", assert: "hard",
    run: () => tx(T(300, "N", 100)).mineP === 30000 },
  { point: "My share (rule 3)", kind: "garbage", input: "Amount 'USD 23.60', split Y, J = 10", expected: "Mine = ₹0, bad_amount flagged", assertion: "Foreign money never becomes rupees, even with a typed share", severity: "critical", assert: "hard",
    run: () => { const t = tx(T("USD 23.60", "Y", 10)); return t.mineP === 0 && t.flags.includes("bad_amount") && t.amountRaw === "USD 23.60"; } },
  { point: "My share (rule 3)", kind: "garbage", input: "Split Y, ₹1,200, J = -100", expected: "Counted in full, flagged", assertion: "A negative share is not a share", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", -100)); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: an unreadable J ("abc") is treated as a typed 0, so with K = full amount the bill counts as ₹0.
  { point: "My share (rule 3)", kind: "garbage", input: "Split Y, ₹1,200, J = 'abc', K = 1200", expected: "Counted in full, flagged", assertion: "Unreadable share text is not a confirmed ₹0", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", "abc", 1200)); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "deep invalid", input: "Transfers category, split Y, J = 600", expected: "Mine = ₹0", assertion: "Exclusions beat the split share", severity: "critical", assert: "hard",
    run: () => tx(T(1800, "Y", 600, "", "transfers")).mineP === 0 },

  /* ---------------------------------------------------------------- Split methods (critical: shares must add up) */
  { point: "Split methods", kind: "deep valid", input: "₹100 equally among 3", expected: "₹33.34, ₹33.33, ₹33.33", assertion: "Leftover paisa goes to the earliest person; sum exact", severity: "critical", assert: "hard",
    run: () => JSON.stringify(split(10000, "equal", ["", "", ""])) === "[3334,3333,3333]" },
  { point: "Split methods", kind: "deep valid", input: "₹1,000 at 60% / 40%", expected: "₹600 / ₹400", assertion: "Percent of the total", severity: "critical", assert: "hard",
    run: () => JSON.stringify(split(100000, "percent", ["60", "40"])) === "[60000,40000]" },
  { point: "Split methods", kind: "deep valid", input: "₹300 shares 2:1", expected: "₹200 / ₹100", assertion: "Weights split proportionally", severity: "critical", assert: "hard",
    run: () => JSON.stringify(split(30000, "shares", [2, 1])) === "[20000,10000]" },
  { point: "Split methods", kind: "deep valid", input: "₹1,000 adjust +100 for A, 0 for B", expected: "₹550 / ₹450", assertion: "Equal split of the rest, then adjustments", severity: "critical", assert: "hard",
    run: () => JSON.stringify(split(100000, "adjust", ["100", ""])) === "[55000,45000]" },
  { point: "Split methods", kind: "deep invalid", input: "₹1,000 exact 600 + 300", expected: "Error: adds up to ₹900", assertion: "Exact amounts must add up to the bill", severity: "critical", assert: "hard",
    run: () => { const r = splitBill(100000, "exact", ["600", "300"]); return !r.ok && /900/.test(r.error); } },
  { point: "Split methods", kind: "deep invalid", input: "Percent 60 + 39.9", expected: "Error", assertion: "Percentages must total 100", severity: "critical", assert: "hard",
    run: () => !splitBill(100000, "percent", ["60", "39.9"]).ok },
  { point: "Split methods", kind: "boundary high", input: "Adjust +700 and +400 on a ₹1,000 bill", expected: "Error", assertion: "Adjustments cannot exceed the bill", severity: "critical", assert: "hard",
    run: () => !splitBill(100000, "adjust", ["700", "400"]).ok },
  { point: "Split methods", kind: "boundary low", input: "1 paisa equally among 3", expected: "[1, 0, 0]", assertion: "Sum stays exact at the smallest amount", severity: "critical", assert: "hard",
    run: () => JSON.stringify(split(1, "equal", ["", "", ""])) === "[1,0,0]" },
  { point: "Split methods", kind: "boundary low", input: "₹0 bill", expected: "Error", assertion: "A bill must be more than ₹0", severity: "high", assert: "hard",
    run: () => !splitBill(0, "equal", [""]).ok },
  { point: "Split methods", kind: "boundary low", input: "Shares 0 and 0", expected: "Error", assertion: "Someone must have a share", severity: "critical", assert: "hard",
    run: () => !splitBill(10000, "shares", [0, 0]).ok },
  { point: "Split methods", kind: "garbage", input: "Exact 'abc' / percent 'x' / adjust 'lots'", expected: "Errors, no amounts", assertion: "Unreadable inputs are refused, never guessed", severity: "critical", assert: "hard",
    run: () => !splitBill(10000, "exact", ["abc", "100"]).ok && !splitBill(10000, "percent", ["x", "100"]).ok && !splitBill(10000, "adjust", ["lots", ""]).ok },
  { point: "Split methods", kind: "boundary high", input: "₹99,999.99 by 7 odd weights", expected: "Parts add up exactly", assertion: "Largest-remainder rounding never loses a paisa", severity: "critical", assert: "hard",
    run: () => sum(apportion(9999999, [3, 1, 4, 1, 5, 9, 2])) === 9999999 },

  /* ---------------------------------------------------------------- Simplify debts (critical: payments must balance) */
  { point: "Simplify debts", kind: "deep valid", input: "Rahul owes me ₹300, I owe Asha ₹300", expected: "Rahul pays Asha ₹300 (1 payment)", assertion: "Matching amounts pair directly", severity: "critical", assert: "hard",
    run: () => { const p = [{ key: "r", name: "Rahul", netP: 30000 }, { key: "a", name: "Asha", netP: -30000 }]; const t = simplifyDebts(p); return t.length === 1 && t[0]!.from === "r" && t[0]!.to === "a" && t[0]!.amountP === 30000; } },
  { point: "Simplify debts", kind: "deep valid", input: "A +700, B −300, C −100, D 0", expected: "Everyone settled exactly; ≤ 3 payments", assertion: "Payments balance every person and me", severity: "critical", assert: "hard",
    run: () => { const p = [{ key: "a", name: "A", netP: 700 }, { key: "b", name: "B", netP: -300 }, { key: "c", name: "C", netP: -100 }, { key: "d", name: "D", netP: 0 }]; const t = simplifyDebts(p); return balances(p, t) && t.length <= directTransfers(p); } },
  { point: "Simplify debts", kind: "boundary high", input: "6 people with mixed odd balances", expected: "Balanced, no zero or self payments", assertion: "Greedy settles every paisa", severity: "critical", assert: "hard",
    run: () => { const p = [{ key: "a", name: "A", netP: 123457 }, { key: "b", name: "B", netP: -98765 }, { key: "c", name: "C", netP: 1 }, { key: "d", name: "D", netP: -1 }, { key: "e", name: "E", netP: 55555 }, { key: "f", name: "F", netP: -200000 }]; return balances(p, simplifyDebts(p)); } },
  { point: "Simplify debts", kind: "boundary low", input: "Everyone at 0", expected: "No payments", assertion: "Nothing to settle", severity: "high", assert: "hard",
    run: () => simplifyDebts([{ key: "a", name: "A", netP: 0 }, { key: "b", name: "B", netP: 0 }]).length === 0 && settlePlan([]).transfers.length === 0 },
  { point: "Simplify debts", kind: "boundary low", input: "Only I owe people (A −500, B −200)", expected: "I pay A ₹5 and B ₹2", assertion: "Direction: I am the payer", severity: "critical", assert: "hard",
    run: () => { const p = [{ key: "a", name: "A", netP: -500 }, { key: "b", name: "B", netP: -200 }]; const t = simplifyDebts(p); return balances(p, t) && t.every((x) => x.from === ME); } },
  { point: "Settle plan", kind: "deep invalid", input: "A +700, B −300, C +100 (no saving)", expected: "Everyone settles with me, saved 0", assertion: "Do not route people to each other unless it saves a payment", severity: "high", assert: "hard",
    run: () => { const p = [{ key: "a", name: "A", netP: 700 }, { key: "b", name: "B", netP: -300 }, { key: "c", name: "C", netP: 100 }]; const s = settlePlan(p); return s.saved === 0 && s.transfers.every((t) => t.from === ME || t.to === ME) && balances(p, s.transfers); } },
  { point: "Settle plan", kind: "deep valid", input: "Rahul +300, Asha −300, Kabir +50", expected: "Saved 1, Rahul→Asha ₹300, balanced", assertion: "Simplified plan only when it is shorter", severity: "critical", assert: "hard",
    run: () => { const p = [{ key: "r", name: "Rahul", netP: 30000 }, { key: "a", name: "Asha", netP: -30000 }, { key: "k", name: "Kabir", netP: 5000 }]; const s = settlePlan(p); return s.saved === 1 && balances(p, s.transfers) && s.transfers.some((t) => t.from === "r" && t.to === "a" && t.amountP === 30000); } },
  { point: "Settle plan", kind: "garbage", input: "Person A at 0 net, person B at −1 paisa", expected: "One payment of 1 paisa from me", assertion: "Zero rows are dropped, tiny debts kept", severity: "high", assert: "hard",
    run: () => { const s = settlePlan([{ key: "a", name: "A", netP: 0 }, { key: "b", name: "B", netP: -1 }]); return s.transfers.length === 1 && s.transfers[0]!.from === ME && s.transfers[0]!.amountP === 1; } },

  /* ---------------------------------------------------------------- Part payments across shares (critical) */
  { point: "Part payment", kind: "deep valid", input: "₹550 across 4 shares (one written off)", expected: "Row 3 → ₹600, row 9 → ₹50; ₹450 left", assertion: "Oldest first, written-off skipped", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "add", amountP: 55000 }); return JSON.stringify(p.changes.map((c) => [c.row, c.toP])) === "[[3,60000],[9,5000]]" && p.owedP === 100000 && p.receivedP === 55000 && p.remainingP === 45000 && p.overflowP === 0; } },
  { point: "Part payment", kind: "boundary high", input: "₹1,200 when ₹1,000 owed", expected: "All paid, ₹200 overflow, never on the written-off row", assertion: "Overpayment is reported, not invented on a share", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "add", amountP: 120000 }); return p.overflowP === 20000 && p.remainingP === 0 && !p.changes.some((c) => c.row === 7) && p.changes.every((c) => c.toP <= c.shareP); } },
  { point: "Part payment", kind: "boundary high", input: "Exactly the ₹1,000 owed", expected: "Overflow 0, remaining 0", assertion: "Exact settlement leaves nothing over", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "add", amountP: 100000 }); return p.overflowP === 0 && p.remainingP === 0 && p.receivedP === 100000; } },
  { point: "Part payment", kind: "boundary low", input: "1 paisa", expected: "Oldest live row (3) gets it", assertion: "Smallest payment goes to the oldest share", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "add", amountP: 1 }); return p.changes.length === 1 && p.changes[0]!.row === 3 && p.changes[0]!.toP === 10001; } },
  { point: "Part payment", kind: "deep invalid", input: "Mark 'pending' on rows incl. a written-off one", expected: "Only row 3 reset; written-off untouched", assertion: "Written-off rows never change", severity: "critical", assert: "hard",
    run: () => JSON.stringify(planPayment(PAY_ROWS, { kind: "pending" }).changes.map((c) => [c.row, c.toP])) === "[[3,0]]" },
  { point: "Part payment", kind: "garbage", input: "Add −₹500, 0.4 paisa, or ₹0", expected: "No changes", assertion: "Zero/negative/sub-paisa amounts change nothing", severity: "critical", assert: "hard",
    run: () => [-50000, 0.4, 0].every((a) => planPayment(PAY_ROWS, { kind: "add", amountP: a }).changes.length === 0) },
  { point: "Part payment", kind: "boundary low", input: "Same date rows 9 and 3, undated row 1", expected: "Row 3 before 9; undated last", assertion: "Ties break by sheet row; no date sorts last", severity: "high", assert: "hard",
    run: () => { const p = planPayment([R(1, null, 1000), R(9, "2026-10-17", 1000), R(3, "2026-10-17", 1000)], { kind: "add", amountP: 1500 }); return JSON.stringify(p.changes.map((c) => [c.row, c.toP])) === "[[3,1000],[9,500]]"; } },

  /* ---------------------------------------------------------------- Write-offs */
  { point: "Write-offs", kind: "deep valid", input: "Write off Riya's ₹600 share", expected: "Outstanding 0, writtenOff; Asha untouched; original model unchanged", assertion: "App-only and pure", severity: "critical", assert: "hard",
    run: () => { const w = applyWriteOffs(MODEL, new Set([rowIdentity(MROW)])); return w.splits[0]!.outstandingP === 0 && w.splits[0]!.writtenOff === true && w.splits[1]!.outstandingP === 40000 && MODEL.splits[0]!.outstandingP === 60000; } },
  { point: "Write-offs", kind: "deep invalid", input: "Row 3 reused by a different bill (share 999)", expected: "Not written off", assertion: "Identity includes date, description, share", severity: "critical", assert: "hard",
    run: () => { const moved = { ...MROW, v: [...SPLIT_V] }; moved.v[4] = 999; const w = applyWriteOffs({ splits: [moved] } as unknown as Model, new Set([rowIdentity(MROW)])); return rowIdentity(moved) !== rowIdentity(MROW) && w.splits[0]!.outstandingP === 60000; } },
  { point: "Write-offs", kind: "boundary high", input: "Add the same id twice, then undo", expected: "One copy, then none", assertion: "De-duplicated and reversible", severity: "high", assert: "hard",
    run: () => { const a = updateWriteOffs([], ["x", "x"], false); return a.length === 1 && updateWriteOffs(a, ["x"], true).length === 0; } },
  { point: "Write-offs", kind: "garbage", input: "Description case/space differs ('  GOA villa ')", expected: "Same identity", assertion: "Cosmetic edits do not lose a write-off", severity: "high", assert: "hard",
    run: () => { const v = [...SPLIT_V]; v[2] = "  GOA villa "; return rowIdentity({ row: 3, v }) === rowIdentity(MROW); } },

  /* ---------------------------------------------------------------- Search bills */
  { point: "Search bills", kind: "deep valid", input: "'kabir' / 'dinner toit'", expected: "goa / toit", assertion: "Matches people and every title word", severity: "high", assert: "hard",
    run: () => keys("kabir") === "goa" && keys("dinner toit") === "toit" },
  { point: "Search bills", kind: "deep valid", input: "'₹1,200' and '450'", expected: "goa / toit", assertion: "Amounts match a share, total or outstanding", severity: "high", assert: "hard",
    run: () => keys("₹1,200") === "goa" && keys("450") === "toit" },
  { point: "Search bills", kind: "deep invalid", input: "'goa asha' (words from two bills)", expected: "No bills", assertion: "All words must be in the same bill", severity: "high", assert: "hard",
    run: () => keys("goa asha") === "" },
  { point: "Search bills", kind: "boundary low", input: "Blank query '   '", expected: "All bills", assertion: "Empty search shows everything", severity: "low", assert: "hard",
    run: () => searchBills(EVENTS, "   ").length === 2 },
  { point: "Search bills", kind: "garbage", input: "'₹' / '0' / 'zzz'", expected: "No bills", assertion: "Junk queries never match everything", severity: "high", assert: "hard",
    run: () => keys("₹") === "" && keys("0") === "" && keys("zzz") === "" },

  /* ---------------------------------------------------------------- Reminder text */
  { point: "Reminder", kind: "deep valid", input: "Riya Sen owes ₹700 after ₹100 I owe her; UPI set", expected: "'Hi Riya … ₹700', offset line, UPI + link", assertion: "Amount, offset and pay link all present", severity: "critical", assert: "hard",
    run: () => { const t = reminderText({ ...REMIND, offsetP: 10000 }); return t.startsWith("Hi Riya, a quick reminder: you owe me ₹700.") && t.includes("after the ₹100 I owe you") && t.includes("UPI: v@okaxis") && t.includes("upi://pay"); } },
  { point: "Reminder", kind: "deep invalid", input: "A settled bill (outstanding 0) in the list", expected: "Not mentioned", assertion: "Paid bills are not chased", severity: "high", assert: "hard",
    run: () => !reminderText({ ...REMIND, bills: [{ title: "Paid one", date: "2026-10-01", outstandingP: 0 }] }).includes("Paid one") },
  { point: "Reminder", kind: "boundary high", input: "5 open bills", expected: "Oldest 3 listed, then 'and 2 more'", assertion: "Capped list, oldest first", severity: "low", assert: "hard",
    run: () => { const b = ["2026-11-05", "2026-11-01", "2026-11-09", "2026-11-03", "2026-11-07"].map((d, i) => ({ title: `B${i}`, date: d, outstandingP: 100 })); const t = reminderText({ ...REMIND, bills: b }); return t.indexOf("B1") < t.indexOf("B3") && t.indexOf("B3") < t.indexOf("B0") && !t.includes("B2") && t.includes("and 2 more"); } },
  { point: "Reminder", kind: "boundary low", input: "No UPI ID but a pay link given", expected: "No UPI or pay lines", assertion: "Never show a link without my UPI", severity: "high", assert: "hard",
    run: () => !/UPI|Pay in one tap/.test(reminderText({ ...REMIND, me: { name: "V", upi: null } })) },
  { point: "Reminder", kind: "garbage", input: "Paise amount ₹1,234.50, offset 0", expected: "'₹1,234.50' and no offset line", assertion: "Exact amount; zero offset not mentioned", severity: "critical", assert: "hard",
    run: () => { const t = reminderText({ ...REMIND, amountP: 123450, offsetP: 0 }); return t.includes("you owe me ₹1,234.50.") && !t.includes("I owe you"); } },

  /* ---------------------------------------------------------------- Templates */
  { point: "Split template text", kind: "boundary low", input: "Shares 1 and 2; equal", expected: "'You 1 share · Riya 2 shares'; 'Equally: You, Riya'", assertion: "Singular/plural and equal wording", severity: "low", assert: "hard",
    run: () => describeTemplate({ method: "shares", members: [{ name: "You", value: "1" }, { name: "Riya", value: "2" }] }) === "You 1 share · Riya 2 shares" && describeTemplate(TPL_EQ) === "Equally: You, Riya" },
  { point: "Split template text", kind: "garbage", input: "Adjust '-20' and blank", expected: "You −₹20 · Riya +₹0", assertion: "Minus sign shown, blank is +₹0", severity: "low", assert: "hard",
    run: () => describeTemplate({ method: "adjust", members: [{ name: "You", value: "-20" }, { name: "Riya", value: "" }] }) === "You −₹20 · Riya +₹0" },

  /* ---------------------------------------------------------------- Repeating bills */
  { point: "Repeating bills", kind: "deep valid", input: "Rent day 5 from Dec; 4 Dec / 5 Dec", expected: "Not due / due", assertion: "Due from its day in its start month", severity: "critical", assert: "hard",
    run: () => dueIds(REC_LIST, "2026-12-04") === "" && dueIds(REC_LIST, "2026-12-05") === "r1abc" && dueIds(REC_LIST, "2026-11-30") === "" },
  { point: "Repeating bills", kind: "deep valid", input: "Done for Dec, then 20 Dec and 5 Jan", expected: "Not due in Dec, due in Jan", assertion: "Handled once per month", severity: "critical", assert: "hard",
    run: () => { const d = recDone("2026-12"); return d.ok && dueIds(d.list, "2026-12-20") === "" && dueIds(d.list, "2027-01-05") === "r1abc"; } },
  { point: "Repeating bills", kind: "deep invalid", input: "Create ' rent ' when 'Rent' exists", expected: "Refused (taken)", assertion: "No duplicate repeating bills", severity: "critical", assert: "hard",
    run: () => { const r = recCreate({ description: " rent " }, REC_LIST, "r2abc"); return !r.ok && r.error === "taken"; } },
  { point: "Repeating bills", kind: "boundary high", input: "day 29 / day 28", expected: "Refused / accepted", assertion: "Day 1–28 so every month has it", severity: "high", assert: "hard",
    run: () => !recCreate({ day: 29 }).ok && recCreate({ day: 28 }).ok },
  { point: "Repeating bills", kind: "boundary low", input: "Done for an older month after Dec", expected: "lastMonth stays Dec", assertion: "Never moves backwards (would re-show a paid bill)", severity: "critical", assert: "hard",
    run: () => { const d = recDone("2026-12"); if (!d.ok) return false; const b = recDone("2026-11", d.list); return b.ok && b.list[0]!.lastMonth === "2026-12"; } },
  { point: "Repeating bills", kind: "garbage", input: "totalP 0 / −5 / 12.5 paise", expected: "All refused", assertion: "Amount must be a positive whole paise", severity: "critical", assert: "hard",
    run: () => [0, -5, 12.5].every((totalP) => !recCreate({ totalP }).ok) },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: month "2026-13" passes the /^\d{4}-\d{2}$/ check, so December 2026's bill is marked handled and never shows as due.
  { point: "Repeating bills", kind: "garbage", input: "Mark done for month '2026-13'", expected: "Refused (invalid)", assertion: "Not a real month; must not hide December's bill", severity: "high", assert: "hard",
    run: () => !recDone("2026-13").ok },
  { point: "Repeating bills", kind: "deep invalid", input: "Done / delete for an unknown id", expected: "missing", assertion: "No silent success", severity: "high", assert: "hard",
    run: () => { const a = applyRecurringOp(REC_LIST, { op: "done", id: "nope", month: "2026-12" }, "x"); const b = applyRecurringOp(REC_LIST, { op: "delete", id: "nope" }, "x"); return !a.ok && !b.ok && a.error === "missing"; } },

  /* ---------------------------------------------------------------- Groups and default split */
  { point: "Group default split", kind: "deep valid", input: "Set Flat's default to 60/40", expected: "Flat has it; Goa trip keeps its own", assertion: "Only the chosen group changes", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "set_default", id: "g1", split: TPL_6040 }, "now"); return r.ok && r.groups[0]!.defaultSplit === TPL_6040 && r.groups[1]!.defaultSplit === TPL_EQ && r.summary.includes("Flat"); } },
  { point: "Group default split", kind: "boundary low", input: "Clear Goa trip's default (null)", expected: "No defaultSplit key; bills kept", assertion: "Clearing removes it entirely", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "set_default", id: "g2", split: null }, "now"); return r.ok && !("defaultSplit" in r.groups[1]!) && r.groups[1]!.bills[0] === "t40" && /Cleared/.test(r.summary); } },
  { point: "Group default split", kind: "deep invalid", input: "set_default on unknown group", expected: "group_missing", assertion: "No silent success", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "set_default", id: "zz", split: TPL_6040 }, "now"); return !r.ok && r.error === "group_missing"; } },
  { point: "Groups", kind: "deep valid", input: "Assign bill t12 to Goa trip", expected: "Moves out of Flat into Goa trip", assertion: "A bill is in at most one group", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "assign", id: "g2", bill: "t12" }, "now"); return r.ok && r.groups[0]!.bills.length === 0 && r.groups[1]!.bills.includes("t12"); } },

  /* ---------------------------------------------------------------- Activity in plain words */
  { point: "Activity", kind: "deep valid", input: "set_paid row 77 F 0 → 250", expected: "Ananya Iyer paid you ₹250 · Domino's Pizza", assertion: "Who paid whom, how much, which bill", severity: "high", assert: "hard",
    run: () => desc({ action: "set_paid", rows: [77], changes: [[77, "F", 0, 250]] }).title === "Ananya Iyer paid you ₹250 · Domino's Pizza" },
  { point: "Activity", kind: "deep valid", input: "set_paid on an 'i owe' row 9, F 0 → 1500", expected: "You paid Rohan ₹1,500 · Concert tickets", assertion: "Direction flips the sentence", severity: "high", assert: "hard",
    run: () => desc({ action: "set_paid", rows: [9], changes: [[9, "F", 0, 1500]] }).title === "You paid Rohan ₹1,500 · Concert tickets" },
  { point: "Activity", kind: "deep invalid", input: "set_paid F 500 → 0 (undo)", expected: "Payment from Ananya Iyer reduced by ₹500", assertion: "A reversal is never shown as a payment", severity: "high", assert: "hard",
    run: () => desc({ action: "set_paid", rows: [77], changes: [[77, "F", 500, 0]] }).title === "Payment from Ananya Iyer reduced by ₹500" },
  { point: "Activity", kind: "boundary low", input: "set_paid on an unnamed row 12, F 0 → 0.01", expected: "Someone paid you ₹0.01 · Goa villa", assertion: "No invented name; paisa kept", severity: "high", assert: "hard",
    run: () => desc({ action: "set_paid", rows: [12], changes: [[12, "F", 0, 0.01]] }).title === "Someone paid you ₹0.01 · Goa villa" },
  { point: "Activity", kind: "boundary high", input: "Payment across rows 77 and 9 (+₹250, +₹100)", expected: "Total ₹350 and two lines", assertion: "Multi-row payment sums every share", severity: "high", assert: "hard",
    run: () => { const d = desc({ action: "set_paid", rows: [77, 9], changes: [[77, "F", 0, 250], [9, "F", 0, 100]] }); return d.title.includes("₹350") && d.lines.length === 2; } },
  { point: "Activity", kind: "deep invalid", input: "Failed set_paid, error 'stale'", expected: "'Not saved: …' + why", assertion: "Failure is never shown as done", severity: "high", assert: "hard",
    run: () => { const d = desc({ action: "set_paid", ok: false, rows: [77], changes: [], error: "stale" }); return d.title.startsWith("Not saved: ") && /sheet had changed/.test(d.lines[0] ?? ""); } },
  { point: "Activity", kind: "deep valid", input: "Write-off row 77 then undo", expected: "'Wrote off for Ananya Iyer (₹4,616) · Domino's Pizza'; 'Undid write-off …' without amount", assertion: "Write-off is app-only and named", severity: "high", assert: "hard",
    run: () => desc({ action: "write_off", rows: [77], summary: "Wrote off 1 share" }).title === "Wrote off for Ananya Iyer (₹4,616) · Domino's Pizza" && desc({ action: "write_off", rows: [77], summary: "Undid write-off" }).title === "Undid write-off for Ananya Iyer · Domino's Pizza" },
  { point: "Activity", kind: "garbage", input: "Unknown action 'unlock' with error 'weird_thing'", expected: "Summary kept, 'Why: weird thing', not a splits entry", assertion: "Unknown codes read as words, never crash", severity: "low", assert: "hard",
    run: () => { const d = desc({ action: "unlock", summary: "Unlocked", error: "weird_thing" }); return d.title === "Unlocked" && d.lines[0] === "Why: weird thing" && d.splits === false; } },
  { point: "Activity", kind: "garbage", input: "set_paid with F 'abc' → 'xyz' on a row not in the sheet", expected: "No crash; 'Payment status changed for Someone · a bill' (₹0 moved)", assertion: "Garbage cells are not read as money", severity: "high", assert: "hard",
    run: () => { const d = desc({ action: "set_paid", rows: [999], changes: [[999, "F", "abc", "xyz"]] }); return d.title === "Payment status changed for Someone · a bill" && !/paid you|₹/.test(d.title); } },
  { point: "Day label", kind: "boundary low", input: "18 Nov 23:59 IST and 19 Nov 00:01 IST, now 19 Nov 17:30 IST", expected: "Yesterday / Today", assertion: "Days split at IST midnight, not UTC", severity: "low", assert: "hard",
    run: () => dayLabel("2026-11-18T18:29:00Z", NOW) === "Yesterday" && dayLabel("2026-11-18T18:31:00Z", NOW) === "Today" },
  /* ---------------------------------------------------------------- Mark paid in full across shares (critical) */
  { point: "Mark paid", kind: "deep valid", input: "'Paid' on rows 5, 3 (₹100 of ₹600 paid), 9 and written-off 7", expected: "3 → ₹600, 9 → ₹200, 5 → ₹300 (oldest first); received ₹1,000, remaining 0", assertion: "Every live share is settled in full", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "paid" }); return JSON.stringify(p.changes.map((c) => [c.row, c.toP])) === "[[3,60000],[9,20000],[5,30000]]" && p.receivedP === 100000 && p.remainingP === 0 && p.overflowP === 0; } },
  { point: "Mark paid", kind: "deep invalid", input: "'Paid' where the only other row is written off (₹500)", expected: "Written-off row 7 never changes", assertion: "A write-off is not turned into a payment", severity: "critical", assert: "hard",
    run: () => { const p = planPayment(PAY_ROWS, { kind: "paid" }); return !p.changes.some((c) => c.row === 7) && planPayment([R(7, "2026-10-01", 50000, 0, true)], { kind: "paid" }).changes.length === 0; } },
  { point: "Mark paid", kind: "boundary high", input: "'Paid' when every share is already fully paid", expected: "No changes, received 0", assertion: "Nothing is double-counted", severity: "critical", assert: "hard",
    run: () => { const p = planPayment([R(1, "2026-11-01", 30000, 30000), R(2, "2026-11-02", 100, 100)], { kind: "paid" }); return p.changes.length === 0 && p.receivedP === 0 && p.owedP === 0; } },
  { point: "Mark paid", kind: "boundary low", input: "'Paid' on a 1-paisa share and a ₹0 share", expected: "Only the 1-paisa share changes (0 → 1)", assertion: "Zero shares are skipped, the smallest share is paid", severity: "high", assert: "hard",
    run: () => JSON.stringify(planPayment([R(1, "2026-11-01", 1), R(2, "2026-11-01", 0)], { kind: "paid" }).changes) === JSON.stringify([{ row: 1, fromP: 0, toP: 1, shareP: 1 }]) },
  { point: "Mark paid", kind: "garbage", input: "'Paid' on no rows / only written-off rows", expected: "No changes, owed 0", assertion: "Empty input never invents a payment", severity: "high", assert: "hard",
    run: () => { const a = planPayment([], { kind: "paid" }); const b = planPayment([R(7, null, 50000, 0, true)], { kind: "paid" }); return a.changes.length === 0 && a.owedP === 0 && b.changes.length === 0 && b.owedP === 0; } },

  /* ---------------------------------------------------------------- Rule 3: K larger than the bill (critical) */
  { point: "My share (rule 3)", kind: "boundary high", input: "Split Y, ₹1,200 bill, J = 0, K = 5,000", expected: "Counted in full (₹1,200), flagged missing_share; never ₹0 or negative", assertion: "K above the bill does not confirm a ₹0 share", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 0, 5000)); return t.mineP === 120000 && t.flags.includes("missing_share"); } },
  { point: "My share (rule 3)", kind: "boundary high", input: "Split Y, ₹1,200 bill, J = 300, K = 5,000", expected: "Mine = ₹300 (never negative)", assertion: "K never subtracts from my share", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 300, 5000)); return t.mineP === 30000 && t.mineP >= 0; } },
  { point: "My share (rule 3)", kind: "garbage", input: "Split Y, ₹1,200 bill, J = 0, K = 'lots'", expected: "Counted in full, flagged", assertion: "Unreadable K is not 'all recoverable'", severity: "critical", assert: "hard",
    run: () => { const t = tx(T(1200, "Y", 0, "lots")); return t.mineP === 120000 && t.flags.includes("missing_share"); } },

  /* ---------------------------------------------------------------- Group ops: rename / delete / unassign / duplicates */
  { point: "Groups", kind: "deep valid", input: "Rename Flat → 'Flat 2B'", expected: "Renamed; bills and Goa trip untouched", assertion: "Rename changes only the name", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "Flat 2B" }, "n"); return r.ok && r.groups[0]!.name === "Flat 2B" && r.groups[0]!.bills[0] === "t12" && r.groups[1]!.name === "Goa trip" && r.summary === 'Renamed group "Flat" to "Flat 2B"'; } },
  { point: "Groups", kind: "deep invalid", input: "Rename Flat → 'GOA TRIP' / create 'goa  trip'", expected: "group_name_taken both times", assertion: "Group names are unique ignoring case and spaces", severity: "high", assert: "hard",
    run: () => { const a = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "GOA TRIP" }, "n"); const b = applyGroupOp(GROUPS, { op: "create", name: "goa  trip", id: "g3" }, "n"); return !a.ok && a.error === "group_name_taken" && !b.ok && b.error === "group_name_taken"; } },
  { point: "Groups", kind: "boundary low", input: "Rename Flat → 'flat' (own name, new case)", expected: "Allowed", assertion: "A group never clashes with itself", severity: "low", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "flat" }, "n"); return r.ok && r.groups[0]!.name === "flat"; } },
  { point: "Groups", kind: "boundary high", input: "Rename to 40 chars / 41 chars", expected: "Allowed / group_name_invalid", assertion: "Name length is capped at 40", severity: "low", assert: "hard",
    run: () => { const a = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "x".repeat(40) }, "n"); const b = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "x".repeat(41) }, "n"); return a.ok && !b.ok && b.error === "group_name_invalid"; } },
  { point: "Groups", kind: "garbage", input: "Rename to '  ' / 'a\\u0007b'; rename unknown id", expected: "invalid / invalid / group_missing", assertion: "Blank or control-character names refused", severity: "low", assert: "hard",
    run: () => { const a = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "  " }, "n"); const b = applyGroupOp(GROUPS, { op: "rename", id: "g1", name: "a\u0007b" }, "n"); const c = applyGroupOp(GROUPS, { op: "rename", id: "zz", name: "New" }, "n"); return !a.ok && a.error === "group_name_invalid" && !b.ok && !c.ok && c.error === "group_missing"; } },
  { point: "Groups", kind: "deep valid", input: "Delete Goa trip (1 bill)", expected: "Gone; Flat untouched; summary says its 1 bills stay", assertion: "Deleting a group never deletes bills", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "delete", id: "g2" }, "n"); return r.ok && r.groups.length === 1 && r.groups[0]!.id === "g1" && r.groups[0]!.bills[0] === "t12" && /1 bills stay/.test(r.summary); } },
  { point: "Groups", kind: "deep invalid", input: "Delete unknown group", expected: "group_missing; list unchanged", assertion: "No silent success", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "delete", id: "zz" }, "n"); return !r.ok && r.error === "group_missing" && GROUPS.length === 2; } },
  { point: "Groups", kind: "deep valid", input: "Unassign bill t40", expected: "Out of Goa trip; Flat keeps t12", assertion: "Unassign removes only that bill", severity: "high", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "unassign", bill: "t40" }, "n"); return r.ok && r.groups[1]!.bills.length === 0 && r.groups[0]!.bills[0] === "t12" && r.summary.includes("Goa trip"); } },
  { point: "Groups", kind: "deep invalid", input: "Unassign a bill in no group / '' ", expected: "bill_not_in_group", assertion: "No silent success", severity: "high", assert: "hard",
    run: () => { const a = applyGroupOp(GROUPS, { op: "unassign", bill: "t999" }, "n"); const b = applyGroupOp(GROUPS, { op: "unassign", bill: "" }, "n"); return !a.ok && a.error === "bill_not_in_group" && !b.ok; } },
  { point: "Groups", kind: "boundary high", input: "Create a 51st group when 50 exist", expected: "too_many_groups", assertion: "Group count is capped", severity: "low", assert: "hard",
    run: () => { const many = Array.from({ length: 50 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, createdAt: "", bills: [] })); const r = applyGroupOp(many, { op: "create", name: "New", id: "gx" }, "n"); return !r.ok && r.error === "too_many_groups"; } },
  { point: "Groups", kind: "boundary low", input: "Assign t12 to Flat again (already there)", expected: "Still one copy", assertion: "Re-assigning never duplicates a bill", severity: "low", assert: "hard",
    run: () => { const r = applyGroupOp(GROUPS, { op: "assign", id: "g1", bill: "t12" }, "n"); return r.ok && r.groups[0]!.bills.length === 1; } },

  /* ---------------------------------------------------------------- Repeating bills: start month must be a real month */
  { point: "Repeating bills", kind: "garbage", input: "Create with startMonth '2026-13'", expected: "Refused (invalid)", assertion: "Month 13 does not exist", severity: "high", assert: "hard",
    run: () => { const r = recCreate({ startMonth: "2026-13" }); return !r.ok && r.error === "invalid"; } },
  { point: "Repeating bills", kind: "garbage", input: "Create with startMonth '2027-00'", expected: "Refused (invalid)", assertion: "Month 00 does not exist", severity: "high", assert: "hard",
    run: () => { const r = recCreate({ startMonth: "2027-00" }); return !r.ok && r.error === "invalid"; } },
  { point: "Repeating bills", kind: "boundary high", input: "Create with startMonth '2026-12'", expected: "Accepted", assertion: "December is a real month", severity: "high", assert: "hard",
    run: () => recCreate({ startMonth: "2026-12" }).ok },
  { point: "Repeating bills", kind: "boundary low", input: "Create with startMonth '2027-01'", expected: "Accepted", assertion: "January is a real month", severity: "high", assert: "hard",
    run: () => recCreate({ startMonth: "2027-01" }).ok },
  { point: "Repeating bills", kind: "deep invalid", input: "Create with startMonth '2026-1' / 'Dec 2026'", expected: "Refused", assertion: "Only YYYY-MM is accepted", severity: "high", assert: "hard",
    run: () => !recCreate({ startMonth: "2026-1" }).ok && !recCreate({ startMonth: "Dec 2026" }).ok },
];
