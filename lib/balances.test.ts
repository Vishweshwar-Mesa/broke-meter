/**
 * Accounts → Balances regression suite (spec of 19 Nov 2026). Fixtures mirror the verified facts as of 19 Nov:
 * HSBC bank manual baseline ₹63,879.94 on 17 Nov (no time), HSBC card snapshot ₹72,025.84 on 19 Nov 14:41
 * (alert metadata, last 4 4417), Axis Savings and Axis card ·6214 manual ₹0 on 17 Nov.
 */
import { describe, expect, it } from "vitest";
import { accountsSummary, cardPaid, effectiveTime, mergeSheetAccounts, parseBalancesTab, refsIn, resolveAccount, runningBalances, withRunning, type Account, type Ledger, type LedgerIn, type LedgerOut } from "./accounts";
import { parseSheet } from "./model";
import type { RawSheet } from "./schema";

const P = (r: number) => Math.round(r * 100);
const hsbcBank: Account = { id: "hsbc-bank-account", name: "HSBC bank account", kind: "bank", balanceP: P(63879.94), asOf: "2026-11-17", source: "manual" };
const hsbcCard: Account = { id: "sheet-hsbc-credit-card", name: "HSBC credit card", kind: "credit", balanceP: P(72025.84), asOf: "2026-11-19", asOfTime: "14:41", asOfTimeKind: "metadata", last4: "4417", source: "sheet" };
const axisSavings: Account = { id: "axis-savings", name: "Axis Savings", kind: "bank", balanceP: 0, asOf: "2026-11-17", source: "manual" };
const axisCard: Account = { id: "axis-credit-card-6214", name: "Axis credit card ·6214", kind: "credit", balanceP: 0, asOf: "2026-11-17", source: "manual" };
const ACCOUNTS = [hsbcBank, hsbcCard, axisSavings, axisCard];

// merchant (Transactions C) = the part of text before " | ", as the model builds it.
const out = (row: number, date: string | null, rupees: number, payment: string, text = "", o: Partial<LedgerOut> = {}): LedgerOut => ({ row, date, amountP: P(rupees), payment, merchant: text.split(" | ")[0], text, effTime: effectiveTime(text), refs: refsIn(text), ...o });
const inc = (row: number, date: string | null, rupees: number, account: string, text = ""): LedgerIn => ({ row, date, amountP: P(rupees), account, text, effTime: effectiveTime(text), refs: refsIn(text) });

const BILL_376 = out(376, "2026-11-19", 19205, "HSBC UPI", "CRED (HSBC4417 bill payment) | [alert 16:32 IST] CRED confirms 19205 paid to HSBC credit card 4417 from HSBC0091, UPI ref 668918773918, CRED order GG52VNJNDRL", { transfer: true });
const SAME_DAY_17 = [
  out(362, "2026-11-17", 69.32, "HSBC UPI", "Uber Auto"),
  out(383, "2026-11-17", 158, "HSBC UPI", "SmartQ"),
  out(384, "2026-11-17", 74, "HSBC UPI", "SmartQ"),
  out(385, "2026-11-17", 220, "HSBC UPI", "Vendiman"),
  out(386, "2026-11-17", 1632, "HSBC UPI", "Instamart belt"),
];
const AFTER = [out(366, "2026-11-18", 201.21, "HSBC UPI", "UberXL"), out(372, "2026-11-19", 67.13, "HSBC UPI", "Uber Auto"), BILL_376, out(377, "2026-11-19", 50, "HSBC UPI", "Vendiman"), out(390, "2026-11-19", 10, "HSBC UPI", "Vendiman")];
// Rows 378–382: older CRED transfers appended late, now named HSBC4417 (statement-corroborated), source HSBC UPI.
const LATE_CRED = [
  [378, "2026-10-29", 3154, "666821417722"],
  [379, "2026-11-03", 2000, "667321268159"],
  [380, "2026-11-03", 3450, "667321416717"],
  [381, "2026-11-13", 5000, "668300894663"],
  [382, "2026-11-13", 1500, "668322988569"],
].map(([row, date, rupees, ref]) => out(row as number, date as string, rupees as number, "HSBC UPI", `CRED (HSBC4417 bill payment) | HSBC UPI ref${ref}`, { transfer: true }));
// Rows 389–393: statement-only card settlements (target HSBC4417 verified, paying bank not shown).
const CARD_ONLY = [
  [389, "2026-10-21", 1060],
  [390, "2026-10-21", 2000],
  [391, "2026-10-27", 3653],
  [392, "2026-10-28", 3153],
  [393, "2026-11-14", 660],
].map(([row, date, rupees]) => out(row as number, date as string, rupees as number, "unknown (paying bank not shown; BBPS card credit)", "HSBC card xx4417 bill payment | BBPS PMT", { transfer: true }));
// Income 94–97: statement card credits to "HSBC Credit ·4417" (cashback + three refunds with no linked purchase).
const CARD_CREDITS: LedgerIn[] = [
  { ...inc(94, "2026-10-19", 1243, "HSBC Credit ·4417", "HSBC card cashback"), type: "cashback", linked: false },
  { ...inc(95, "2026-10-28", 265, "HSBC Credit ·4417", "Swiggy"), type: "refund", linked: false },
  { ...inc(96, "2026-11-05", 1188, "HSBC Credit ·4417", "Yesmadam"), type: "refund", linked: false },
  { ...inc(97, "2026-11-14", 209, "HSBC Credit ·4417", "Razorpay"), type: "refund", linked: false },
];
const LEDGER: Ledger = {
  out: [
    ...SAME_DAY_17,
    ...AFTER,
    ...LATE_CRED,
    ...CARD_ONLY,
    out(128, "2026-11-13", 2096, "HSBC UPI", "Axis My Zone card xx6214 bill payment | UPI ref 668353386826", { transfer: true }),
    out(103, "2026-11-11", 2222.89, "HSBC Credit ·4417", "Claude (Anthropic) | USD23.60 charged as INR2222.89"),
    out(388, "2026-11-12", 52.2, "HSBC Credit ·4417", "HSBC forex markup + IGST (Claude charge) | reference CC26316600418"),
  ],
  in: CARD_CREDITS,
};

describe("19 Nov fixtures", () => {
  const { moves, unplaced } = runningBalances(ACCOUNTS, LEDGER);
  it("A/C/D: HSBC bank = baseline − recorded post-baseline debits; the 17 Nov movements stay same-day uncertainty", () => {
    const m = moves.get(hsbcBank.id)!;
    expect(m.nowP).toBe(P(63879.94 - 201.21 - 67.13 - 19205 - 50 - 10)); // 44,346.60
    expect(m.sameDay.map((x) => x.row)).toEqual([362, 383, 384, 385, 386]);
    expect(m.sameDayP).toBe(-P(69.32 + 2084));
  });
  it("B/L/M/O: late-added rows 378–393 and Income 94–97 (all dated before the baselines) never become new movements", () => {
    expect(moves.get(hsbcBank.id)!.outCount).toBe(5);
    expect(moves.get(hsbcCard.id)).toMatchObject({ outCount: 0, inCount: 0, billCount: 0 });
    expect(unplaced.filter((u) => (u.stream === "out" && u.row >= 378 && u.row <= 393) || (u.stream === "in" && u.row >= 94 && u.row <= 97))).toEqual([]);
    expect((cardPaid(ACCOUNTS, LATE_CRED[0]!) as Account).id).toBe(hsbcCard.id); // named in the row, not inferred
    expect((cardPaid(ACCOUNTS, CARD_ONLY[0]!) as Account).id).toBe(hsbcCard.id);
  });
  it("F/G: row 376 on the card snapshot's date with alert-only times is same-day uncertainty, not applied", () => {
    const c = moves.get(hsbcCard.id)!;
    expect(c.nowP).toBe(P(72025.84));
    expect(c.sameDay).toEqual([{ row: 376, stream: "out", deltaP: -P(19205), label: "CRED (HSBC4417 bill payment)", time: null }]); // Transactions row 376
    expect(c.nowP + c.sameDayP).toBe(P(52820.84)); // the conditional figure shown
  });
  it("H: Axis zeros preserved; row 128 (13 Nov) is before both baselines", () => {
    expect(moves.get(axisSavings.id)!.nowP).toBe(0);
    expect(moves.get(axisCard.id)!.nowP).toBe(0);
  });
});

describe("card bill payments", () => {
  const effectiveCard = { ...hsbcCard, asOfTimeKind: "effective" as const };
  const bill = (time: string) => ({ ...BILL_376, effTime: time });
  it("changes bank cash and target dues exactly once; spending untouched", () => {
    const dupIncome = inc(91, "2026-11-19", 19205, "HSBC credit card xx4417", "CRED payment credited, UPI ref 668918773918");
    const { moves, unplaced } = runningBalances([hsbcBank, effectiveCard], { out: [bill("16:32")], in: [dupIncome] });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(P(63879.94 - 19205));
    expect(moves.get(hsbcCard.id)!.nowP).toBe(P(72025.84 - 19205));
    expect(moves.get(hsbcCard.id)!.inCount).toBe(0); // the Income copy of the same event (same ref) isn't applied again
    expect(unplaced.map((u) => [u.row, u.why])).toContainEqual([91, "duplicate_ref"]);
  });
  it("same-day known ordering: before the snapshot = already included; checkpoint = already reflected", () => {
    expect(runningBalances([effectiveCard], { out: [bill("14:00")], in: [] }).moves.get(hsbcCard.id)!.nowP).toBe(P(72025.84));
    expect(runningBalances([{ ...hsbcCard, throughRow: 376 }], { out: [BILL_376], in: [] }).moves.get(hsbcCard.id)!.sameDay).toEqual([]);
  });
  it("cross-bank settlement: HSBC pays the Axis card; each leg uses its own account", () => {
    const later = { ...axisCard, balanceP: P(2096), asOf: "2026-11-10" };
    const { moves } = runningBalances([{ ...hsbcBank, asOf: "2026-11-10" }, later], { out: [out(128, "2026-11-13", 2096, "HSBC UPI", "Axis My Zone card xx6214 bill payment", { transfer: true })], in: [] });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(P(63879.94 - 2096));
    expect(moves.get(axisCard.id)!.nowP).toBe(0);
  });
  it("missing target card stays unresolved; the bank leg still applies; no card is guessed from CRED or the bank", () => {
    const e = out(400, "2026-11-18", 5000, "HSBC UPI", "CRED (credit card bill payment) | paid from HSBC0091", { transfer: true });
    const { moves, unplaced } = runningBalances(ACCOUNTS, { out: [e], in: [] });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(P(63879.94 - 5000));
    expect(moves.get(hsbcCard.id)!.billCount).toBe(0);
    expect(unplaced).toContainEqual(expect.objectContaining({ row: 400, why: "card_unknown" }));
  });
});

describe("baselines and replay", () => {
  it("a newer bank-stated snapshot doesn't replay payments it already reflects", () => {
    const newer = { ...hsbcBank, balanceP: P(44000), asOf: "2026-11-20" };
    expect(runningBalances([newer], { out: AFTER, in: [] }).moves.get(hsbcBank.id)!.nowP).toBe(P(44000));
  });
  it("a row checkpoint never makes an older back-filled row new", () => {
    const typed = { ...hsbcBank, throughRow: 377 };
    const { moves } = runningBalances([typed], { out: LATE_CRED, in: [] });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
  });
});

describe("income and duplicates", () => {
  it("signed reversal: a negative payback reduces the receiving account", () => {
    const { moves } = runningBalances([hsbcBank], { out: [], in: [inc(50, "2026-11-18", 500, "HSBC bank account"), inc(51, "2026-11-18", -500, "HSBC bank account", "payback reversal")] });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
  });
  it("repeated confirmations with the same reference count once; distinct same-amount payments stay distinct", () => {
    const a = out(10, "2026-11-18", 215, "HSBC UPI", "Meera | UPI ref 226213033620");
    const b = out(11, "2026-11-18", 215, "HSBC UPI", "Meera (screenshot) | UPI ref 226213033620");
    const c = out(12, "2026-11-18", 215, "HSBC UPI", "Meera | UPI ref 999999999999");
    const r = runningBalances([hsbcBank], { out: [a, b, c], in: [] });
    expect(r.moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP - P(430));
    expect(r.unplaced).toContainEqual(expect.objectContaining({ row: 11, why: "duplicate_ref" }));
  });
  it("full shared payment debits the account; a verified repayment credits it; unknown receiving account stays visible", () => {
    const { moves, unplaced } = runningBalances([hsbcBank], {
      out: [out(365, "2026-11-18", 4616, "HSBC UPI", "Domino's for Ananya (my share 0)")],
      in: [inc(60, "2026-11-19", 1000, "HSBC bank account", "payback"), inc(61, "2026-11-19", 1508.09, "", "Leela repayment (marked paid in app)"), inc(62, null, 2764.48, "", "Varun repayment")],
    });
    expect(moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP - P(4616) + P(1000));
    expect(unplaced.map((u) => [u.row, u.why])).toEqual(expect.arrayContaining([[61, "receiving_unknown"], [62, "no_date"]]));
  });
  it("a card credit near a bill payment without a shared reference is applied and flagged, never merged", () => {
    const card = { ...hsbcCard, asOf: "2026-11-17", asOfTime: undefined, asOfTimeKind: undefined };
    const r = runningBalances([hsbcBank, card], { out: [out(376, "2026-11-19", 19205, "HSBC UPI", "CRED (HSBC4417 bill payment)", { transfer: true })], in: [inc(92, "2026-11-19", 19205, "HSBC credit card xx4417", "credit")] });
    expect(r.moves.get(card.id)!.nowP).toBe(P(72025.84 - 2 * 19205));
    expect(r.unplaced).toContainEqual(expect.objectContaining({ row: 92, why: "possible_duplicate" }));
  });
});

describe("unresolved stays visible", () => {
  it("unknown bank, two accounts at one bank, no cash baseline, foreign amount", () => {
    const two = [hsbcBank, { ...hsbcBank, id: "hsbc-salary", name: "HSBC salary account" }];
    const r = runningBalances(two, { out: [out(1, "2026-11-18", 100, "unknown (no bank alert email)"), out(2, "2026-11-18", 100, "HSBC UPI"), out(3, "2026-11-18", 100, "Cash"), out(4, "2026-11-18", 0, "HSBC credit card xx4417", "Claude", { foreign: true })], in: [] });
    expect(r.unplaced.map((u) => [u.row, u.why])).toEqual([[1, "no_account"], [2, "ambiguous"], [3, "no_cash_baseline"], [4, "foreign"]]);
    expect(r.moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
  });
});

describe("summary: bank cash and card dues stay separate", () => {
  it("headline is bank (and wallets); cash in hand and dues apart; net is secondary", () => {
    const cash: Account = { id: "cash", name: "Cash", kind: "cash", balanceP: P(500), asOf: "2026-11-17", source: "manual" };
    const { moves } = runningBalances([...ACCOUNTS, cash], LEDGER);
    const s = accountsSummary(withRunning({ version: 1, updatedAt: "", accounts: [...ACCOUNTS, cash] }, moves), "2026-11-19");
    expect(s.bankP).toBe(P(44346.6));
    expect(s.duesP).toBe(P(72025.84));
    expect(s.cashP).toBe(P(500));
    expect(s.netP).toBe(P(44346.6 + 500 - 72025.84));
  });
});

describe("spending is a separate layer from account movements", () => {
  const T = (row: number, v: unknown[]) => ({ row, v });
  const raw = {
    fetchedAt: "2026-11-19T12:00:00Z",
    writesEnabled: false,
    transactions: [
      T(2, ["2026-11-18", 1139, "Swiggy", "excluded (brother's)", "HSBC UPI", "", "", "", "", "", "", "", "", "", "excluded - not mine"]),
      T(3, ["2026-11-19", 19205, "CRED (HSBC4417 bill payment)", "transfers", "HSBC UPI", "", "[alert 16:32 IST] UPI ref 668918773918", "", "", "", "", "", "", "", ""]),
      T(4, ["2026-11-18", 4616, "Domino's", "food & delivery", "HSBC UPI", "", "", "Y", "Ananya", 0, 4616, 0, "pending", "", ""]),
      T(5, ["2026-11-19", 67.13, "Uber Auto", "local travel", "HSBC UPI", "", "invoice fare 67.13; bank debit 67 to Vasu H N (possible overlap, unconfirmed)", "", "", "", "", "", "", "", ""]),
    ],
    income: { header: ["date", "amount (INR)", "from/source", "type", "account", "source email", "notes"], rows: [] },
    splits: [],
  } as unknown as RawSheet;
  const m = parseSheet(raw, { userName: "Vishu" });
  it("not-mine and transfer rows are not my spending, but still move my bank", () => {
    expect(m.txns.find((t) => t.row === 3)!.mineP).toBe(0);
    expect(m.txns.some((t) => t.row === 2)).toBe(false); // hidden from every view
    const { moves } = runningBalances([hsbcBank], m.ledger);
    expect(moves.get(hsbcBank.id)!.nowP).toBe(P(63879.94 - 1139 - 19205 - 4616 - 67.13));
  });
  it("the ledger adds no spending: the split counts ₹0 for me, the ride counts its invoice once", () => {
    expect(m.txns.find((t) => t.row === 4)!.mineP).toBe(0);
    expect(m.txns.filter((t) => t.row === 5).map((t) => t.mineP)).toEqual([P(67.13)]);
    expect(m.txns.reduce((s, t) => s + t.mineP, 0)).toBe(P(67.13));
  });
  it("alert times are metadata: no effective time is read from them", () => {
    expect(m.ledger.out.find((e) => e.row === 3)!.effTime).toBeNull();
    expect(m.ledger.out.find((e) => e.row === 3)!.alertTime).toBe("16:32");
  });
});

describe("K–O: statements, card labels, card-side-only settlements, card credits", () => {
  it("K: an older statement closing never overwrites the later card snapshot", () => {
    const tab = parseBalancesTab({ header: ["Account", "Type", "Balance", "As of", "Source", "Last 4"], rows: [
      { row: 3, v: ["HSBC credit card", "credit", 72025.84, "2026-11-19 14:41", "Bank alert email timestamp, not transaction time", "4417"] },
      { row: 4, v: ["HSBC credit card", "credit", 69155.48, "2026-11-18", "HSBC LIVE+ statement closing 19Oct-18Nov", "4417"] },
    ] });
    const shown = mergeSheetAccounts(null, tab)!;
    expect(shown.accounts.map((a) => [a.balanceP, a.asOf, a.asOfTimeKind])).toEqual([[P(72025.84), "2026-11-19", "metadata"]]);
  });
  it("L: 'HSBC Credit ·4417' resolves to the card (charges add to dues), never to the HSBC bank", () => {
    const r = resolveAccount(ACCOUNTS, "HSBC Credit ·4417");
    expect("account" in r && r.account.id).toBe(hsbcCard.id);
    const later = { ...hsbcCard, asOf: "2026-11-10", asOfTime: undefined };
    const { moves } = runningBalances([hsbcBank, later], { out: [LEDGER.out.find((e) => e.row === 103)!, LEDGER.out.find((e) => e.row === 388)!], in: [] });
    expect(moves.get(hsbcCard.id)!.nowP).toBe(P(72025.84 + 2222.89 + 52.2));
    expect(moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
  });
  it("M: a card-side-only settlement lowers the card's dues; the missing paying bank is flagged, no bank debit is guessed", () => {
    const later = { ...hsbcCard, asOf: "2026-11-10", asOfTime: undefined };
    const r = runningBalances([hsbcBank, axisSavings, later], { out: [CARD_ONLY[4]!], in: [] });
    expect(r.moves.get(hsbcCard.id)!.nowP).toBe(P(72025.84 - 660));
    expect(r.moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
    expect(r.unplaced).toEqual([expect.objectContaining({ row: 393, why: "source_unknown" })]);
  });
  it("N: 25,300 card-side credit vs 25,296 Axis debit is a flagged candidate pair, not a match", () => {
    const axisPaid = out(92, "2026-11-07", 25296, "Axis Bank UPI (A/c XX3390)", "CRED (credit card bill payment) | Reconciliation flag Nov19: HSBC4417 statement shows 25300 credit on Nov7", { transfer: true });
    const cardSide = out(500, "2026-11-07", 25300, "unknown (paying bank not shown)", "HSBC card xx4417 bill payment | BBPSDP016311221843DxEubm", { transfer: true });
    expect(cardPaid(ACCOUNTS, axisPaid)).toBe("unknown"); // the note's HSBC4417 is a candidate, not the row's name
    const axisBank = { ...axisSavings, balanceP: P(30000), asOf: "2026-11-01" };
    const card = { ...hsbcCard, balanceP: P(40000), asOf: "2026-11-01", asOfTime: undefined };
    const r = runningBalances([axisBank, card], { out: [axisPaid, cardSide], in: [] });
    expect(r.moves.get(axisSavings.id)!.nowP).toBe(P(30000 - 25296)); // row 92 unchanged
    expect(r.moves.get(hsbcCard.id)!.nowP).toBe(P(40000 - 25300)); // the card credit as stated; no second 25,300 created
    expect(r.unplaced).toContainEqual(expect.objectContaining({ row: 92, why: "pair_candidate", note: expect.stringContaining("differs by +₹4") }));
    expect(r.unplaced).toContainEqual(expect.objectContaining({ row: 92, why: "card_unknown" }));
  });
  it("O: cashback and refunds reduce card dues, never bank cash; unlinked refunds stay visible, cashback isn't flagged", () => {
    const card = { ...hsbcCard, asOf: "2026-10-01", asOfTime: undefined };
    const bank = { ...hsbcBank, asOf: "2026-10-01" };
    const r = runningBalances([bank, card], { out: [], in: CARD_CREDITS });
    expect(r.moves.get(hsbcCard.id)!.nowP).toBe(P(72025.84 - 1243 - 265 - 1188 - 209));
    expect(r.moves.get(hsbcBank.id)!.nowP).toBe(bank.balanceP);
    expect(r.unplaced.filter((u) => u.why === "refund_unlinked").map((u) => u.row)).toEqual([95, 96, 97]);
  });
  it("O: card matching failing never falls back to the bank", () => {
    const r = runningBalances([hsbcBank], { out: [], in: [{ ...inc(98, "2026-11-18", 500, "HSBC Credit ·4417"), type: "refund", linked: true }] });
    expect(r.moves.get(hsbcBank.id)!.nowP).toBe(hsbcBank.balanceP);
    expect(r.unplaced).toContainEqual(expect.objectContaining({ row: 98, why: "receiving_unknown" }));
  });
});

describe("your answer settles a same-day movement (owner, 19 Nov: 'After 72,000, I paid 19,000 of the bill')", () => {
  const said = (after: boolean, asOf = "2026-11-19") => [{ key: "hsbccreditcard", asOf, sheet: "out" as const, row: 376, after, at: "2026-11-19T18:30:00Z" }];
  const purchases = [out(373, "2026-11-19", 832.65, "HSBC credit card xx4417", "Ownly"), out(374, "2026-11-19", 666.61, "HSBC credit card xx4417", "Zepto"), out(375, "2026-11-19", 212.1, "HSBC credit card xx4417", "Ownly")];
  it("'happened after' applies the payment once: dues ₹52,820.84; the unanswered purchases stay uncertain", () => {
    const { moves } = runningBalances([hsbcBank, hsbcCard], { out: [...purchases, BILL_376], in: [] }, said(true));
    const c = moves.get(hsbcCard.id)!;
    expect(c.nowP).toBe(P(52820.84));
    expect(c.billCount).toBe(1);
    expect(c.sameDay.map((d) => d.row)).toEqual([373, 374, 375]);
    expect(c.confirmed).toEqual([expect.objectContaining({ row: 376, after: true })]);
    expect(moves.get(hsbcBank.id)!.nowP).toBe(P(63879.94 - 19205)); // the bank side counted once, as before
  });
  it("'already included' leaves the snapshot as it is", () => {
    const { moves } = runningBalances([hsbcCard], { out: [BILL_376], in: [] }, said(false));
    expect(moves.get(hsbcCard.id)).toMatchObject({ nowP: P(72025.84), billCount: 0, sameDay: [] });
  });
  it("a newer card balance makes the answer moot (no replay)", () => {
    const newer = { ...hsbcCard, balanceP: P(53000), asOf: "2026-11-20", asOfTime: undefined };
    expect(runningBalances([newer], { out: [BILL_376], in: [] }, said(true)).moves.get(hsbcCard.id)!.nowP).toBe(P(53000));
  });
  it("typing or removing a balance keeps your answers", async () => {
    const { setBalance, removeAccount, EMPTY_ACCOUNTS } = await import("./accounts");
    const s = { ...EMPTY_ACCOUNTS, orderings: said(true) };
    expect(setBalance(s, { name: "Cash", kind: "cash", balanceP: 100, asOf: "2026-11-19", source: "manual" }).orderings).toEqual(said(true));
    expect(removeAccount(s, "x").orderings).toEqual(said(true));
  });
  it("a save that doesn't send answers (e.g. a statement upload) keeps the stored ones", async () => {
    const { handleAccounts } = await import("./server/budgetHandlers");
    const { MemoryKV, Store } = await import("./server/store");
    const store = new Store(new MemoryKV());
    const owner = async () => ({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }) as never;
    const put = (body: unknown) => handleAccounts(new Request("https://app.example.test/api/accounts", { method: "PUT", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify(body) }), { kvUrl: "", kvToken: "", sessionSecret: "s" } as never, owner, store);
    expect((await put({ accounts: [], orderings: said(true) })).status).toBe(200);
    expect((await put({ accounts: [{ ...axisSavings }] })).status).toBe(200);
    expect((await store.accounts())!.orderings).toEqual(said(true));
  });
});

describe("typed balance vs a newer sheet balance under another name (owner, 23 Nov)", () => {
  const typed = { version: 1 as const, updatedAt: "", accounts: [hsbcBank, axisCard], orderings: [{ key: "hsbcbankaccount", asOf: "2026-11-17", sheet: "out" as const, row: 362, after: false, at: "" }] };
  const sheetSavings: Account = { id: "sheet-hsbc-savings", name: "HSBC Savings", kind: "bank", balanceP: P(6046.53), asOf: "2026-11-23", asOfTime: "08:31", asOfTimeKind: "effective", last4: "0091", source: "sheet" };
  it("suggests the typed 'HSBC bank account' looks like the sheet's 'HSBC Savings'; never other banks, types or older sheet rows", async () => {
    const { typedLookalikes } = await import("./accounts");
    expect(typedLookalikes(typed, [sheetSavings]).map((x) => [x.typed.name, x.sheet.name])).toEqual([["HSBC bank account", "HSBC Savings"]]);
    expect(typedLookalikes(typed, [{ ...sheetSavings, asOf: "2026-11-10" }])).toEqual([]);
    expect(typedLookalikes(typed, [{ ...sheetSavings, name: "Axis Savings" }])).toEqual([]);
    expect(typedLookalikes(typed, [{ ...sheetSavings, kind: "credit", name: "HSBC credit card" }])).toEqual([]);
    expect(typedLookalikes({ ...typed, accounts: [{ ...hsbcBank, last4: "1111" }] }, [sheetSavings])).toEqual([]);
  });
  it("while both exist, HSBC UPI payments are ambiguous and the headline double counts; removing the typed one fixes both", async () => {
    const { removeTyped } = await import("./accounts");
    const both = mergeSheetAccounts(typed, [sheetSavings])!;
    const pay = out(400, "2026-11-23", 100, "HSBC UPI", "Chai", { effTime: "09:00" });
    const before = runningBalances(both.accounts, { out: [pay], in: [] });
    expect(before.unplaced).toContainEqual(expect.objectContaining({ row: 400, why: "ambiguous" }));
    expect(accountsSummary(both, "2026-11-23").bankP).toBe(P(63879.94 + 6046.53));
    const after = mergeSheetAccounts(removeTyped(typed, hsbcBank.id), [sheetSavings])!;
    expect(after.orderings).toEqual([]); // its same-day answers go with it
    const r = runningBalances(after.accounts, { out: [pay], in: [] });
    expect(r.moves.get("sheet-hsbc-savings")!.nowP).toBe(P(6046.53 - 100));
    expect(accountsSummary(withRunning(after, r.moves), "2026-11-23").bankP).toBe(P(6046.53 - 100));
  });
});

describe("removeTyped keeps answers a same-name, same-date sheet balance still uses", () => {
  it("drops them only when no sheet balance shares the name and date", async () => {
    const { removeTyped } = await import("./accounts");
    const typed = { id: "t1", name: "HSBC bank account", kind: "bank", balanceP: 100, asOf: "2026-11-17", source: "typed" } as never;
    const ord = { key: "hsbcbankaccount", asOf: "2026-11-17", sheet: "out", row: 5, after: true, at: "x" } as never;
    const state = { accounts: [typed], orderings: [ord] } as never;
    expect(removeTyped(state, "t1").orderings).toEqual([]);
    const sheetTwin = { ...(typed as object), id: "s1", source: "sheet" } as never;
    expect(removeTyped(state, "t1", new Date(), [sheetTwin]).orderings).toHaveLength(1);
  });
});

describe("someone else paid: no balance moves and nothing is listed (owner data, 23 Dec)", () => {
  const T = (row: number, v: unknown[]) => ({ row, v });
  const notMine = "excluded - not mine";
  const raw = {
    fetchedAt: "2026-12-23T12:00:00Z",
    writesEnabled: false,
    transactions: [
      T(441, ["2026-11-29", 90.26, "Uber (Non AC Saver)", "local travel - cabs", "paid by Meera (not his account)", "", "", "N", "", 0, 0, 0, "not applicable", "UBER", `${notMine}; ride paid by Meera`]),
      T(700, ["2026-12-19", 325, "Swiggy (McDonald's)", "food & delivery", "Cash on delivery", "", "", "N", "", 0, 0, 0, "not applicable", "SWIGGY", `${notMine}; for Radhika Narayan, she paid directly`]),
      T(591, ["2026-12-06", 224.37, "Swiggy", "excluded (brother's)", "payment not shown (brother's order)", "", "", "", "", "", "", "", "", "", notMine]),
      T(599, ["2026-12-07", 513, "Amazon (for dad)", "personal care", "HSBC UPI", "", "", "N", "", 0, 0, 0, "not applicable", "", `${notMine}; for dad`]),
      T(708, ["2026-12-22", 167.83, "Uber Parcel", "other", "Uber Cash 56.55 + cash 111.28", "", "", "N", "", 0, 0, 0, "not applicable", "UBER", `${notMine}; user did not pay, Dec 23`]),
      T(709, ["2026-12-22", 50, "Uber Parcel", "other", "not paid by him", "", "", "N", "", 0, 0, 0, "not applicable", "UBER", notMine]),
      T(610, ["2026-12-10", 59.83, "Zepto", "quick commerce", "UPI (bank not shown)", "", "", "", "", "", "", "", "", "", ""]),
    ],
    income: { header: ["date", "amount (INR)", "from/source", "type", "account", "source email", "notes"], rows: [] },
    splits: [],
  } as unknown as RawSheet;
  const m = parseSheet(raw, { userName: "Vishu" });
  const cash: Account = { id: "cash", name: "Cash", kind: "cash", balanceP: P(200), asOf: "2026-11-20", source: "manual" };
  const bank: Account = { ...hsbcBank, asOf: "2026-11-20" };
  const r = runningBalances([bank, cash], m.ledger);
  it("a ride paid from someone else's account and a cash order the other person paid are left out of the ledger", () => {
    expect(m.ledger.out.map((e) => e.row).sort()).toEqual([591, 599, 610]);
    expect(r.moves.get("cash")!.nowP).toBe(P(200));
  });
  it("not-mine money that left my bank still moves it (for dad, paid from HSBC)", () => {
    expect(r.moves.get(bank.id)!.nowP).toBe(P(63879.94 - 513));
  });
  it("a not-mine row with no account is never listed; my own unknown-bank row still is", () => {
    expect(r.unplaced.map((u) => u.row)).toEqual([610]);
    expect(r.uncounted).toEqual({ count: 1, p: P(59.83) });
  });
});
