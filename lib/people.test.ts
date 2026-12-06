import { describe, expect, it } from "vitest";
import { FIXTURE_SHEET } from "./fixtures/sheet";
import { parseSheet } from "./model";
import { buildPeople, contactsPickerSupported, mergeRows, suggestName } from "./people";

const splits = () => parseSheet(structuredClone(FIXTURE_SHEET), { userName: "Vishu" }).splits;

describe("people list", () => {
  it("dedupes by normalised key, most frequent casing, sorted by use count then recency", () => {
    const people = buildPeople(splits(), "Vishu");
    expect(people.map((p) => [p.name, p.uses])).toEqual([
      ["Priya", 4],
      ["Ananya", 3],
      ["Rohan", 3],
      ["Arjun", 2],
      ["Kabir", 2],
      ["Dev", 1],
      ["Sam", 1],
      ["Meera", 1],
      ["Arjun Kumar", 1],
    ]);
  });
  it("excludes my own name (any casing) and placeholders", () => {
    const names = buildPeople(splits(), "  VISHU ").map((p) => p.key);
    expect(names).not.toContain("vishu");
    expect(names).not.toContain("?");
    expect(names).not.toContain("");
  });
});

describe("did you mean", () => {
  const people = buildPeople(splits(), "Vishu");
  it("normalised match suggests the known casing; exact match needs no suggestion", () => {
    expect(suggestName("  priya ", people)).toEqual({ name: "Priya", kind: "same" });
    expect(suggestName("ánanya", people)).toEqual({ name: "Ananya", kind: "same" });
    expect(suggestName("Priya", people)).toBeNull();
  });
  it("first-name / prefix matches", () => {
    expect(suggestName("Kabir Singh", people)).toEqual({ name: "Kabir", kind: "prefix" });
    expect(suggestName("Mee", people)).toEqual({ name: "Meera", kind: "prefix" });
    expect(suggestName("Ro", people)).toBeNull(); // too short to guess
    expect(suggestName("Zed", people)).toBeNull();
    expect(suggestName("   ", people)).toBeNull();
  });
});

describe("contacts picker", () => {
  it("is shown only when the Contact Picker API exists", () => {
    expect(contactsPickerSupported({ contacts: {} }, { ContactsManager: function () {} })).toBe(true);
    expect(contactsPickerSupported({}, {})).toBe(false); // iPhone / desktop: hidden, no error
    expect(contactsPickerSupported(undefined, undefined)).toBe(false);
  });
});

describe("merge rows", () => {
  it("selects every row whose normalised B matches", () => {
    expect(mergeRows(splits(), "arjun").map((s) => s.row)).toEqual([2, 17]);
    expect(mergeRows(splits(), "ananya").map((s) => s.row)).toEqual([13, 14]);
  });
});
