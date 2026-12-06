import { describe, expect, it } from "vitest";
import { FEATURES, searchFeatures } from "./featureSearch";
import { parseSheet } from "./model";
import { FIXTURE_SHEET } from "./fixtures/sheet";

const model = parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" });
const ids = (q: string, a: Parameters<typeof searchFeatures>[1] = "app") => searchFeatures(q, a, null).map((h) => h.id);

describe("searchFeatures", () => {
  it("finds features by everyday words, best match first", () => {
    expect(ids("split a bill")[0]).toBe("splits");
    expect(ids("dark mode")[0]).toBe("settings");
    expect(ids("sign out")[0]).toBe("profile");
    expect(ids("upload statement")[0]).toBe("upload");
    expect(ids("salary")[0]).toBe("money-in");
    expect(ids("feature request")[0]).toBe("request");
    expect(ids("bug")[0]).toBe("problem");
    expect(ids("netflix")).toContain("subscriptions");
    expect(ids("bud")[0]).toBe("budget"); // prefix while typing
  });
  it("every word must match; empty or nonsense finds nothing", () => {
    expect(ids("")).toEqual([]);
    expect(ids("   ")).toEqual([]);
    expect(ids("zzzz")).toEqual([]);
    expect(ids("budget zzzz")).toEqual([]);
  });
  it("only offers what this person can use", () => {
    expect(ids("share link", "app")).not.toContain("share");
    expect(ids("share link", "owner")).toContain("share");
    expect(ids("upload", "owner")).not.toContain("upload");
    expect(ids("request", "demo")).not.toContain("request");
    expect(ids("pilot", "app")).not.toContain("pilot");
  });
  it("adds jumps into your data: matching transactions and people", () => {
    const hits = searchFeatures("swiggy", "owner", model);
    const t = hits.find((h) => h.id === "data:txns")!;
    expect(t.action).toEqual({ kind: "feed_search", query: "swiggy" });
    expect(t.where).toMatch(/^\d+ found$/);
    const name = model.splits.find((s) => s.name)!.name;
    expect(searchFeatures(name.slice(0, 3), "owner", model).some((h) => h.id === `data:person:${name}`)).toBe(true);
    expect(searchFeatures("s", "owner", model).some((h) => h.id === "data:txns")).toBe(false); // 1 letter: features only
  });
  it("every feature has a unique id and words", () => {
    expect(new Set(FEATURES.map((f) => f.id)).size).toBe(FEATURES.length);
    expect(FEATURES.every((f) => f.words.length > 5)).toBe(true);
  });
});

describe("help in search", () => {
  it("finds FAQ answers and the help pages", () => {
    const hits = searchFeatures("delete my data", "app", null);
    expect(hits.some((h) => h.id === "faq:delete" && h.action.kind === "href" && h.action.href === "/faq#delete")).toBe(true);
    expect(searchFeatures("faq", "demo", null)[0]!.id).toBe("faq");
    expect(searchFeatures("what can", "app", null).map((h) => h.id)).toContain("features");
  });
});
