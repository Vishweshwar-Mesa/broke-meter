import { describe, expect, it } from "vitest";
import { formatINR, groupIndian, toPaise } from "./money";
import { addMonths, diffDays, istDate, istMinutes, parseDateCell, weekStart, weekday } from "./dates";
import { isPlaceholderName, nameKey } from "./text";

describe("money", () => {
  it("parses tolerant amounts into paise", () => {
    expect(toPaise("1,250.50")).toBe(125050);
    expect(toPaise("₹ 1,00,000")).toBe(10000000);
    expect(toPaise("INR 99")).toBe(9900);
    expect(toPaise("")).toBe(0);
    expect(toPaise(null)).toBe(0);
    expect(toPaise(1.005)).toBe(101);
    expect(toPaise("abc")).toBeNaN();
  });
  it("formats INR with Indian grouping, paise only when non-zero", () => {
    expect(groupIndian(1234567)).toBe("12,34,567");
    expect(formatINR(12345600)).toBe("₹1,23,456");
    expect(formatINR(502875)).toBe("₹5,028.75");
    expect(formatINR(500)).toBe("₹5");
    expect(formatINR(5)).toBe("₹0.05");
    expect(formatINR(-27500)).toBe("−₹275");
    expect(formatINR(27500, { signed: true })).toBe("+₹275");
    expect(formatINR(0, { signed: true })).toBe("₹0");
  });
});

describe("dates", () => {
  it("parses string and Date cells as IST calendar dates (no UTC shift)", () => {
    expect(parseDateCell("2026-11-14")).toBe("2026-11-14");
    expect(parseDateCell(" 2026-11-14T23:59:00 ")).toBe("2026-11-14");
    expect(parseDateCell("14/11/2026")).toBe("2026-11-14");
    expect(parseDateCell("31/02/2026")).toBeNull();
    expect(parseDateCell("not a date")).toBeNull();
    expect(parseDateCell(42)).toBeNull();
    // 20:00 UTC on 13 Nov is 01:30 IST on 14 Nov.
    expect(parseDateCell(new Date("2026-11-13T20:00:00Z"))).toBe("2026-11-14");
    expect(parseDateCell(new Date("invalid"))).toBeNull();
  });
  it("IST clock and calendar helpers", () => {
    expect(istDate(new Date("2026-11-13T18:30:00Z"))).toBe("2026-11-14");
    expect(istMinutes(new Date("2026-11-14T16:30:00Z"))).toBe(22 * 60);
    expect(weekday("2026-11-16")).toBe(0); // Monday
    expect(weekday("2026-11-15")).toBe(6); // Sunday
    expect(weekStart("2026-11-15")).toBe("2026-11-09");
    expect(diffDays("2026-10-17", "2026-11-14")).toBe(28);
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
});

describe("text", () => {
  it("normalises name keys and detects placeholders", () => {
    expect(nameKey("  Ánanya  ")).toBe("ananya");
    expect(nameKey("Arjun   KUMAR")).toBe("arjun kumar");
    for (const p of ["", " ", "?", "Unassigned", "TBD", "-"]) expect(isPlaceholderName(p)).toBe(true);
    expect(isPlaceholderName("Arjun")).toBe(false);
  });
});

describe("ui helpers", () => {
  it("axis ticks in rupees", async () => {
    const { compactRupees } = await import("./money");
    expect([5000, 95000, 150000, 1200000, 12000000].map(compactRupees)).toEqual(["50", "950", "1.5k", "12k", "1.2L"]);
  });
  it("date label adds the year only when it differs", async () => {
    const { dateLabel } = await import("./dates");
    expect(dateLabel("2026-11-20", "2026-11-14")).toBe("20 Nov");
    expect(dateLabel("2025-11-20", "2026-11-14")).toBe("20 Nov 2025");
  });
});
