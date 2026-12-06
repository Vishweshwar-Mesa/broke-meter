import { describe, expect, it } from "vitest";
import { accountId, accountsSummary, AccountsStateSchema, EMPTY_ACCOUNTS, removeAccount, setBalance, type AccountsState } from "./accounts";
import { guessMapping, toImportRows } from "./importParse";

const T = "2026-11-17";
const add = (s = EMPTY_ACCOUNTS, o: Partial<Parameters<typeof setBalance>[1]> = {}) => setBalance(s, { name: "HDFC Savings", kind: "bank", balanceP: 5000000, asOf: T, source: "manual", ...o });

describe("accounts and balances", () => {
  it("total = what you have minus card dues; credit shown as dues", () => {
    let s = add();
    s = add(s, { name: "Cash", kind: "cash", balanceP: 200000 });
    s = add(s, { name: "Amex", kind: "credit", balanceP: 1500000 });
    const m = accountsSummary(s, T);
    expect(m.bankP).toBe(5000000); // bank only: cash in hand is separate
    expect(m.cashP).toBe(200000);
    expect(m.duesP).toBe(1500000);
    expect(m.netP).toBe(3700000);
    expect(m.accounts.map((a) => a.kind)).toEqual(["bank", "cash", "credit"]);
  });
  it("marks balances older than 30 days as out of date (31 yes, 30 no)", () => {
    const s = add(add(EMPTY_ACCOUNTS, { asOf: "2026-10-17" }), { name: "Old", asOf: "2026-10-18" });
    const m = accountsSummary(s, T);
    expect(m.accounts.find((a) => a.name === "HDFC Savings")!.stale).toBe(true);
    expect(m.accounts.find((a) => a.name === "Old")!.stale).toBe(false);
    expect(m.staleCount).toBe(1);
  });
  it("an older statement balance never overwrites a newer typed one; a typed one always wins", () => {
    const s = add(EMPTY_ACCOUNTS, { asOf: "2026-11-15" });
    const id = s.accounts[0]!.id;
    expect(setBalance(s, { id, name: "x", kind: "bank", balanceP: 1, asOf: "2026-11-01", source: "statement" })).toBe(s);
    expect(setBalance(s, { id, name: "HDFC Savings", kind: "bank", balanceP: 1, asOf: "2026-11-01", source: "manual" }).accounts[0]!.balanceP).toBe(1);
    expect(setBalance(s, { id, name: "HDFC Savings", kind: "bank", balanceP: 7, asOf: "2026-11-16", source: "statement" }).accounts[0]!.balanceP).toBe(7);
  });
  it("ids are unique and readable; removing works", () => {
    expect(accountId("HDFC Savings!", [])).toBe("hdfc-savings");
    expect(accountId("HDFC Savings", ["hdfc-savings"])).toBe("hdfc-savings-2");
    expect(accountId("💳", [])).toBe("account");
    const s = add(add());
    expect(s.accounts.map((a) => a.id)).toEqual(["hdfc-savings", "hdfc-savings-2"]);
    expect(removeAccount(s, "hdfc-savings").accounts).toHaveLength(1);
  });
  it("schema refuses duplicates, negative card dues, bad dates and extra keys", () => {
    const a = { id: "a", name: "A", kind: "bank", balanceP: 1, asOf: T, source: "manual" };
    const ok = (accounts: unknown[]) => AccountsStateSchema.safeParse({ version: 1, updatedAt: "", accounts }).success;
    expect(ok([a])).toBe(true);
    expect(ok([a, a])).toBe(false);
    expect(ok([{ ...a, kind: "credit", balanceP: -5 }])).toBe(false);
    expect(ok([{ ...a, kind: "bank", balanceP: -5 }])).toBe(true); // overdrawn bank is allowed
    expect(ok([{ ...a, asOf: "17/11/2026" }])).toBe(false);
    expect(ok([{ ...a, extra: 1 }])).toBe(false);
  });
  it("statement import reads the latest closing balance in either file order, and Dr balances as negative", () => {
    const H = ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Closing Balance"];
    const asc = [H, ["01/11/2026", "A", "100", "", "10,000.00"], ["05/11/2026", "B", "50", "", "9,950.00"], ["05/11/2026", "C", "", "500", "10,450.00"]];
    const desc = [H, asc[3]!, asc[2]!, asc[1]!];
    const read = (r: unknown[][]) => toImportRows(r as never, 0, guessMapping(r[0] as string[]), { negativeIsSpend: true }).closing;
    expect(read(asc)).toEqual({ date: "2026-11-05", balanceP: 1045000 });
    expect(read(desc)).toEqual({ date: "2026-11-05", balanceP: 1045000 });
    expect(read([H, ["01/11/2026", "A", "100", "", "200.00 Dr"]])).toEqual({ date: "2026-11-01", balanceP: -20000 });
    expect(read([["Date", "Narration", "Amount"], ["01/11/2026", "A", "100"]])).toBeUndefined();
  });
});

describe("Balances tab from the sheet (Instinct)", async () => {
  const { parseBalancesTab, mergeSheetAccounts } = await import("./accounts");
  const tab = {
    header: ["Account", "Type", "Balance", "As of", "Source", "Last 4"],
    rows: [
      { row: 2, v: ["Axis Savings ·3390", "bank", "Rs 69,185.89", "2026-11-07 12:06", "bank alert email", "3390"] },
      { row: 3, v: ["HSBC credit card ·4417", "credit", "Rs 61,804.48 owed", "2026-11-17 10:38", "alert email", "4417"] },
      { row: 4, v: ["Wise", "bank", "USD 120.50", "2026-11-10 09:00", "email", ""] },
      { row: 5, v: ["Mystery", "savings", "100", "2026-11-10", "", ""] },
      { row: 6, v: ["Overdrawn", "bank", "200.00 Dr", "2026-11-10", "", ""] },
    ],
  };
  it("reads the format Instinct writes; a foreign balance is an account in that currency (owner, 25 Nov); skips unknown types", () => {
    const a = parseBalancesTab(tab);
    expect(a.map((x) => [x.name, x.kind, x.balanceP, x.asOf, x.source, x.currency ?? "INR"])).toEqual([
      ["Axis Savings ·3390", "bank", 6918589, "2026-11-07", "sheet", "INR"],
      ["HSBC credit card ·4417", "credit", 6180448, "2026-11-17", "sheet", "INR"],
      ["Wise", "bank", 12050, "2026-11-10", "sheet", "USD"],
      ["Overdrawn", "bank", -20000, "2026-11-10", "sheet", "INR"],
    ]);
  });
  it("a balance you typed later beats the sheet's; an older one doesn't", () => {
    const sheet = parseBalancesTab(tab);
    const typedNewer = add(EMPTY_ACCOUNTS, { name: "Axis Savings ·3390", asOf: "2026-11-17", balanceP: 1 });
    const typedOlder = add(EMPTY_ACCOUNTS, { name: "Axis Savings ·3390", asOf: "2026-11-01", balanceP: 1 });
    const axis = (s: ReturnType<typeof mergeSheetAccounts>) => s!.accounts.filter((x) => x.name.startsWith("Axis"));
    expect(axis(mergeSheetAccounts(typedNewer, sheet)).map((x) => x.balanceP)).toEqual([1]);
    expect(axis(mergeSheetAccounts(typedOlder, sheet)).map((x) => x.balanceP)).toEqual([6918589]);
    expect(mergeSheetAccounts(null, sheet)!.accounts).toHaveLength(4);
  });
});

describe("suggestions skip accounts already added under another name", async () => {
  const { suggestAccounts } = await import("./accounts");
  const payments = ["HSBC credit card xx4417", "HSBC credit card xx4417", "Axis UPI", "HSBC UPI", "Axis credit card xx6214", "cash"];
  it("sheet's 'HSBC credit card' and 'Axis Savings' cover their suggestions; others stay", () => {
    let s = add(EMPTY_ACCOUNTS, { name: "Axis Savings", kind: "bank" });
    s = add(s, { name: "HSBC credit card", kind: "credit" });
    expect(suggestAccounts(payments, s).map((x) => x.name).sort()).toEqual(["Axis credit card ·6214", "Cash", "HSBC bank account"]);
  });
  it("different card endings are different cards", () => {
    const s = add(EMPTY_ACCOUNTS, { name: "Axis credit card ·1111", kind: "credit" });
    expect(suggestAccounts(payments, s).map((x) => x.name)).toContain("Axis credit card ·6214");
  });
});

describe("audit 17 Nov: sheet balances are never saved as yours, and never shown twice", async () => {
  const { mergeSheetAccounts, storedOnly, accountsSummary } = await import("./accounts");
  const sheetAxis = { id: "sheet-axis-savings", name: "Axis Savings", kind: "bank" as const, balanceP: 6918589, asOf: "2026-11-07", source: "sheet" as const };
  const sheetHsbc = { id: "sheet-hsbc-credit-card", name: "HSBC credit card", kind: "credit" as const, balanceP: 6180448, asOf: "2026-11-17", source: "sheet" as const };
  it("the bad saved state (a sheet copy + your ₹0) shows Axis once at ₹0 and totals correctly", () => {
    // What the earlier bug stored: the sheet's Axis copied in, plus the typed ₹0, plus HSBC bank typed.
    let bad: AccountsState = { version: 1, updatedAt: "", accounts: [sheetAxis, sheetHsbc] };
    bad = add(bad, { name: "Axis Savings", balanceP: 0, asOf: "2026-11-17" });
    bad = add(bad, { name: "HSBC bank account", balanceP: 6387994, asOf: "2026-11-17" });
    const shown = mergeSheetAccounts(bad, [sheetAxis, sheetHsbc])!;
    expect(shown.accounts.map((a) => [a.name, a.balanceP]).sort()).toEqual([["Axis Savings", 0], ["HSBC bank account", 6387994], ["HSBC credit card", 6180448]].sort());
    const s = accountsSummary(shown, "2026-11-17");
    expect(s.bankP).toBe(6387994);
    expect(s.netP).toBe(6387994 - 6180448);
  });
  it("storedOnly drops sheet copies and keeps the newest entry per name (case/spacing ignored)", () => {
    let st: AccountsState = { version: 1, updatedAt: "", accounts: [sheetAxis] };
    st = add(st, { name: "axis  savings", balanceP: 5, asOf: "2026-11-10" });
    st = add(st, { name: "Axis Savings", balanceP: 0, asOf: "2026-11-17" });
    expect(storedOnly(st)!.accounts.map((a) => [a.name, a.balanceP])).toEqual([["Axis Savings", 0]]);
  });
  it("an older typed balance loses to a newer sheet one; a same-day typed one wins", () => {
    const older = add(EMPTY_ACCOUNTS, { name: "Axis Savings", balanceP: 1, asOf: "2026-11-01" });
    const sameDay = add(EMPTY_ACCOUNTS, { name: "Axis Savings", balanceP: 1, asOf: "2026-11-07" });
    expect(mergeSheetAccounts(older, [sheetAxis])!.accounts.map((a) => a.balanceP)).toEqual([6918589]);
    expect(mergeSheetAccounts(sameDay, [sheetAxis])!.accounts.map((a) => a.balanceP)).toEqual([1]);
  });
});
