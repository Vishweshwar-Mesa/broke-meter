import { describe, expect, it } from "vitest";
import { parseCategory } from "./model";
import { categoryColorKey, isKnownCategory } from "./categories";

describe("categories (owner, 17 Nov)", () => {
  it("quick commerce is its own category with a colour", () => {
    expect(isKnownCategory("quick commerce")).toBe(true);
    expect(categoryColorKey("quick commerce")).toBe("quick-commerce");
    expect(parseCategory("Quick Commerce")).toEqual({ category: "quick commerce", sub: null });
  });
  it("ice cream is a subcategory inside food, so food totals stay right", () => {
    expect(parseCategory("food & delivery - ice cream")).toEqual({ category: "food & delivery", sub: "ice cream" });
    expect(parseCategory("food (dining out) - ice cream")).toEqual({ category: "food (dining out)", sub: "ice cream" });
  });
  it("existing forms still work; unknown bases are not split", () => {
    expect(parseCategory("local travel - cabs")).toEqual({ category: "local travel", sub: "cabs" });
    expect(parseCategory("transport > cabs")).toEqual({ category: "local travel", sub: "cabs" });
    expect(parseCategory("ice cream")).toEqual({ category: "food & delivery", sub: "ice cream" }); // owner: ice cream is a food subcategory, even written alone
    expect(parseCategory("snacks - chips")).toEqual({ category: "snacks - chips", sub: null });
  });
});
