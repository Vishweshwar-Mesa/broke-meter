import { describe as group, expect, it } from "vitest";
import { describe, matchPerson, matchTxn, normalizeNumbers, parseVoice, type VoiceContext } from "./voiceCommands";

const ctx: VoiceContext = {
  people: ["Priya Sharma", "Meera", "Rahul", "Ananya"],
  txns: [
    { row: 553, date: "2026-12-03", merchant: "H&M", amountP: 599800, category: "shopping" },
    { row: 583, date: "2026-12-05", merchant: "YesMadam", amountP: 243500, category: "personal care" },
    { row: 575, date: "2026-12-06", merchant: "Apple – AppleCare+ (Mom's iPhone)", amountP: 139900, category: "subscriptions" },
    { row: 600, date: "2026-12-06", merchant: "Swiggy", amountP: 25000, category: "food & delivery" },
    { row: 601, date: "2026-12-07", merchant: "Swiggy", amountP: 41000, category: "food & delivery" },
  ],
};
const p = (s: string) => parseVoice(s, ctx);

group("numbers", () => {
  it("words, k, lakh, commas and ₹", () => {
    expect(normalizeNumbers("fifteen hundred")).toBe("1500");
    expect(normalizeNumbers("two thousand five hundred")).toBe("2500");
    expect(normalizeNumbers("two hundred and fifty")).toBe("250");
    expect(normalizeNumbers("1.5k")).toBe("1500");
    expect(normalizeNumbers("₹1,500 rupees")).toBe("1500");
    expect(normalizeNumbers("2 lakh")).toBe("200000");
    expect(normalizeNumbers("six hundred dinner")).toBe("600 dinner");
  });
});

group("matching", () => {
  it("people: exact, first name, one letter off; unknown stays as said", () => {
    expect(matchPerson("priya", ctx.people)).toEqual({ name: "Priya Sharma", known: true });
    expect(matchPerson("Meeraa", ctx.people)).toEqual({ name: "Meera", known: true });
    expect(matchPerson("kabir", ctx.people)).toEqual({ name: "Kabir", known: false });
  });
  it("merchants: spoken “h and m” finds H&M; amount picks among same merchant; newest wins", () => {
    expect(matchTxn("h and m", ctx.txns)?.row).toBe(553);
    expect(matchTxn("swiggy", ctx.txns, 25000)?.row).toBe(600);
    expect(matchTxn("swiggy", ctx.txns)?.row).toBe(601);
    expect(matchTxn("zomato", ctx.txns)).toBeNull();
  });
});

group("commands", () => {
  it("split", () => {
    const c = p("Split 600 dinner with Priya and Meera");
    expect(c).toEqual({ kind: "split", totalP: 60000, description: "dinner", people: [{ name: "Priya Sharma", known: true }, { name: "Meera", known: true }] });
    const c2 = p("add a split of six hundred for pizza with priya, kabir and me");
    expect(c2.kind === "split" && c2.totalP).toBe(60000);
    expect(c2.kind === "split" && c2.description).toBe("pizza");
    expect(c2.kind === "split" && c2.people.map((x) => x.name)).toEqual(["Priya Sharma", "Kabir"]);
    expect(p("split the bill with Rahul")).toMatchObject({ kind: "split", totalP: null, people: [{ name: "Rahul", known: true }] });
  });
  it("settle both ways", () => {
    expect(p("Priya paid me 300")).toEqual({ kind: "settle", person: "Priya Sharma", amountP: 30000, direction: "they_paid" });
    expect(p("got 1,200 from Meera")).toEqual({ kind: "settle", person: "Meera", amountP: 120000, direction: "they_paid" });
    expect(p("I paid Rahul 450")).toEqual({ kind: "settle", person: "Rahul", amountP: 45000, direction: "i_paid" });
    expect(p("settle up with ananya")).toMatchObject({ kind: "settle", person: "Ananya", amountP: null });
  });
  it("count as", () => {
    expect(p("Mark H and M as one time")).toMatchObject({ kind: "count_as", as: "one_time", row: 553 });
    expect(p("YesMadam is regular")).toMatchObject({ kind: "count_as", as: "regular", row: 583 });
    expect(p("treat apple care mom as family")).toMatchObject({ kind: "count_as", as: "family", row: 575 });
    expect(p("mark zomato as one time")).toMatchObject({ kind: "unknown" });
  });
  it("add expense (a shop is not a friend)", () => {
    expect(p("Spent 250 on Swiggy by UPI")).toEqual({ kind: "add_expense", amountP: 25000, merchant: "Swiggy", category: null, payType: "UPI" });
    expect(p("I paid 120 to auto in cash")).toMatchObject({ kind: "add_expense", amountP: 12000, merchant: "Auto", payType: "Cash" });
    expect(p("add 80 for chai")).toMatchObject({ kind: "add_expense", amountP: 8000, merchant: "Chai" });
  });
  it("change", () => {
    expect(p("change Swiggy 250 to dining out")).toEqual({ kind: "change", row: 600, merchant: "Swiggy", field: "category", category: "food (dining out)" });
    expect(p("change swiggy amount to 320")).toMatchObject({ kind: "change", row: 601, field: "amount", amountP: 32000 });
    expect(p("change swiggy to spaceship")).toMatchObject({ kind: "unknown" });
  });
  it("budget", () => {
    expect(p("Set personal care budget to 6000")).toEqual({ kind: "budget", category: "personal care", limitP: 600000 });
    expect(p("set the wellness budget to six thousand")).toEqual({ kind: "budget", category: "personal care", limitP: 600000 });
    expect(p("budget for food delivery 11,200")).toEqual({ kind: "budget", category: "food & delivery", limitP: 1120000 });
  });
  it("open and search", () => {
    expect(p("show budget")).toMatchObject({ kind: "open", tab: "budget" });
    expect(p("take me to who owes me")).toMatchObject({ kind: "open", tab: "splits" });
    expect(p("show swiggy transactions")).toEqual({ kind: "search", query: "swiggy" });
    expect(p("balances")).toMatchObject({ kind: "open", tab: "balances" });
  });
  it("nonsense is never guessed", () => {
    expect(p("what's the weather")).toMatchObject({ kind: "unknown" });
    expect(p("")).toMatchObject({ kind: "unknown" });
  });
  it("describe says what will happen", () => {
    const f = (x: number) => `₹${x / 100}`;
    expect(describe(p("Split 600 dinner with Priya and Kabir"), f)).toBe("Split ₹600 “dinner” equally between you and Priya Sharma, Kabir (new)");
    expect(describe(p("YesMadam is regular"), f)).toBe("Count YesMadam (₹2435, 2026-12-05) as regular (every YesMadam payment)");
  });
});
