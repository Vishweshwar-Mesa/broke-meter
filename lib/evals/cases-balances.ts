/**
 * Eval cases: running balances (lib/accounts.ts + how lib/model.ts builds `ledger`). Same table shape as cases.ts.
 * Rules (docs/INSTINCT.md §13–14, lib/balances.test.ts fixtures A–O): bank cash and card dues stay separate; only
 * [time HH:MM transaction|order IST] is an effective time; same-day movements stay uncertain unless a Through-row
 * checkpoint, effective-vs-effective times or an owner answer settle them; a card bill payment needs the card ending
 * in the row's NAME; the same reference counts once; foreign amounts are never converted; ambiguous accounts are
 * never guessed; unlinked refunds stay flagged.
 */
import type { EvalCase } from "./cases";
import {
  accountsSummary,
  alertTime,
  cardPaid,
  effectiveTime,
  parseBalancesTab,
  refsIn,
  removeTyped,
  resolveAccount,
  runningBalances,
  typedLookalikes,
  withRunning,
  type Account,
  type AccountsState,
  type LedgerIn,
  type LedgerOut,
  type Ordering,
} from "../accounts";
import { mergeSheetAccounts } from "../accounts";
import { parseSheet } from "../model";
import type { RawSheet } from "../schema";

/* ------------------------------------------------------------------ fixtures */

const P = (r: number) => Math.round(r * 100);
const BANK: Account = { id: "hsbc-bank-account", name: "HSBC bank account", kind: "bank", balanceP: P(10000), asOf: "2026-11-17", source: "manual" };
const CARD: Account = { id: "hsbc-credit-card", name: "HSBC credit card", kind: "credit", balanceP: P(5000), asOf: "2026-11-17", last4: "4417", source: "sheet" };
/** Card snapshot with an EFFECTIVE time (19 Nov 14:41). */
const CARD_T: Account = { ...CARD, asOf: "2026-11-19", asOfTime: "14:41", asOfTimeKind: "effective" };
const AXIS: Account = { id: "axis-savings", name: "Axis Savings", kind: "bank", balanceP: P(2000), asOf: "2026-11-17", source: "manual" };
const AXC: Account = { id: "axis-credit-card-6214", name: "Axis credit card ·6214", kind: "credit", balanceP: P(700), asOf: "2026-11-17", source: "manual" };
const CASH: Account = { id: "cash", name: "Cash", kind: "cash", balanceP: P(500), asOf: "2026-11-17", source: "manual" };
const WALLET: Account = { id: "amazon-pay-wallet", name: "Amazon Pay wallet", kind: "wallet", balanceP: P(300), asOf: "2026-11-17", source: "manual" };
const HSBC2: Account = { ...BANK, id: "hsbc-salary", name: "HSBC salary account" };

// merchant (Transactions C) = the part of text before " | ", as model.ts builds it.
const out = (row: number, date: string | null, rupees: number, payment: string, text = "", o: Partial<LedgerOut> = {}): LedgerOut => ({ row, date, amountP: P(rupees), payment, merchant: text.split(" | ")[0], text, effTime: effectiveTime(text), alertTime: alertTime(text), refs: refsIn(text), ...o });
const inc = (row: number, date: string | null, rupees: number, account: string, text = "", o: Partial<LedgerIn> = {}): LedgerIn => ({ row, date, amountP: P(rupees), account, text, effTime: effectiveTime(text), refs: refsIn(text), ...o });
const run = (accts: Account[], outs: LedgerOut[], ins: LedgerIn[] = [], ord: Ordering[] = []) => runningBalances(accts, { out: outs, in: ins }, ord);
const nowP = (r: ReturnType<typeof run>, id: string) => r.moves.get(id)!.nowP;
const whys = (r: ReturnType<typeof run>, row: number, stream: "out" | "in" = "out") => r.unplaced.filter((u) => u.row === row && u.stream === stream).map((u) => u.why);
const state = (accounts: Account[], orderings?: Ordering[]): AccountsState => ({ version: 1, updatedAt: "", accounts, ...(orderings ? { orderings } : {}) });
const said = (key: string, asOf: string, row: number, after: boolean, sheet: "out" | "in" = "out"): Ordering => ({ key, asOf, sheet, row, after, at: "2026-11-19T18:30:00Z" });

/** Card bill payment on the card snapshot's date, alert time only (metadata). */
const BILL = out(376, "2026-11-19", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment) | [alert 16:32 IST] UPI ref 668918773918", { transfer: true });

const H = ["Account", "Type", "Balance", "As of", "Through row", "Source", "Last 4"];
const tab = (...rows: unknown[][]) => parseBalancesTab({ header: H, rows: rows.map((v, i) => ({ row: i + 2, v })) });

/* Ledger as model.ts builds it from a raw sheet (parsed once, lazily). */
const T = (row: number, v: unknown[]) => ({ row, v });
const pad = (v: unknown[]) => [...v, ...Array(15 - v.length).fill("")];
let sheetMemo: ReturnType<typeof parseSheet> | null = null;
const sheet = () =>
  (sheetMemo ??= parseSheet(
    {
      fetchedAt: "2026-11-19T12:00:00Z",
      writesEnabled: false,
      transactions: [
        T(2, ["2026-11-18", 1139, "Swiggy", "excluded (brother's)", "HSBC UPI", "", "", "", "", "", "", "", "", "", "excluded - not mine"]),
        T(3, pad(["2026-11-19", 19205, "CRED (HSBC4417 bill payment)", "transfers", "HSBC UPI", "", "[alert 16:32 IST] UPI ref 668918773918"])),
        T(4, pad(["2026-11-18", "USD 23.60", "Claude", "subscriptions", "HSBC credit card xx4417", "", ""])),
        T(5, pad(["2026-11-18", 250, "Zepto", "groceries", "HSBC UPI", "", "[time 21:39 transaction IST]"])),
      ],
      income: {
        header: ["date", "amount (INR)", "from/source", "type", "account", "source email", "notes", "matched recovery (Transactions row)"],
        rows: [
          { row: 2, v: ["2026-11-18", 0, "Nobody", "refund", "HSBC bank account", "", "", ""] },
          { row: 3, v: ["2026-11-18", 265, "Swiggy", "refund", "HSBC Credit ·4417", "", "", "5"] },
          { row: 4, v: ["2026-11-18", 120, "Uber", "refund", "HSBC Credit ·4417", "", "", ""] },
        ],
      },
      splits: [],
    } as unknown as RawSheet,
    { userName: "Vishu" },
  ));
const ledgerOut = (row: number) => sheet().ledger.out.find((e) => e.row === row);
const ledgerIn = (row: number) => sheet().ledger.in.find((e) => e.row === row);

/* Second sheet for the Income-stream foreign cases (parsed once, lazily). */
let sheet2Memo: ReturnType<typeof parseSheet> | null = null;
const sheet2 = () =>
  (sheet2Memo ??= parseSheet(
    {
      fetchedAt: "2026-11-19T12:00:00Z",
      writesEnabled: false,
      transactions: [],
      income: {
        header: ["date", "amount (INR)", "from/source", "type", "account", "source email", "notes", "matched recovery (Transactions row)"],
        rows: [
          { row: 2, v: ["2026-11-18", "USD 50.00", "Upwork", "freelance", "HSBC bank account", "", "", ""] },
          { row: 3, v: ["2026-11-18", "INR 500", "Mom", "pocket money", "HSBC bank account", "", "", ""] },
          { row: 4, v: ["2026-11-18", "50 EUR", "Stripe", "freelance", "HSBC bank account", "", "", ""] },
        ],
      },
      splits: [],
    } as unknown as RawSheet,
    { userName: "Vishu" },
  ));
const SELF = (row: number, rupees: number, payment: string, merchant: string, ref = "") => out(row, "2026-11-18", rupees, payment, ref ? `${merchant} | UPI ref ${ref}` : merchant, { transfer: true });

/* ------------------------------------------------------------------ cases */

export const BALANCES_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Date vs snapshot (critical: wrong running figure) */
  { point: "Running: date vs snapshot", kind: "deep valid", input: "HSBC bank ₹10,000 as of 17 Nov; HSBC UPI ₹250 on 18 Nov", expected: "Running ₹9,750, 1 payment out", assertion: "A movement dated after the snapshot is applied once", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [out(10, "2026-11-18", 250, "HSBC UPI", "Zepto")]); return nowP(r, BANK.id) === P(9750) && r.moves.get(BANK.id)!.outCount === 1; } },
  { point: "Running: date vs snapshot", kind: "deep invalid", input: "HSBC UPI ₹250 dated 16 Nov, snapshot 17 Nov", expected: "Running stays ₹10,000; not listed as unplaced", assertion: "A movement dated before the snapshot is already inside it", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [out(10, "2026-11-16", 250, "HSBC UPI", "Zepto")]); return nowP(r, BANK.id) === P(10000) && r.unplaced.length === 0; } },
  { point: "Running: date vs snapshot", kind: "boundary high", input: "HSBC UPI ₹250 on 17 Nov (snapshot's own date, no times)", expected: "Running ₹10,000; same-day uncertainty −₹250", assertion: "Unproven same-day order is shown as uncertain, never silently in or out", severity: "critical", assert: "hard",
    run: () => { const m = run([BANK], [out(10, "2026-11-17", 250, "HSBC UPI", "Zepto")]).moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDayP === -P(250) && m.sameDay.map((s) => s.row).join() === "10"; } },
  { point: "Running: date vs snapshot", kind: "boundary low", input: "Row 999 (appended late) dated 16 Nov; snapshot 17 Nov", expected: "Not applied", assertion: "A row's position never makes an older event new", severity: "critical", assert: "hard",
    run: () => nowP(run([BANK], [out(999, "2026-11-16", 250, "HSBC UPI", "Zepto")]), BANK.id) === P(10000) },
  { point: "Running: date vs snapshot", kind: "garbage", input: "HSBC UPI ₹250 with no date", expected: "Not applied; listed as no_date", assertion: "An undated movement can't be placed before/after; never guessed", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [out(10, null, 250, "HSBC UPI", "Zepto")]); return nowP(r, BANK.id) === P(10000) && whys(r, 10).join() === "no_date"; } },

  /* ---------------------------------------------------------------- Bank cash vs card dues */
  { point: "Bank vs card", kind: "deep valid", input: "'HSBC credit card xx4417' ₹1,000 on 18 Nov; bank ₹10,000, card dues ₹5,000", expected: "Card dues ₹6,000; bank ₹10,000", assertion: "A card charge raises dues and never touches bank cash", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 1000, "HSBC credit card xx4417", "Myntra")]); return nowP(r, CARD.id) === P(6000) && nowP(r, BANK.id) === P(10000); } },
  { point: "Bank vs card", kind: "deep invalid", input: "'HSBC Credit ·4417' (the app's own card label) ₹300", expected: "Card dues ₹5,300; HSBC bank unchanged", assertion: "The card label resolves to the card, never to the same-bank account", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 300, "HSBC Credit ·4417", "Zepto")]); return nowP(r, CARD.id) === P(5300) && nowP(r, BANK.id) === P(10000); } },
  { point: "Bank vs card", kind: "boundary high", input: "Card charge ₹100 on the card snapshot's date, no times", expected: "Dues stay ₹5,000; same-day +₹100 shown", assertion: "Same-day card charge is uncertainty with dues sign (+)", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD], [out(10, "2026-11-17", 100, "HSBC credit card xx4417", "Zepto")]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDayP === P(100); } },
  { point: "Bank vs card", kind: "boundary low", input: "Bill payment ₹5,000 = full dues", expected: "Dues ₹0 (not negative), bank ₹5,000", assertion: "Paying the whole bill clears dues exactly", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 5000, "HSBC UPI", "CRED (HSBC4417 bill payment)", { transfer: true })]); return nowP(r, CARD.id) === 0 && nowP(r, BANK.id) === P(5000); } },
  { point: "Bank vs card", kind: "garbage", input: "'HSBC credit card xx1111' (ending matches no account)", expected: "Listed no_account; neither bank nor card changes", assertion: "A card ending that matches nothing is never put on another card or the bank", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 400, "HSBC credit card xx1111", "Zepto")]); return nowP(r, CARD.id) === P(5000) && nowP(r, BANK.id) === P(10000) && whys(r, 10).join() === "no_account"; } },

  /* ---------------------------------------------------------------- Effective time vs alert time */
  { point: "Effective time", kind: "deep valid", input: "'[time 21:39 transaction IST]'", expected: "21:39", assertion: "The transaction time tag is an effective time", severity: "high", assert: "hard",
    run: () => effectiveTime("Zepto [time 21:39 transaction IST]") === "21:39" },
  { point: "Effective time", kind: "deep invalid", input: "'[alert 16:32 IST]'", expected: "Effective null; alert time 16:32 kept as metadata", assertion: "Alert/email times never order events", severity: "critical", assert: "hard",
    run: () => effectiveTime("[alert 16:32 IST] CRED") === null && alertTime("[alert 16:32 IST] CRED") === "16:32" },
  { point: "Effective time", kind: "boundary high", input: "'[time 23:59 order IST]' and '[time 24:00 transaction IST]'", expected: "23:59; 24:00 refused", assertion: "Order time counts; an impossible hour is not a time", severity: "high", assert: "hard",
    run: () => effectiveTime("[time 23:59 order IST]") === "23:59" && effectiveTime("[time 24:00 transaction IST]") === null },
  { point: "Effective time", kind: "garbage", input: "'[time 21:39 IST]' (no transaction/order), 'paid at 21:39', undefined", expected: "null each", assertion: "Untyped or free-text times are not effective times", severity: "high", assert: "hard",
    run: () => effectiveTime("[time 21:39 IST]") === null && effectiveTime("paid at 21:39") === null && effectiveTime(undefined as unknown as string) === null },

  /* ---------------------------------------------------------------- Same-day order from times */
  { point: "Same-day order (times)", kind: "deep valid", input: "Card snapshot 19 Nov 14:41 (effective); charge ₹100 '[time 16:32 transaction IST]'", expected: "Dues ₹5,100", assertion: "Effective payment time after an effective snapshot time = applied", severity: "critical", assert: "hard",
    run: () => nowP(run([CARD_T], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [time 16:32 transaction IST]")]), CARD.id) === P(5100) },
  { point: "Same-day order (times)", kind: "deep invalid", input: "Snapshot time 14:41 from an alert (metadata); charge at 16:32 (effective)", expected: "Dues ₹5,000; row shown as same-day", assertion: "A metadata snapshot time can't order events, even against an effective payment time", severity: "critical", assert: "hard",
    run: () => { const m = run([{ ...CARD_T, asOfTimeKind: "metadata" }], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [time 16:32 transaction IST]")]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.length === 1; } },
  { point: "Same-day order (times)", kind: "boundary high", input: "Effective snapshot 14:41; charge at 14:42", expected: "Dues ₹5,100", assertion: "One minute after is proven after", severity: "critical", assert: "hard",
    run: () => nowP(run([CARD_T], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [time 14:42 transaction IST]")]), CARD.id) === P(5100) },
  { point: "Same-day order (times)", kind: "boundary low", input: "Effective snapshot 14:41; charge at 14:40", expected: "Dues ₹5,000; nothing same-day", assertion: "Proven earlier = already included", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [time 14:40 transaction IST]")]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.length === 0; } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: timing() uses `e.effTime > a.asOfTime ? "after" : "before"`, so an equal minute is silently treated
  // as already included. Same HH:MM doesn't prove the order; the rule says unproven order stays same-day uncertainty.
  { point: "Same-day order (times)", kind: "boundary high", input: "Effective snapshot 14:41; charge also at 14:41", expected: "Dues ₹5,000 and the row listed as same-day uncertainty", assertion: "Equal minutes don't prove order: never silently in or out", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [time 14:41 transaction IST]")]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.map((s) => s.row).join() === "10"; } },
  { point: "Same-day order (times)", kind: "garbage", input: "Effective snapshot; row has only '[alert 16:32 IST]'", expected: "Same-day uncertainty, dues ₹5,000", assertion: "An alert time on the row is not evidence of order", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [out(10, "2026-11-19", 100, "HSBC credit card xx4417", "Zepto | [alert 16:32 IST]")]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDayP === P(100); } },

  /* ---------------------------------------------------------------- Through-row checkpoints */
  { point: "Checkpoint", kind: "deep valid", input: "Bank snapshot 17 Nov through row 50; same-day row 40 ₹250", expected: "Not applied, not same-day", assertion: "A row at or before the checkpoint is explicitly inside the snapshot", severity: "critical", assert: "hard",
    run: () => { const m = run([{ ...BANK, throughRow: 50 }], [out(40, "2026-11-17", 250, "HSBC UPI")]).moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDay.length === 0; } },
  { point: "Checkpoint", kind: "boundary high", input: "Through row 50; same-day row 51, no times", expected: "Same-day uncertainty, not applied", assertion: "Past the checkpoint on the same date, order is still unproven", severity: "critical", assert: "hard",
    run: () => { const m = run([{ ...BANK, throughRow: 50 }], [out(51, "2026-11-17", 250, "HSBC UPI")]).moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDay.length === 1; } },
  { point: "Checkpoint", kind: "deep invalid", input: "Transactions through row 50; same-day INCOME row 40 ₹100", expected: "Income row stays same-day uncertain", assertion: "Each tab has its own checkpoint: a Transactions row number says nothing about Income rows", severity: "critical", assert: "hard",
    run: () => { const m = run([{ ...BANK, throughRow: 50 }], [], [inc(40, "2026-11-17", 100, "HSBC bank account")]).moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDay.map((s) => `${s.stream}${s.row}`).join() === "in40"; } },
  { point: "Checkpoint", kind: "deep valid", input: "Income through row 40; same-day Income row 40 ₹100", expected: "Already included", assertion: "throughIncomeRow settles the Income stream", severity: "critical", assert: "hard",
    run: () => { const m = run([{ ...BANK, throughIncomeRow: 40 }], [], [inc(40, "2026-11-17", 100, "HSBC bank account")]).moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDay.length === 0; } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: timing() checks the date before the checkpoint, so a row the Balances tab says is already inside
  // the balance (row ≤ Through row) but dated after As of is applied again. INSTINCT §14: "The app only applies rows
  // after it". The contradiction should not be silently double-counted.
  { point: "Checkpoint", kind: "garbage", input: "Snapshot 17 Nov through row 50; row 45 dated 18 Nov ₹250 (contradictory)", expected: "Not applied again (₹10,000)", assertion: "Money the checkpoint says is already in the balance is never counted twice (INSTINCT §14: Through row = the last row whose money is already inside the Balance; the app only applies rows after it)", severity: "critical", assert: "hard",
    run: () => nowP(run([{ ...BANK, throughRow: 50 }], [out(45, "2026-11-18", 250, "HSBC UPI")]), BANK.id) === P(10000) },

  /* ---------------------------------------------------------------- Owner's same-day answer */
  { point: "Owner ordering", kind: "deep valid", input: "Owner: bill row 376 happened after the 19 Nov card balance", expected: "Dues ₹4,000, bill counted once, confirmed after=true", assertion: "Your answer settles the same-day order", severity: "critical", assert: "hard",
    run: () => { const m = run([BANK, CARD_T], [BILL], [], [said("hsbccreditcard", "2026-11-19", 376, true)]).moves.get(CARD.id)!; return m.nowP === P(4000) && m.billCount === 1 && m.confirmed.length === 1 && m.confirmed[0]!.after; } },
  { point: "Owner ordering", kind: "deep invalid", input: "Owner: row 376 was already included", expected: "Dues ₹5,000; nothing same-day", assertion: "'Already included' leaves the snapshot as it is", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [BILL], [], [said("hsbccreditcard", "2026-11-19", 376, false)]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.length === 0 && m.billCount === 0; } },
  { point: "Owner ordering", kind: "boundary low", input: "Answer was for the 18 Nov balance; card balance is now 19 Nov", expected: "Row 376 back to same-day uncertainty", assertion: "An answer is tied to one balance date; a different balance makes it moot", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [BILL], [], [said("hsbccreditcard", "2026-11-18", 376, true)]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.map((s) => s.row).join() === "376"; } },
  { point: "Owner ordering", kind: "garbage", input: "Answer keyed to the bank account, not the card", expected: "Card row stays same-day uncertain", assertion: "An answer for another account is never borrowed", severity: "critical", assert: "hard",
    run: () => { const m = run([CARD_T], [BILL], [], [said("hsbcbankaccount", "2026-11-19", 376, true)]).moves.get(CARD.id)!; return m.nowP === P(5000) && m.sameDay.length === 1; } },

  /* ---------------------------------------------------------------- Card bill payments */
  { point: "Card bill payment", kind: "deep valid", input: "'CRED (HSBC4417 bill payment)' ₹1,000, HSBC UPI, transfer, 18 Nov", expected: "Bank ₹9,000; HSBC card dues ₹4,000", assertion: "Both legs, each on its own account, once", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment) | UPI ref 668918773918", { transfer: true })]); return nowP(r, BANK.id) === P(9000) && nowP(r, CARD.id) === P(4000) && r.moves.get(CARD.id)!.billCount === 1; } },
  { point: "Card bill payment", kind: "deep invalid", input: "'CRED (credit card bill payment)' with no card ending; only HSBC card exists", expected: "Bank ₹9,000; card ₹5,000; card_unknown", assertion: "The target card is never inferred from the paying bank or CRED", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (credit card bill payment)", { transfer: true })]); return nowP(r, BANK.id) === P(9000) && nowP(r, CARD.id) === P(5000) && whys(r, 10).includes("card_unknown"); } },
  { point: "Card bill payment", kind: "deep valid", input: "HSBC UPI pays 'Axis My Zone card xx6214 bill payment' ₹700", expected: "HSBC bank ₹9,300; Axis card ₹0; Axis Savings ₹2,000", assertion: "Cross-bank: the card named in the row is lowered, the payer's bank account is debited", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS, AXC], [out(10, "2026-11-18", 700, "HSBC UPI", "Axis My Zone card xx6214 bill payment", { transfer: true })]); return nowP(r, BANK.id) === P(9300) && nowP(r, AXC.id) === 0 && nowP(r, AXIS.id) === P(2000); } },
  { point: "Card bill payment", kind: "garbage", input: "Merchant 'CRED (credit card bill payment)', notes mention HSBC4417", expected: "cardPaid = 'unknown'", assertion: "Notes only suggest a candidate; the target must be in the row's name", severity: "critical", assert: "hard",
    run: () => cardPaid([BANK, CARD], out(10, "2026-11-18", 1000, "Axis UPI", "CRED (credit card bill payment) | statement shows HSBC4417 credit", { transfer: true })) === "unknown" },
  { point: "Card bill payment", kind: "boundary low", input: "'CRED (HSBC4417 bill payment)' NOT marked as a transfer", expected: "cardPaid null; card dues unchanged; bank debited", assertion: "Only transfer rows are settlements", severity: "high", assert: "hard",
    run: () => { const e = out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment)"); const r = run([BANK, CARD], [e]); return cardPaid([BANK, CARD], e) === null && nowP(r, CARD.id) === P(5000) && nowP(r, BANK.id) === P(9000); } },
  { point: "Card bill payment", kind: "garbage", input: "Two credit cards both ending 4417; 'HSBC4417 bill payment'", expected: "'unknown' (no card lowered)", assertion: "Two candidates = ambiguous, never pick one", severity: "critical", assert: "hard",
    run: () => cardPaid([CARD, { ...CARD, id: "other-4417", name: "Other credit card" }], out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment)", { transfer: true })) === "unknown" },

  /* ---------------------------------------------------------------- Dedupe by reference */
  { point: "Dedupe refs", kind: "deep valid", input: "'UPI ref 668918773918', 'UTR: ABCD12345678', 'CRED order GG52VNJNDRL'", expected: "ref:668918773918, ref:abcd12345678, order:gg52vnjndrl", assertion: "Stable references are read and lower-cased", severity: "high", assert: "hard",
    run: () => refsIn("UPI ref 668918773918").join() === "ref:668918773918" && refsIn("UTR: ABCD12345678").join() === "ref:abcd12345678" && refsIn("CRED order GG52VNJNDRL").join() === "order:gg52vnjndrl" },
  { point: "Dedupe refs", kind: "deep valid", input: "Two ₹215 rows, same UPI ref; a third ₹215 with a different ref", expected: "Bank −₹430; second row flagged duplicate_ref", assertion: "Repeated confirmations count once; distinct same-amount payments stay distinct", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [out(10, "2026-11-18", 215, "HSBC UPI", "Meera | UPI ref 226213033620"), out(11, "2026-11-18", 215, "HSBC UPI", "Meera (screenshot) | UPI ref 226213033620"), out(12, "2026-11-18", 215, "HSBC UPI", "Meera | UPI ref 999999999999")]); return nowP(r, BANK.id) === P(10000 - 430) && whys(r, 11).join() === "duplicate_ref"; } },
  { point: "Dedupe refs", kind: "deep valid", input: "Bill payment row + Income row to the card with the same UPI ref", expected: "Card dues ₹4,000 (once); Income row duplicate_ref", assertion: "The same event from two tabs counts once on the card", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment) | UPI ref 668918773918", { transfer: true })], [inc(91, "2026-11-18", 1000, "HSBC credit card xx4417", "CRED payment credited, UPI ref 668918773918")]); return nowP(r, CARD.id) === P(4000) && r.moves.get(CARD.id)!.inCount === 0 && whys(r, 91, "in").join() === "duplicate_ref"; } },
  { point: "Dedupe refs", kind: "deep invalid", input: "₹500 out and a ₹500 refund in on the same bank carrying the same UPI ref", expected: "Bank back to ₹10,000 (both counted)", assertion: "Dedupe is per direction: money out and back in are two events", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [out(10, "2026-11-18", 500, "HSBC UPI", "Myntra | UPI ref 555566667777")], [inc(20, "2026-11-19", 500, "HSBC bank account", "Myntra refund, UPI ref 555566667777", { type: "refund", linked: true })]); return nowP(r, BANK.id) === P(10000) && r.unplaced.length === 0; } },
  { point: "Dedupe refs", kind: "boundary low", input: "'RRN 1234567' (7 chars) vs 'RRN 12345678' (8)", expected: "[] vs ref:12345678", assertion: "Short numbers are not stable references", severity: "high", assert: "hard",
    run: () => refsIn("RRN 1234567").length === 0 && refsIn("RRN 12345678").join() === "ref:12345678" },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: refsIn's order pattern needs no digit, so "order confirmation email" yields "order:confirmation"
  // and every row carrying that phrase dedupes against the first: money never counted.
  { point: "Dedupe refs", kind: "garbage", input: "Two Zepto rows ₹300 and ₹450, both noted 'order confirmation email'", expected: "Bank −₹750 (both counted)", assertion: "Ordinary words are not references; distinct payments are never merged", severity: "critical", assert: "hard",
    run: () => nowP(run([BANK], [out(10, "2026-11-18", 300, "HSBC UPI", "Zepto | order confirmation email"), out(11, "2026-11-18", 450, "HSBC UPI", "Zepto | order confirmation email")]), BANK.id) === P(9250) },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: the ref pattern matches inside words ("refurbished" → "ref:urbished").
  { point: "Dedupe refs", kind: "garbage", input: "'Amazon refurbished charger', 'Swiggy order delivered'", expected: "No references", assertion: "A word starting with 'ref' or following 'order' is not an id", severity: "high", assert: "hard",
    run: () => refsIn("Amazon refurbished charger").length === 0 && refsIn("Swiggy order delivered").length === 0 },

  /* ---------------------------------------------------------------- Foreign amounts */
  { point: "Foreign", kind: "deep valid", input: "Card row flagged foreign (USD), amount given as ₹2,222 by mistake", expected: "Dues ₹5,000; listed 'foreign' with ₹0", assertion: "Foreign amounts are never converted or applied", severity: "critical", assert: "hard",
    run: () => { const r = run([CARD], [out(10, "2026-11-18", 2222, "HSBC credit card xx4417", "Claude", { foreign: true })]); return nowP(r, CARD.id) === P(5000) && r.unplaced.length === 1 && r.unplaced[0]!.why === "foreign" && r.unplaced[0]!.amountP === 0; } },
  { point: "Foreign", kind: "deep valid", input: "Sheet amount cell 'USD 23.60'", expected: "Ledger row foreign=true, amount ₹0", assertion: "model.ts keeps foreign text out of rupee arithmetic", severity: "critical", assert: "hard",
    run: () => { const e = ledgerOut(4); return !!e && e.foreign === true && e.amountP === 0; } },
  // Rule changed by the owner (25 Nov, currencies): a foreign balance is an account in that currency, never rupees.
  { point: "Foreign", kind: "garbage", input: "Balances tab row 'USD 500'", expected: "A USD account holding $500 (50000 cents), not ₹500", assertion: "A foreign balance keeps its currency and is never read as rupees", severity: "critical", assert: "hard",
    run: () => { const a = tab(["Travel card", "bank", "USD 500", "2026-11-20", "", "", ""]); return a.length === 1 && a[0]!.currency === "USD" && a[0]!.balanceP === 50000; } },

  /* ---------------------------------------------------------------- Account resolution */
  { point: "Account resolution", kind: "deep valid", input: "'HSBC Debit Card XX1234' with one HSBC bank account (no last 4)", expected: "HSBC bank account", assertion: "Debit card draws from that bank's account", severity: "high", assert: "hard",
    run: () => { const r = resolveAccount([BANK, CARD], "HSBC Debit Card XX1234"); return "account" in r && r.account.id === BANK.id; } },
  { point: "Account resolution", kind: "garbage", input: "'HSBC UPI' with two HSBC bank accounts", expected: "ambiguous; counted in 'not counted' (₹100)", assertion: "Two candidates are never guessed between", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, HSBC2], [out(10, "2026-11-18", 100, "HSBC UPI")]); return whys(r, 10).join() === "ambiguous" && r.uncounted.count === 1 && r.uncounted.p === P(100) && nowP(r, BANK.id) === P(10000) && nowP(r, HSBC2.id) === P(10000); } },
  { point: "Account resolution", kind: "deep invalid", input: "'Cash' with no cash balance", expected: "no_cash_baseline", assertion: "Cash spend without a cash baseline isn't put on a bank", severity: "high", assert: "hard",
    run: () => { const r = run([BANK], [out(10, "2026-11-18", 100, "Cash")]); return whys(r, 10).join() === "no_cash_baseline" && nowP(r, BANK.id) === P(10000); } },
  { point: "Account resolution", kind: "boundary high", input: "'Paid in cash' with two cash accounts", expected: "ambiguous", assertion: "More than one cash pot is never guessed", severity: "high", assert: "hard",
    run: () => { const r = resolveAccount([CASH, { ...CASH, id: "cash-2", name: "Cash at home" }], "Paid in cash"); return "why" in r && r.why === "ambiguous"; } },
  { point: "Account resolution", kind: "garbage", input: "'unknown (no bank alert email)', '', 'Amazon Pay UPI'", expected: "no_account each", assertion: "Unknown or unnamed sources are not guessed (wallet needs its exact name)", severity: "high", assert: "hard",
    run: () => ["unknown (no bank alert email)", "", "Amazon Pay UPI"].every((t) => { const r = resolveAccount([BANK, WALLET], t); return "why" in r && r.why === "no_account"; }) },
  { point: "Account resolution", kind: "garbage", input: "'HSBC Visa credit card' (no ending) with two HSBC cards", expected: "ambiguous", assertion: "Two cards at one bank need the ending", severity: "high", assert: "hard",
    run: () => { const r = resolveAccount([CARD, { ...CARD, id: "hsbc-card-2", name: "HSBC premier card", last4: "9999" }], "HSBC Visa credit card"); return "why" in r && r.why === "ambiguous"; } },

  /* ---------------------------------------------------------------- Income, refunds, reversals */
  { point: "Income & refunds", kind: "deep valid", input: "Unlinked refund ₹265 to 'HSBC Credit ·4417'", expected: "Dues ₹4,735; bank unchanged; flagged refund_unlinked", assertion: "A card refund lowers dues and stays visibly unlinked", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [], [inc(95, "2026-11-18", 265, "HSBC Credit ·4417", "Swiggy", { type: "refund", linked: false })]); return nowP(r, CARD.id) === P(4735) && nowP(r, BANK.id) === P(10000) && whys(r, 95, "in").join() === "refund_unlinked"; } },
  { point: "Income & refunds", kind: "deep invalid", input: "Linked refund; cashback (unlinked)", expected: "Neither flagged refund_unlinked", assertion: "Linked refunds and cashback aren't unlinked purchase refunds", severity: "high", assert: "hard",
    run: () => run([CARD], [], [inc(95, "2026-11-18", 265, "HSBC Credit ·4417", "Swiggy", { type: "refund", linked: true }), inc(94, "2026-11-18", 100, "HSBC Credit ·4417", "cashback", { type: "cashback", linked: false })]).unplaced.length === 0 },
  { point: "Income & refunds", kind: "boundary low", input: "+₹500 payback then −₹500 reversal to the bank", expected: "Bank ₹10,000", assertion: "Income keeps its sign; a reversal reduces the account", severity: "critical", assert: "hard",
    run: () => nowP(run([BANK], [], [inc(50, "2026-11-18", 500, "HSBC bank account"), inc(51, "2026-11-18", -500, "HSBC bank account", "payback reversal")]), BANK.id) === P(10000) },
  { point: "Income & refunds", kind: "garbage", input: "Repayment ₹1,508.09 with blank receiving account (only one bank exists)", expected: "Not applied; receiving_unknown", assertion: "The single bank is never assumed to be the receiver", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [], [inc(61, "2026-11-19", 1508.09, "", "Leela repayment")]); return nowP(r, BANK.id) === P(10000) && whys(r, 61, "in").join() === "receiving_unknown"; } },
  { point: "Income & refunds", kind: "deep invalid", input: "Refund to 'HSBC Credit ·4417' when no card account exists", expected: "Bank unchanged; receiving_unknown", assertion: "Card matching failing never falls back to the bank", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK], [], [inc(98, "2026-11-18", 500, "HSBC Credit ·4417", "", { type: "refund", linked: true })]); return nowP(r, BANK.id) === P(10000) && whys(r, 98, "in").join() === "receiving_unknown"; } },
  { point: "Income & refunds", kind: "boundary high", input: "Bill ₹1,000 on 18 Nov; card credit ₹1,000 on 21 Nov (3 days), no shared ref", expected: "Both applied (dues ₹3,000); Income row flagged possible_duplicate", assertion: "Near-matches are flagged, never merged", severity: "high", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 1000, "HSBC UPI", "CRED (HSBC4417 bill payment)", { transfer: true })], [inc(92, "2026-11-21", 1000, "HSBC credit card xx4417", "credit")]); return nowP(r, CARD.id) === P(3000) && whys(r, 92, "in").join() === "possible_duplicate"; } },

  /* ---------------------------------------------------------------- Card-side-only settlements and candidate pairs */
  { point: "Settlement pairs", kind: "deep valid", input: "Card-side-only 'HSBC card xx4417 bill payment' ₹660, paying bank unknown", expected: "Dues ₹4,340; bank unchanged; source_unknown", assertion: "The card leg stands; the paying bank is flagged, never guessed", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS, CARD], [out(393, "2026-11-18", 660, "unknown (paying bank not shown; BBPS card credit)", "HSBC card xx4417 bill payment | BBPS PMT", { transfer: true })]); return nowP(r, CARD.id) === P(4340) && nowP(r, BANK.id) === P(10000) && nowP(r, AXIS.id) === P(2000) && whys(r, 393).join() === "source_unknown"; } },
  { point: "Settlement pairs", kind: "garbage", input: "Axis-paid ₹25,296 (no card named) and card-side ₹25,300 same day", expected: "Pair candidate 'differs by +₹4'; each applied as stated", assertion: "Candidate pairs are listed, never matched", severity: "high", assert: "hard",
    run: () => {
      const r = run([{ ...AXIS, balanceP: P(30000), asOf: "2026-11-01" }, { ...CARD, balanceP: P(40000), asOf: "2026-11-01" }], [out(92, "2026-11-07", 25296, "Axis UPI", "CRED (credit card bill payment)", { transfer: true }), out(500, "2026-11-07", 25300, "unknown (paying bank not shown)", "HSBC card xx4417 bill payment | BBPS", { transfer: true })]);
      return nowP(r, AXIS.id) === P(30000 - 25296) && nowP(r, CARD.id) === P(40000 - 25300) && r.unplaced.some((u) => u.row === 92 && u.why === "pair_candidate" && (u.note ?? "").includes("differs by +₹4"));
    } },
  { point: "Settlement pairs", kind: "boundary high", input: "Same pair 3 days apart", expected: "Still a candidate", assertion: "Window is inclusive at 3 days", severity: "low", assert: "hard",
    run: () => whys(run([{ ...AXIS, asOf: "2026-11-01" }, { ...CARD, asOf: "2026-11-01" }], [out(92, "2026-11-07", 100, "Axis UPI", "CRED (credit card bill payment)", { transfer: true }), out(500, "2026-11-10", 100, "unknown", "HSBC card xx4417 bill payment", { transfer: true })]), 92).includes("pair_candidate") },

  /* ---------------------------------------------------------------- Summary totals */
  { point: "Summary", kind: "deep valid", input: "Bank ₹10,000, wallet ₹300, cash ₹500, card dues ₹5,000", expected: "Bank ₹10,300; cash ₹500; dues ₹5,000; net ₹5,800", assertion: "Headline = bank + wallets; cash and dues apart; net is secondary", severity: "critical", assert: "hard",
    run: () => { const s = accountsSummary(state([BANK, WALLET, CASH, CARD]), "2026-11-17"); return s.bankP === P(10300) && s.cashP === P(500) && s.duesP === P(5000) && s.netP === P(5800); } },
  { point: "Summary", kind: "deep valid", input: "Running moves applied via withRunning (bank −₹250, card +₹1,000)", expected: "Bank ₹9,750; dues ₹6,000", assertion: "Totals use the running figures, not the snapshots", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [out(10, "2026-11-18", 250, "HSBC UPI"), out(11, "2026-11-18", 1000, "HSBC credit card xx4417")]); const s = accountsSummary(withRunning(state([BANK, CARD]), r.moves), "2026-11-18"); return s.bankP === P(9750) && s.duesP === P(6000); } },
  { point: "Summary", kind: "boundary high", input: "Balance 31 days old vs 30 days old", expected: "31 stale, 30 not", assertion: "Stale threshold is >30 days", severity: "low", assert: "hard",
    run: () => { const s = accountsSummary(state([{ ...BANK, asOf: "2026-10-17" }, { ...AXIS, asOf: "2026-10-18" }]), "2026-11-17"); return s.staleCount === 1 && s.accounts.find((a) => a.id === BANK.id)!.stale; } },
  { point: "Summary", kind: "garbage", input: "No accounts state (null)", expected: "All totals ₹0, oldest null; withRunning(null) = null", assertion: "Nothing typed = nothing invented", severity: "high", assert: "hard",
    run: () => { const s = accountsSummary(null, "2026-11-17"); return s.bankP === 0 && s.duesP === 0 && s.netP === 0 && s.oldestAsOf === null && withRunning(null, new Map()) === null; } },

  /* ---------------------------------------------------------------- Typed lookalikes / removeTyped */
  { point: "Typed lookalikes", kind: "deep valid", input: "Typed 'HSBC bank account' 17 Nov vs sheet 'HSBC Savings' 23 Nov", expected: "Suggested as the same account", assertion: "Same type + bank, newer sheet = likely double count", severity: "high", assert: "hard",
    run: () => { const s: Account = { ...BANK, id: "sheet-hsbc-savings", name: "HSBC Savings", asOf: "2026-11-23", source: "sheet" }; const x = typedLookalikes(state([BANK]), [s]); return x.length === 1 && x[0]!.sheet.id === s.id; } },
  { point: "Typed lookalikes", kind: "deep invalid", input: "Typed ending 1111 vs sheet ending 0091", expected: "Not suggested", assertion: "Conflicting endings are two accounts", severity: "high", assert: "hard",
    run: () => typedLookalikes(state([{ ...BANK, last4: "1111" }]), [{ ...BANK, id: "s", name: "HSBC Savings", asOf: "2026-11-23", last4: "0091", source: "sheet" }]).length === 0 },
  { point: "Typed lookalikes", kind: "boundary low", input: "Sheet 'HSBC Savings' OLDER than the typed balance", expected: "Not suggested", assertion: "Only a newer sheet balance can supersede a typed one", severity: "high", assert: "hard",
    run: () => typedLookalikes(state([BANK]), [{ ...BANK, id: "s", name: "HSBC Savings", asOf: "2026-11-10", source: "sheet" }]).length === 0 },
  { point: "Typed lookalikes", kind: "garbage", input: "Typed 'My savings' (no bank named) vs sheet 'HSBC Savings'", expected: "Not suggested", assertion: "No bank in the name = no basis to guess", severity: "high", assert: "hard",
    run: () => typedLookalikes(state([{ ...BANK, name: "My savings" }]), [{ ...BANK, id: "s", name: "HSBC Savings", asOf: "2026-11-23", source: "sheet" }]).length === 0 },
  // (removeTyped is also covered in cases-access.ts; this one checks that unrelated answers survive.)
  { point: "Typed lookalikes", kind: "deep valid", input: "removeTyped(HSBC bank) with answers for its 17 Nov balance, an older 10 Nov answer and a card answer", expected: "Only the 17 Nov bank answer removed", assertion: "Removing a balance drops exactly its own same-day answers", severity: "high", assert: "hard",
    run: () => { const o = [said("hsbcbankaccount", "2026-11-17", 362, false), said("hsbcbankaccount", "2026-11-10", 300, true), said("hsbccreditcard", "2026-11-17", 362, true)]; const n = removeTyped(state([BANK, CARD], o), BANK.id); return n.accounts.length === 1 && n.orderings!.length === 2 && !n.orderings!.some((x) => x.key === "hsbcbankaccount" && x.asOf === "2026-11-17"); } },

  /* ---------------------------------------------------------------- Balances tab parsing */
  { point: "Balances tab", kind: "deep valid", input: "'HSBC Savings' bank 'Rs 69,185.89' '2026-11-23 08:31' source 'Bank app' last 4 '0091'", expected: "₹69,185.89, effective 08:31, last4 0091", assertion: "Rupee text, time and ending are read exactly", severity: "critical", assert: "hard",
    run: () => { const a = tab(["HSBC Savings", "bank", "Rs 69,185.89", "2026-11-23 08:31", "", "Bank app", "0091"])[0]; return !!a && a.balanceP === 6918589 && a.asOfTime === "08:31" && a.asOfTimeKind === "effective" && a.last4 === "0091"; } },
  { point: "Balances tab", kind: "deep valid", input: "Credit 'Rs 61,804.48 owed' '2026-11-19 14:41' through row 377, source 'Bank alert email timestamp, not transaction time', last4 'xx4417'", expected: "Dues ₹61,804.48, metadata time, throughRow 377, last4 4417", assertion: "An alert-sourced time is metadata; the checkpoint is kept", severity: "critical", assert: "hard",
    run: () => { const a = tab(["HSBC credit card", "credit", "Rs 61,804.48 owed", "2026-11-19 14:41", "377", "Bank alert email timestamp, not transaction time", "xx4417"])[0]; return !!a && a.balanceP === 6180448 && a.asOfTimeKind === "metadata" && a.throughRow === 377 && a.last4 === "4417"; } },
  { point: "Balances tab", kind: "boundary low", input: "Bank '200.00 Dr'", expected: "−₹200", assertion: "Overdrawn bank is negative", severity: "critical", assert: "hard",
    run: () => tab(["Axis Savings", "bank", "200.00 Dr", "2026-11-20", "", "", ""])[0]?.balanceP === -20000 },
  { point: "Balances tab", kind: "deep invalid", input: "Type 'savings', date '19/11/2026'", expected: "Both rows skipped", assertion: "Unknown type or non-ISO date is never guessed", severity: "high", assert: "hard",
    run: () => tab(["A", "savings", "100", "2026-11-20", "", "", ""], ["B", "bank", "100", "19/11/2026", "", "", ""]).length === 0 },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: toPaise("") is 0, so a blank Balance cell becomes a ₹0 account instead of being skipped
  // ("rows with an unreadable balance are skipped (never guessed)").
  { point: "Balances tab", kind: "garbage", input: "Bank row with a blank Balance cell", expected: "Skipped (no ₹0 balance invented)", assertion: "A missing balance is not zero", severity: "critical", assert: "hard",
    run: () => tab(["HSBC Savings", "bank", "", "2026-11-20", "", "", ""]).length === 0 },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: a card row '1,200.00 Cr' (credit balance in your favour) has 'cr' stripped and is then forced
  // positive, i.e. shown as ₹1,200 OWED — the sign is flipped. Now: card in credit = −₹1,200 dues.
  { point: "Balances tab", kind: "garbage", input: "Credit card row '1,200.00 Cr' (card in credit)", expected: "Dues −₹1,200 (card in credit)", assertion: "A card credit balance is never turned into dues; Cr keeps its sign", severity: "critical", assert: "hard",
    run: () => tab(["HSBC credit card", "credit", "1,200.00 Cr", "2026-11-20", "", "", "4417"]).map((a) => a.balanceP).join() === "-120000" },
  { point: "Balances tab", kind: "garbage", input: "Header without a Type column; tab missing", expected: "[] both", assertion: "Columns are found by name; missing ones mean nothing is read", severity: "high", assert: "hard",
    run: () => parseBalancesTab({ header: ["Account", "Balance", "As of"], rows: [{ row: 2, v: ["HSBC", "100", "2026-11-20"] }] }).length === 0 && parseBalancesTab(undefined).length === 0 },

  /* ---------------------------------------------------------------- Ledger built by model.ts */
  { point: "Ledger build", kind: "deep valid", input: "Transactions 'CRED (HSBC4417 bill payment)' category transfers, notes '[alert 16:32 IST] UPI ref …'", expected: "transfer=true, effTime null, alertTime 16:32, ref kept", assertion: "The sheet row becomes a settlement with metadata time and its reference", severity: "critical", assert: "hard",
    run: () => { const e = ledgerOut(3); return !!e && e.transfer === true && e.effTime === null && e.alertTime === "16:32" && (e.refs ?? []).includes("ref:668918773918") && e.merchant === "CRED (HSBC4417 bill payment)"; } },
  { point: "Ledger build", kind: "deep invalid", input: "Not-mine row (excluded - brother's) ₹1,139", expected: "Still in the ledger (money left the account)", assertion: "Not my spending, but it still moves my bank", severity: "critical", assert: "hard",
    run: () => ledgerOut(2)?.amountP === P(1139) && !sheet().txns.some((t) => t.row === 2) },
  { point: "Ledger build", kind: "boundary high", input: "Notes '[time 21:39 transaction IST]'", expected: "effTime 21:39", assertion: "Effective time comes from notes", severity: "high", assert: "hard",
    run: () => ledgerOut(5)?.effTime === "21:39" },
  { point: "Ledger build", kind: "deep valid", input: "Income refund with 'matched recovery (Transactions row)' 5 vs blank", expected: "linked=true vs linked=false (flagged)", assertion: "The link column decides refund_unlinked", severity: "high", assert: "hard",
    run: () => { const r = runningBalances([{ ...CARD, asOf: "2026-11-17" }], sheet().ledger); return ledgerIn(3)?.linked === true && ledgerIn(4)?.linked === false && r.unplaced.some((u) => u.stream === "in" && u.row === 4 && u.why === "refund_unlinked") && !r.unplaced.some((u) => u.stream === "in" && u.row === 3 && u.why === "refund_unlinked"); } },

  /* ---------------------------------------------------------------- Card overpaid (card in credit) */
  { point: "Card overpaid", kind: "deep valid", input: "₹6,000 'CRED (HSBC4417 bill payment)' against ₹5,000 dues", expected: "Dues −₹1,000 (card in credit); bank −₹6,000", assertion: "Overpaying is applied as paid; dues go negative, consistent with the 'Cr' rule", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [SELF(10, 6000, "HSBC UPI", "CRED (HSBC4417 bill payment)")]); return nowP(r, CARD.id) === -P(1000) && nowP(r, BANK.id) === P(4000); } },
  { point: "Card overpaid", kind: "deep valid", input: "Summary with the overpaid card (dues −₹1,000), bank ₹4,000", expected: "Dues −₹1,000; net ₹5,000", assertion: "A card in credit adds to net position, never shown as owed", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [SELF(10, 6000, "HSBC UPI", "CRED (HSBC4417 bill payment)")]); const s = accountsSummary(withRunning(state([BANK, CARD]), r.moves), "2026-11-18"); return s.duesP === -P(1000) && s.netP === P(5000) && s.bankP === P(4000); } },
  { point: "Card overpaid", kind: "boundary low", input: "Bill ₹5,000.01 against ₹5,000 dues", expected: "Dues −₹0.01", assertion: "Overpayment by one paisa is exact, not rounded to zero", severity: "critical", assert: "hard",
    run: () => nowP(run([BANK, CARD], [SELF(10, 5000.01, "HSBC UPI", "CRED (HSBC4417 bill payment)")]), CARD.id) === -1 },
  { point: "Card overpaid", kind: "deep invalid", input: "Unlinked refund ₹6,000 to the card with ₹5,000 dues", expected: "Dues −₹1,000; refund_unlinked; bank unchanged", assertion: "A large card refund puts the card in credit, never onto the bank", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [], [inc(95, "2026-11-18", 6000, "HSBC Credit ·4417", "Myntra", { type: "refund", linked: false })]); return nowP(r, CARD.id) === -P(1000) && nowP(r, BANK.id) === P(10000) && whys(r, 95, "in").join() === "refund_unlinked"; } },
  { point: "Card overpaid", kind: "garbage", input: "₹6,000 'CRED (credit card bill payment)' (no ending)", expected: "Card ₹5,000 unchanged; bank −₹6,000; card_unknown", assertion: "An overpayment to an unnamed card is never put on a card", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CARD], [SELF(10, 6000, "HSBC UPI", "CRED (credit card bill payment)")]); return nowP(r, CARD.id) === P(5000) && nowP(r, BANK.id) === P(4000) && whys(r, 10).includes("card_unknown"); } },

  /* ---------------------------------------------------------------- Own transfer between my bank accounts */
  { point: "Own bank transfer", kind: "deep valid", input: "Transactions 'Self transfer to Axis Savings' ₹1,000 (HSBC UPI, ref 668900001111) + Income to 'Axis Savings' same ref", expected: "HSBC ₹9,000; Axis ₹3,000; nothing flagged", assertion: "Each leg applied once on its own account; the shared ref is per account/direction, so it doesn't cancel a leg", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS], [SELF(10, 1000, "HSBC UPI", "Self transfer to Axis Savings", "668900001111")], [inc(20, "2026-11-18", 1000, "Axis Savings", "Self transfer from HSBC, UPI ref 668900001111", { type: "self transfer" })]); return nowP(r, BANK.id) === P(9000) && nowP(r, AXIS.id) === P(3000) && r.unplaced.length === 0; } },
  { point: "Own bank transfer", kind: "deep valid", input: "Same transfer; summary", expected: "Bank headline unchanged at ₹12,000", assertion: "Moving money between my own accounts changes neither total nor spending", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS], [SELF(10, 1000, "HSBC UPI", "Self transfer to Axis Savings", "668900001111")], [inc(20, "2026-11-18", 1000, "Axis Savings", "Self transfer from HSBC, UPI ref 668900001111", { type: "self transfer" })]); return accountsSummary(withRunning(state([BANK, AXIS]), r.moves), "2026-11-18").bankP === P(12000); } },
  { point: "Own bank transfer", kind: "deep invalid", input: "Two Income copies of the same transfer into Axis (same ref)", expected: "Axis ₹3,000 once; second row duplicate_ref", assertion: "Repeated confirmations of the receiving leg count once", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS], [SELF(10, 1000, "HSBC UPI", "Self transfer to Axis Savings", "668900001111")], [inc(20, "2026-11-18", 1000, "Axis Savings", "UPI ref 668900001111"), inc(21, "2026-11-18", 1000, "Axis Savings", "credited, UPI ref 668900001111")]); return nowP(r, AXIS.id) === P(3000) && whys(r, 21, "in").join() === "duplicate_ref"; } },
  { point: "Own bank transfer", kind: "boundary high", input: "Transfer row on HSBC's snapshot date (no times), Axis leg next day", expected: "HSBC leg same-day uncertain; Axis leg applied", assertion: "Each leg uses its own account's snapshot timing", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, AXIS], [out(10, "2026-11-17", 1000, "HSBC UPI", "Self transfer to Axis Savings", { transfer: true })], [inc(20, "2026-11-18", 1000, "Axis Savings", "Self transfer")]); const m = r.moves.get(BANK.id)!; return m.nowP === P(10000) && m.sameDayP === -P(1000) && nowP(r, AXIS.id) === P(3000); } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: a transfer row whose receiving account has no Income row moves the paying bank only; the
  // receiving leg is neither applied nor listed, so the other account is silently short (money never counted).
  { point: "Own bank transfer", kind: "garbage", input: "Only the Transactions row 'Self transfer to Axis Savings' ₹1,000; no Income row", expected: "Axis not guessed (₹2,000) but the row is listed as a missing receiving leg", assertion: "An unmatched transfer leg stays visible, never silently dropped", severity: "high", assert: "hard",
    run: () => { const r = run([BANK, AXIS], [SELF(10, 1000, "HSBC UPI", "Self transfer to Axis Savings")]); return nowP(r, AXIS.id) === P(2000) && nowP(r, BANK.id) === P(9000) && r.unplaced.some((u) => u.row === 10); } },

  /* ---------------------------------------------------------------- ATM withdrawal / wallet top-up */
  { point: "ATM / top-up", kind: "deep valid", input: "ATM withdrawal ₹2,000 (HSBC Debit Card XX1234, transfer) + Income ₹2,000 to 'Cash'", expected: "Bank ₹8,000; cash ₹2,500; headline −₹2,000, cash +₹2,000", assertion: "Money moves between pots once per leg; bank and cash stay separate figures", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, CASH], [SELF(10, 2000, "HSBC Debit Card XX1234", "ATM withdrawal")], [inc(20, "2026-11-18", 2000, "Cash", "ATM cash", { type: "self transfer" })]); const s = accountsSummary(withRunning(state([BANK, CASH]), r.moves), "2026-11-18"); return s.bankP === P(8000) && s.cashP === P(2500); } },
  { point: "ATM / top-up", kind: "deep valid", input: "Wallet top-up ₹500 (HSBC UPI) + Income ₹500 to 'Amazon Pay wallet'", expected: "Bank ₹9,500; wallet ₹800; headline unchanged ₹10,300", assertion: "Wallets count in the headline, so a top-up doesn't move it", severity: "critical", assert: "hard",
    run: () => { const r = run([BANK, WALLET], [SELF(10, 500, "HSBC UPI", "Amazon Pay wallet top-up")], [inc(20, "2026-11-18", 500, "Amazon Pay wallet", "top-up")]); return nowP(r, WALLET.id) === P(800) && accountsSummary(withRunning(state([BANK, WALLET]), r.moves), "2026-11-18").bankP === P(10300); } },
  { point: "ATM / top-up", kind: "deep invalid", input: "Income to 'Cash' with no cash balance", expected: "Not applied; listed no_cash_baseline", assertion: "Cash in hand without a baseline is never invented or put on a bank", severity: "high", assert: "hard",
    run: () => { const r = run([BANK], [], [inc(20, "2026-11-18", 2000, "Cash", "ATM cash")]); return nowP(r, BANK.id) === P(10000) && whys(r, 20, "in").join() === "no_cash_baseline"; } },
  { point: "ATM / top-up", kind: "boundary low", input: "Top-up to 'Amazon Pay' (not the wallet's exact name)", expected: "receiving_unknown; wallet unchanged", assertion: "A wallet is matched only by its exact name", severity: "high", assert: "hard",
    run: () => { const r = run([BANK, WALLET], [], [inc(20, "2026-11-18", 500, "Amazon Pay", "top-up")]); return nowP(r, WALLET.id) === P(300) && whys(r, 20, "in").join() === "receiving_unknown"; } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: same gap as the own-transfer case: an ATM row with no Income leg debits the bank, never credits
  // cash and lists nothing, so cash in hand is silently stale.
  { point: "ATM / top-up", kind: "garbage", input: "ATM withdrawal ₹2,000 with no Income row for the cash", expected: "Cash not guessed (₹500) but the missing receiving leg is listed", assertion: "The app doesn't assume where the cash went, and says so", severity: "high", assert: "hard",
    run: () => { const r = run([BANK, CASH], [SELF(10, 2000, "HSBC Debit Card XX1234", "ATM withdrawal")]); return nowP(r, CASH.id) === P(500) && r.unplaced.some((u) => u.row === 10); } },

  /* ---------------------------------------------------------------- Two snapshots of the same account */
  { point: "Snapshot merge", kind: "deep valid", input: "Typed 'HSBC bank account' 17 Nov ₹10,000 vs sheet same name 20 Nov ₹8,000", expected: "One row: sheet ₹8,000", assertion: "The newer balance wins; no double count", severity: "critical", assert: "hard",
    run: () => { const m = mergeSheetAccounts(state([BANK]), [{ ...BANK, id: "sheet-hsbc-bank-account", balanceP: P(8000), asOf: "2026-11-20", source: "sheet" }])!; return m.accounts.length === 1 && m.accounts[0]!.balanceP === P(8000); } },
  { point: "Snapshot merge", kind: "deep invalid", input: "Typed 20 Nov ₹9,000 vs sheet 17 Nov ₹8,000", expected: "Typed ₹9,000", assertion: "An older sheet balance never overwrites a newer typed one", severity: "critical", assert: "hard",
    run: () => { const m = mergeSheetAccounts(state([{ ...BANK, balanceP: P(9000), asOf: "2026-11-20" }]), [{ ...BANK, id: "s", balanceP: P(8000), source: "sheet" }])!; return m.accounts.length === 1 && m.accounts[0]!.balanceP === P(9000); } },
  { point: "Snapshot merge", kind: "boundary high", input: "Typed and sheet both 17 Nov (₹10,000 vs ₹8,000)", expected: "Typed ₹10,000", assertion: "On a tie the typed balance wins", severity: "critical", assert: "hard",
    run: () => { const m = mergeSheetAccounts(state([BANK]), [{ ...BANK, id: "s", balanceP: P(8000), source: "sheet" }])!; return m.accounts.length === 1 && m.accounts[0]!.source === "manual" && m.accounts[0]!.balanceP === P(10000); } },
  { point: "Snapshot merge", kind: "boundary low", input: "Two sheet rows for one account (18 Nov ₹9,000, 20 Nov ₹8,000), nothing typed", expected: "One row: ₹8,000", assertion: "Within the sheet the newest stated balance wins", severity: "critical", assert: "hard",
    run: () => { const m = mergeSheetAccounts(null, [{ ...BANK, id: "a", balanceP: P(9000), asOf: "2026-11-18", source: "sheet" }, { ...BANK, id: "b", balanceP: P(8000), asOf: "2026-11-20", source: "sheet" }])!; return m.accounts.length === 1 && m.accounts[0]!.balanceP === P(8000); } },
  { point: "Snapshot merge", kind: "garbage", input: "Sheet 'hsbc  BANK account.' (case/spacing differ) newer; plus a stale stored copy with source 'sheet'", expected: "One HSBC row (the newer sheet one)", assertion: "Names are compared without case/punctuation; stored sheet copies are ignored", severity: "critical", assert: "hard",
    run: () => { const m = mergeSheetAccounts(state([BANK, { ...BANK, id: "old-sheet-copy", balanceP: P(1), asOf: "2026-11-25", source: "sheet" }]), [{ ...BANK, id: "s", name: "hsbc  BANK account.", balanceP: P(8000), asOf: "2026-11-20", source: "sheet" }])!; return m.accounts.length === 1 && m.accounts[0]!.balanceP === P(8000); } },

  /* ---------------------------------------------------------------- Foreign amounts in the Income stream */
  { point: "Foreign income", kind: "deep valid", input: "Income 'USD 50.00' freelance to 'HSBC bank account'", expected: "Not applied: bank ₹10,000", assertion: "A foreign amount is never converted or counted as rupees", severity: "critical", assert: "hard",
    run: () => { const r = runningBalances([BANK], { out: [], in: sheet2().ledger.in.filter((e) => e.row === 2) }); return nowP(r as ReturnType<typeof run>, BANK.id) === P(10000) && !sheet2().ledger.in.some((e) => e.row === 2 && e.amountP !== 0); } },
  // BUG FOUND BY THIS CASE, FIXED 25 Nov: model.ts drops an Income row whose amount isn't rupees (toPaise NaN → []), and LedgerIn has no
  // foreign flag, so it never reaches Balances as "foreign" (Transactions rows do). It should be listed, not vanish.
  { point: "Foreign income", kind: "deep invalid", input: "Income 'USD 50.00' to 'HSBC bank account', run through runningBalances(sheet ledger)", expected: "Listed in unplaced as foreign (Income row 2)", assertion: "Unconverted money in stays visible, like foreign Transactions rows", severity: "high", assert: "hard",
    run: () => runningBalances([BANK], sheet2().ledger).unplaced.some((u) => u.stream === "in" && u.row === 2 && u.why === "foreign") },
  { point: "Foreign income", kind: "boundary low", input: "Income 'INR 500' (rupee text)", expected: "Applied: bank ₹10,500", assertion: "Rupee markers are not foreign", severity: "critical", assert: "hard",
    run: () => nowP(runningBalances([BANK], { out: [], in: sheet2().ledger.in.filter((e) => e.row === 3) }) as ReturnType<typeof run>, BANK.id) === P(10500) },
  { point: "Foreign income", kind: "garbage", input: "Income '50 EUR' (currency after the number)", expected: "Not applied; bank ₹10,000", assertion: "Trailing currency codes are not read as rupees", severity: "critical", assert: "hard",
    run: () => !sheet2().ledger.in.some((e) => e.row === 4 && e.amountP !== 0) && nowP(runningBalances([BANK], { out: [], in: sheet2().ledger.in.filter((e) => e.row === 4) }) as ReturnType<typeof run>, BANK.id) === P(10000) },
  { point: "Foreign income", kind: "boundary high", input: "LedgerIn with amountP NaN (unreadable) passed straight in", expected: "Bank unchanged (₹10,000), never NaN", assertion: "An unreadable amount can't poison the running balance", severity: "critical", assert: "hard",
    run: () => nowP(run([BANK], [], [inc(30, "2026-11-18", 0, "HSBC bank account", "", { amountP: NaN })]), BANK.id) === P(10000) },
];
