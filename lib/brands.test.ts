import { describe, expect, it } from "vitest";
import { brandOf, cleanPlace } from "./brands";

const T = (merchant: string, notes = "", category = "food & delivery", rawMerchant = "") => ({ merchant, notes, category, rawMerchant });

describe("brands", () => {
  it("food: restaurant from the order notes, cleaned", () => {
    expect(brandOf(T("Swiggy", "Swiggy delivery order 123456789 @ Domino's Pizza"))).toBe("Domino's Pizza");
    expect(brandOf(T("Swiggy", "Swiggy delivery order 1 @ Sansho by ITC Master Chef NO"))).toBe("Sansho by ITC Master Chef");
    expect(brandOf(T("Swiggy", "Swiggy delivery order 1 @ Vedhas Dolphin Restaurant H NO | for mom"))).toBe("Vedhas Dolphin Restaurant");
    expect(brandOf(T("Swiggy", "Swiggy dineout order 1 @ Plan B", "food (dining out)"))).toBe("Plan B");
    expect(brandOf(T("Swiggy", "Swiggy order 1002 · Restaurant: Meghana Foods"))).toBe("Meghana Foods");
    expect(brandOf(T("Zomato - Punugullu & Co"))).toBe("Punugullu & Co");
  });
  it("food: restaurant not recorded → says so, per platform", () => {
    expect(brandOf(T("Swiggy", "Swiggy delivery order 123456789"))).toBe("Swiggy · restaurant not recorded");
    expect(brandOf(T("Swiggy", "no matching Swiggy order email found; HSBC alert"))).toBe("Swiggy · restaurant not recorded");
    expect(brandOf(T("Zomato"))).toBe("Zomato · restaurant not recorded");
  });
  it("food apps that are the brand themselves, and plain restaurants", () => {
    expect(brandOf(T("CTRLX Technologies (Ownly)", "CTRLX = Ownly food delivery app"))).toBe("Ownly");
    expect(brandOf(T("Swish", ""))).toBe("Swish");
    expect(brandOf(T("Cream Stone", ""))).toBe("Cream Stone");
    expect(brandOf(T("SmartQ (office cafeteria)", ""))).toBe("SmartQ");
  });
  it("other categories: known brands and cleaned merchants", () => {
    expect(brandOf(T("Apple (iCloud+ 50GB)", "", "subscriptions"))).toBe("Apple");
    expect(brandOf(T("Anthropic* Claude Sub", "", "subscriptions"))).toBe("Claude");
    expect(brandOf(T("Uber One (monthly)", "", "subscriptions"))).toBe("Uber");
    expect(brandOf(T("Amazon (likely Prime membership)", "", "subscriptions"))).toBe("Amazon");
    expect(brandOf(T("Swiggy Instamart", "Swiggy instamart order 1 @ Swiggy Instamart (order email total…)", "groceries"))).toBe("Swiggy Instamart");
    expect(brandOf(T("Munchmart Technologies", "", "other"))).toBe("Munchmart");
    expect(brandOf(T("Bloombay Enterprises P", "", "other"))).toBe("Bloombay");
    expect(brandOf(T("Medisys Pharmacy", "", "health"))).toBe("Medisys Pharmacy");
    expect(brandOf(T("UPI: Anand", "", "food (dining out)"))).toBe("Anand");
  });
  it("cleanPlace", () => {
    expect(cleanPlace("A2B - Adyar Ananda Bhavan No")).toBe("A2B - Adyar Ananda Bhavan");
    expect(cleanPlace(" Swiggy Instamart (order email total Rs 1)")).toBe("Swiggy Instamart");
  });
});
