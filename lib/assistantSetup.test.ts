import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRIEF_CATEGORIES, TX_COLUMNS, assistantBrief, fixRequest, sheetHealth } from "./assistantSetup";
import { isKnownCategory } from "./categories";
import { parseSheet } from "./model";
import { parseTimeTag } from "./timeAnalysis";
import type { RawSheet } from "./schema";

const base = { name: "Asha", accounts: ["HDFC Savings ·1234 (bank)", "HDFC credit card ·5678 (credit)"], backfillFrom: null, splits: false, balances: false };

describe("assistantBrief", () => {
  it("columns match the Broke Meter script's Transactions headers, in order", () => {
    const gs = readFileSync("public/broke-meter-script.gs.txt", "utf8");
    const m = /Transactions: \[([^\]]+)\]/.exec(gs)!;
    const headers = [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(TX_COLUMNS.map((c) => c[1])).toEqual(headers);
    expect(TX_COLUMNS.map((c) => c[0]).join("")).toBe("ABCDEFGHIJKLMNO");
  });
  it("lists every category the app knows (except the owner-only one) and they all parse as known", () => {
    const b = assistantBrief(base);
    for (const c of BRIEF_CATEGORIES) {
      expect(b).toContain(`\`${c}\``);
      expect(isKnownCategory(c)).toBe(true);
    }
    expect(b).not.toContain("brother");
  });
  it("its example time tokens are exactly what the app reads", () => {
    const b = assistantBrief(base);
    expect(parseTimeTag("[time 09:05 transaction IST]").status).toBe("verified");
    expect(b).toContain("[time 09:05 transaction IST]");
  });
  it("names the user's accounts, safety rules, and only adds Splits/Balances sections when asked", () => {
    const b = assistantBrief(base, "instinct");
    expect(b.startsWith("Hi Instinct.")).toBe(true);
    expect(b).toContain("- HDFC credit card ·5678 (credit)");
    expect(b).toMatch(/Never sign in to my bank/);
    expect(b).toMatch(/never read or use OTPs/);
    expect(b).toMatch(/Never delete, sort, move or insert rows/);
    expect(b).not.toContain("## Splits tab");
    expect(b).not.toContain("## Balances tab");
    const full = assistantBrief({ ...base, splits: true, balances: true, backfillFrom: "2026-11-01" });
    expect(full).toContain("## Splits tab");
    expect(full).toContain("Account | Type | Balance | As of | Source | Last 4");
    expect(full).toContain("G **Account**");
    expect(full).toContain("emails dated 2026-11-01");
  });
  it("strips control characters and caps account lines", () => {
    const b = assistantBrief({ ...base, name: "A\nB", accounts: Array.from({ length: 30 }, (_, i) => `Acct ${i}\u0007`) });
    expect(b).toContain("belongs to A B;");
    expect(b).toContain("- Acct 19");
    expect(b).not.toContain("- Acct 20");
    expect(b).not.toContain("\u0007");
  });
});

const T = (row: number, v: unknown[]) => ({ row, v });
const sheet = (transactions: Array<{ row: number; v: unknown[] }>, income = true) =>
  parseSheet({ fetchedAt: "2026-11-25T00:00:00Z", writesEnabled: false, transactions, income: income ? { header: ["Date", "Amount (INR)", "Type", "From", "Notes"], rows: [] } : { header: [], rows: [] }, splits: [], pendingMirror: [], incomeMissing: !income } as unknown as RawSheet, { userName: "Asha" });

describe("sheetHealth", () => {
  it("a well-filled sheet passes every check", () => {
    const m = sheet([T(2, ["2026-11-24", 249, "Swiggy - Meghana", "food & delivery", "HDFC UPI", "", "[time 20:15 order IST] order 123", "", "", "", "", "", "", "", ""]), T(3, ["2026-11-23", 120, "Uber", "local travel", "HDFC credit card ·5678", "", "[time 09:05 trip-start IST]", "", "", "", "", "", "", "", ""])]);
    const h = sheetHealth(m, "2026-11-25");
    expect(h.checks.filter((c) => c.status !== "ok")).toEqual([]);
    expect(h.lastDate).toBe("2026-11-24");
    expect(fixRequest(h)).toBe("");
  });
  it("names the rows with problems and writes a fix request", () => {
    const m = sheet([
      T(2, ["24/11/2026?", 100, "X", "food & delivery", "HDFC UPI", "", "", "", "", "", "", "", "", "", ""]),
      T(3, ["2026-11-10", "USD 5", "Netflix", "subscriptions", "", "", "", "", "", "", "", "", "", "", ""]),
      T(4, ["2026-11-10", 300, "Cafe", "Food", "", "", "[time 9:05 am]", "", "", "", "", "", "", "", ""]),
      T(5, ["2026-11-10", 300, "Cafe", "snacks", "", "", "", "Y", "Riya", "", 150, "", "", "", ""]),
    ], false);
    const h = sheetHealth(m, "2026-11-25");
    const by = Object.fromEntries(h.checks.map((c) => [c.id, c]));
    expect(by.dates!.status).toBe("bad");
    expect(by.dates!.rows).toEqual([2]);
    expect(by.amounts!.rows).toEqual([3]);
    expect(by.categories!.rows).toEqual([5]); // "Food" is an accepted alias
    expect(by.categories!.detail).toContain("snacks");
    expect(by.payment!.status).toBe("warn");
    expect(by.times!.rows).toEqual([4]);
    expect(by.splits!.rows).toEqual([5]);
    expect(by.duplicates!.rows).toEqual([5]); // same date, amount and merchant as row 4
    expect(by.income!.status).toBe("warn");
    expect(by.rows!.status).toBe("warn"); // newest readable date is 15 days old
    const f = fixRequest(h);
    expect(f).toContain("(rows 2)");
    expect(f).toContain("snacks");
    expect(f).toMatch(/don't move, sort or delete rows/);
  });
  it("missing Transactions tab stops early", () => {
    const m = parseSheet({ fetchedAt: "", writesEnabled: false, transactions: [], income: { header: [], rows: [] }, splits: [], pendingMirror: [], transactionsMissing: true } as unknown as RawSheet);
    const h = sheetHealth(m, "2026-11-25");
    expect(h.checks).toHaveLength(1);
    expect(h.checks[0]!.status).toBe("bad");
  });
});

describe("per-assistant steps and quick prompts", async () => {
  const { ASSISTANTS, ASSISTANT_STEPS, quickPrompts } = await import("./assistantSetup");
  it("every assistant has steps that point to prompt 1 and the test run", () => {
    for (const a of ASSISTANTS) {
      const s = ASSISTANT_STEPS[a.id].join(" ");
      expect(s).toContain("prompt 1");
      expect(s).toContain("prompt 2");
      expect(s.toLowerCase()).not.toMatch(/password|otp(?!s)/); // never asks for credentials
    }
  });
  it("quick prompts are numbered from 2, carry the sheet link and backfill date", () => {
    const q = quickPrompts({ backfillFrom: "2026-11-01" }, "https://docs.google.com/x");
    expect(q.map((p) => p.n)).toEqual([2, 3, 4, 5]);
    expect(q[0]!.text).toContain("https://docs.google.com/x");
    expect(q[1]!.text).toContain("2026-11-01");
    expect(quickPrompts({ backfillFrom: null })[1]!.text).not.toContain("Before the first");
  });
});
