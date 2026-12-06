import { describe, expect, it } from "vitest";
import { paymentAccount, paymentAccounts, paymentType, paymentTypeTotals } from "./payments";

describe("payment accounts", () => {
  it("maps the owner's real payment-method spellings to accounts", () => {
    const L = (s: string) => paymentAccount(s).label;
    expect(L("HSBC credit card xx1111")).toBe("HSBC Credit ·1111");
    expect(L("HSBC debit card 2222")).toBe("HSBC Debit ·2222");
    expect(L("Axis credit card xx3333")).toBe("Axis Credit ·3333");
    expect(L("HSBC Credit ·4417")).toBe("HSBC Credit ·4417"); // the app's own label, as Instinct now writes it
    expect(L("Axis Bank UPI (A/c XX4444)")).toBe("Axis UPI");
    expect(L("UPI autopay (someone@okaxis)")).toBe("Axis UPI");
  });
  it("puts sources the alert doesn't name into one bucket, keeping the reason", () => {
    const R = (s: string) => paymentAccount(s);
    expect(R("BBPS")).toMatchObject({ key: "not-shown", reason: "bill payment (BBPS)" });
    expect(R("BBPS (source account not visible in alerts)")).toMatchObject({ key: "not-shown", reason: "bill payment (BBPS)" });
    expect(R("MB/IB payment #ABC123")).toMatchObject({ key: "not-shown", reason: "net banking" });
    expect(R("card on file with Apple")).toMatchObject({ key: "card-unknown", kind: "card", reason: "card saved with Apple" }); // a card, type not shown
    expect(R("UPI autopay")).toMatchObject({ key: "not-shown", reason: "UPI autopay" });
    expect(R("unknown (no bank alert email yet)")).toMatchObject({ key: "not-shown", reason: "no bank alert email" });
    expect(R("")).toMatchObject({ key: "not-shown" });
  });
  it("lists accounts by use with 'Account not shown' last", () => {
    const list = paymentAccounts(["BBPS", "HSBC credit card xx1111", "HSBC credit card xx1111", "Axis Bank UPI (A/c XX4444)", "UPI autopay (a@okaxis)"]);
    expect(list.map((a) => [a.label, a.count])).toEqual([["Axis UPI", 2], ["HSBC Credit ·1111", 2], ["Account not shown", 1]]);
  });
});

describe("payment types (owner: Cash, UPI, Cards)", () => {
  it.each([
    ["HSBC credit card xx1111", "credit"],
    ["HSBC Debit Card XX2222", "debit"],
    ["Axis Bank UPI (A/c XX4444)", "upi"],
    ["UPI autopay (a@okaxis)", "upi"],
    ["Cash", "cash"],
    ["paid in cash", "cash"],
    ["card on file with Apple", "card"],
    ["BBPS", "bank"],
    ["MB/IB", "bank"],
    ["unknown (no bank alert email)", "unknown"],
    ["", "unknown"],
    ["Credit card", "credit"],
    ["POS 4111XXXX DECATHLON", "debit"],
  ])("%s → %s", (raw, t) => expect(paymentType(raw)).toBe(t));
  it("totals by type in a fixed order, empty types left out", () => {
    const t = paymentTypeTotals([{ payment: "Cash", p: 100 }, { payment: "HSBC credit card xx1111", p: 500 }, { payment: "Axis UPI", p: 50 }, { payment: "Axis UPI", p: 25 }]);
    expect(t.map((x) => [x.id, x.p, x.count])).toEqual([["upi", 75, 2], ["credit", 500, 1], ["cash", 100, 1]]);
  });
});

describe("plain UPI without a bank", () => {
  it("is 'UPI, bank not shown', not autopay; real autopay keeps its label", async () => {
    const { paymentAccount } = await import("./payments");
    expect(paymentAccount("UPI (via Zomato Dining)").reason).toBe("UPI, bank not shown");
    expect(paymentAccount("UPI autopay").reason).toBe("UPI autopay");
  });
});
