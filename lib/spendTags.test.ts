import { describe, expect, it } from "vitest";
import { applyMerchantTags, everyday, merchantKey, updateMerchantTags } from "./spendTags";
import { applyOneTime, txnIdentity } from "./oneTime";
import { parseSheet } from "./model";
import { overview, type Period } from "./aggregations";
import { budgetMonth, EMPTY_PLAN } from "./budget";
import { runningBalances, type Account } from "./accounts";
import { knownSubscriptions, subscriptionTotals } from "./subscriptions";
import type { RawSheet } from "./schema";

const T = (row: number, date: string, amt: number, merchant: string, cat: string, notes = "[time 12:00 transaction IST]", extra: Partial<Record<number, unknown>> = {}) => {
  const v: unknown[] = [date, amt, merchant, cat, "HSBC UPI", "", notes, "", "", "", "", "", "", "", ""];
  for (const [i, x] of Object.entries(extra)) v[+i] = x;
  return { row, v };
};
const sheet = (tx: Array<{ row: number; v: unknown[] }>) => parseSheet({ fetchedAt: "", writesEnabled: false, transactions: tx, income: { header: [], rows: [] }, splits: [], pendingMirror: [] } as unknown as RawSheet, { userName: "Vishu" });
const dec: Period = { id: "2026-12", label: "Dec 2026", start: "2026-12-01", end: "2026-12-31", partial: true };
const TODAY = "2026-12-10";

// Owner's December (7 Dec): food every day, YesMadam twice (regular), AppleCare+ for the watch and mom's phone,
// and an H&M one-off split with a friend (my share ₹2,999 of ₹5,998).
const base = sheet([
  T(2, "2026-12-01", 1000, "Swiggy", "food & delivery"),
  T(3, "2026-12-02", 2435, "YesMadam", "personal care", "massage / wellness"),
  T(4, "2026-12-03", 5998, "H&M", "shopping", "[time 18:00 transaction IST]", { 7: "Y", 8: "Asha", 9: 2999, 10: 2999 }),
  T(5, "2026-12-04", 449, "Apple – AppleCare+ Watch", "subscriptions"),
  T(6, "2026-12-05", 1399, "Apple – AppleCare+ (Mom's iPhone)", "subscriptions"),
  T(7, "2026-12-08", 1500, "Yes Madam", "personal care"),
  T(8, "2026-12-09", 1000, "Swiggy", "food & delivery"),
]);
const hm = base.txns.find((t) => t.row === 4)!;
const tags = { yesmadam: "regular", applecaremomsiphone: "family", "apple – applecare+ (mom's iphone)": "family" } as const;
const m = applyMerchantTags(applyOneTime(base, new Set([txnIdentity(hm)])), tags);
const row = (r: number) => m.txns.find((t) => t.row === r)!;

describe("merchant tags: regular and family (owner, 7 Dec)", () => {
  it("keys ignore case, spaces and punctuation; set and clear", () => {
    expect(merchantKey("  YesMadam ")).toBe("yesmadam");
    expect(merchantKey("Yes Madam")).toBe("yesmadam");
    expect(merchantKey("yes-madam.")).toBe("yesmadam");
    expect(merchantKey("Apple – AppleCare+ (Mom's iPhone)")).not.toBe(merchantKey("Apple – AppleCare+ Watch"));
    expect(updateMerchantTags({}, "Yes  Madam", "regular")).toEqual({ yesmadam: "regular" });
    expect(updateMerchantTags({ yesmadam: "regular" }, "YES MADAM", null)).toEqual({});
    // A tag stored under the older key format ("yes madam") still applies.
    expect(applyMerchantTags(base, { "yes madam": "regular" }).txns.find((t) => t.row === 7)!.regular).toBe(true);
  });
  it("tags every payment from the merchant, however the name is spaced", () => {
    expect(row(3).regular).toBe(true);
    expect(row(7).regular).toBe(true); // "Yes Madam" = "YesMadam"
    expect(everyday(row(3))).toBe(false);
    expect(everyday(row(2))).toBe(true);
  });
  it("family is not my spending, but still moves the bank balance", () => {
    expect(row(6).excluded).toBe("family");
    expect(row(6).mineP).toBe(0);
    const o = overview(m, dec, TODAY);
    expect(o.familyP).toBe(139900);
    expect(o.family.map((t) => t.row)).toEqual([6]);
    // 1000 + 2435 + 2999 (my H&M share) + 449 + 1500 + 1000, no mom's AppleCare+
    expect(o.totalP).toBe(938300);
    const bank: Account = { id: "hsbc", name: "HSBC bank account", kind: "bank", balanceP: 10000000, asOf: "2026-11-30", source: "manual" };
    // The money really left: the full ₹5,998 card-share and ₹1,399 for mom both come off.
    expect(runningBalances([bank], m.ledger).moves.get("hsbc")!.nowP).toBe(10000000 - (1000 + 2435 + 5998 + 449 + 1399 + 1500 + 1000) * 100);
  });
  it("H&M one-off counts only my ₹2,999 share, in the total only", () => {
    expect(row(4).mineP).toBe(299900);
    expect(row(4).oneTime).toBe(true);
    const b = budgetMonth(m, { ...EMPTY_PLAN, categories: { shopping: 310000, "personal care": 600000, "food & delivery": 1120000, subscriptions: 210000 } }, "2026-12", TODAY);
    expect(b.oneTimeP).toBe(299900);
    expect(b.total.spentP).toBe(938300);
    expect(b.categories.find((c) => c.key === "shopping")!.spentP).toBe(0);
  });
  it("regular spends count in their budget line and the total, but not in the daily pace", () => {
    const b = budgetMonth(m, { ...EMPTY_PLAN, categories: { "personal care": 600000, "food & delivery": 1120000 } }, "2026-12", TODAY);
    const pc = b.categories.find((c) => c.key === "personal care")!;
    expect(pc.spentP).toBe(393500); // 2435 + 1500, both regular
    expect(pc.regularP).toBe(393500);
    expect(pc.runRateP).toBe(0);
    expect(pc.regularLeft).toBe(Math.floor((600000 - 393500) / Math.round(393500 / 2))); // 1 more visit fits
    expect(b.regularP).toBe(393500);
    expect(b.everydayP).toBe(938300 - 299900 - 393500);
    expect(b.total.runRateP).toBe(Math.round((938300 - 299900 - 393500) / 10));
    const o = overview(m, dec, TODAY);
    expect(o.regularP).toBe(393500);
    expect(o.stats.avgPerDayP).toBe(Math.round((938300 - 299900 - 393500) / 10));
    expect(o.daily.find((d) => d.date === "2026-12-02")!.p).toBe(0);
  });
  it("AppleCare+ plans are separate subscriptions; mom's is listed as family and left out of my totals", () => {
    const subs = knownSubscriptions(m.txns, TODAY);
    const watch = subs.find((s) => s.id === "applecare-watch")!;
    const mom = subs.find((s) => s.id === "applecare-mom")!;
    expect(watch.lastP).toBe(44900);
    expect(watch.nextDate).toBe("2027-01-04");
    expect(mom.lastP).toBe(139900);
    expect(mom.family).toBe(true);
    expect(subscriptionTotals(subs).monthlyP).toBe(44900);
  });
  it("device named only in the notes still tells the plans apart", () => {
    const s = sheet([T(2, "2026-11-04", 449, "Apple", "subscriptions", "AppleCare+ for my watch"), T(3, "2026-11-05", 1399, "Apple", "subscriptions", "AppleCare+ for mom's phone")]);
    expect(knownSubscriptions(s.txns, TODAY).map((x) => x.id).sort()).toEqual(["applecare-mom", "applecare-watch"]);
  });
  it("transfers are never tagged", () => {
    const s = applyMerchantTags(sheet([T(2, "2026-12-01", 500, "HSBC", "transfers")]), { hsbc: "family" });
    expect(s.txns[0]!.excluded).toBe("transfer");
  });
});

describe("POST /api/onetime with a merchant tag", () => {
  const env = { kvUrl: "", kvToken: "", sessionSecret: "s" } as never;
  const req = (body: unknown, origin = "https://app.example.test") =>
    new Request("https://app.example.test/api/onetime", { method: "POST", headers: { host: "app.example.test", origin, "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  const owner = async () => ({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }) as never;
  const anon = async () => ({ kind: "anon" }) as never;
  it("owner sets and clears a tag (app only); strangers and bad bodies are refused", async () => {
    const { handleOneTime } = await import("./server/oneTimeHandlers");
    const { MemoryKV, Store } = await import("./server/store");
    const store = new Store(new MemoryKV());
    const r1 = await handleOneTime(req({ merchant: "YesMadam", kind: "regular" }), env, owner, store);
    expect(r1.status).toBe(200);
    expect(await store.merchantTags()).toEqual({ yesmadam: "regular" });
    await handleOneTime(req({ merchant: "yesmadam", kind: null }), env, owner, store);
    expect(await store.merchantTags()).toEqual({});
    expect((await handleOneTime(req({ merchant: "YesMadam", kind: "regular" }), env, anon, store)).status).toBe(401);
    expect((await handleOneTime(req({ merchant: "YesMadam", kind: "vip" }), env, owner, store)).status).toBe(400);
    expect((await handleOneTime(req({ merchant: "a\nb", kind: "family" }), env, owner, store)).status).toBe(400);
    expect((await handleOneTime(req({ merchant: "YesMadam", kind: "family" }, "https://evil.example"), env, owner, store)).status).toBe(403);
    expect(await store.merchantTags()).toEqual({});
  });
});

describe("subscriptions: a bank fee row is never the price (owner, 7 Dec: Claude showed ₹52.20)", () => {
  it("the Claude charge plus its forex markup fee", () => {
    const s = sheet([
      T(2, "2026-10-10", 2284.48, "Claude (Anthropic)", "subscriptions"),
      T(3, "2026-11-11", 2222.89, "Claude (Anthropic)", "subscriptions"),
      T(4, "2026-11-12", 52.2, "HSBC forex markup + IGST (Claude charge)", "subscriptions"),
    ]);
    const claude = knownSubscriptions(s.txns, TODAY).find((x) => x.id === "claude")!;
    expect(claude.lastDate).toBe("2026-11-11");
    expect(claude.feeP).toBe(5220);
    expect(claude.lastP).toBe(222289 + 5220);
    expect(claude.monthlyP).toBe(227509);
    expect(claude.charges).toBe(2);
  });
});
