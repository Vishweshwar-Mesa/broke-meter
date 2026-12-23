/**
 * Splits H can go stale when Transactions rows move (23 Dec: eight duplicates deleted, 52 Splits rows kept the
 * old numbers). linkSplits resolves the bill by order id, date, name and amount (Instinct's rule), read-only.
 */
import { describe, expect, it } from "vitest";
import { parseSheet } from "./model";
import { linkSplits } from "./rules";
import type { RawSheet } from "./schema";

// Transactions A–O: date, amount, merchant, category, payment, raw, notes, H split, I with, J mine, K recoverable, L, M, N, O.
const T = (row: number, date: string, amt: number, merchant: string, k: number, notes = "", split = "Y") => ({ row, v: [date, amt, merchant, "food & delivery", "HSBC UPI", "", notes, split, "x", amt - k, k, 0, k, "", ""] });
// Splits A–K: date, name, description, direction, share, settled, balance, H link, note, paid by, status.
const S = (row: number, date: string, name: string, desc: string, share: number, h: number) => ({ row, v: [date, name, desc, "owes me", share, 0, share, h, "", "Vishu", "pending"] });

const raw = {
  fetchedAt: "2026-12-23T12:00:00Z",
  writesEnabled: false,
  transactions: [
    T(615, "2026-12-10", 770, "Swish", 513.34, "Swish order 3924-881002-9258"),
    T(617, "2026-12-10", 628, "Swiggy (RNR Biryani)", 418.66, "Swiggy order 255885407129849"),
    T(649, "2026-12-14", 95, "Bannerghatta pharmacy", 95),
    T(651, "2026-12-14", 2393, "Bannerghatta pharmacy", 2393),
    T(687, "2026-12-18", 809, "Corner House Ice Cream", 645),
    T(688, "2026-12-18", 152, "Corner House Ice Cream", 152),
    T(691, "2026-12-19", 1086, "Swiggy (Mulbagal Dosa Corner)", 935),
    T(693, "2026-12-19", 798.23, "Zepto", 798.23, "Zepto order PPIMRBLEF40110"),
    T(694, "2026-12-19", 1747, "Zepto", 908),
    T(700, "2026-12-19", 55, "Uber", 0, "", "N"),
  ],
  income: { header: [], rows: [] },
  incomeMissing: true,
  splits: [
    S(207, "2026-12-10", "Namratha", "Swiggy order 255885407129849 (RNR Biryani)", 209.33, 619), // H now a different row
    S(214, "2026-12-10", "Manaswini", "Swish order 3924-881002-9258", 256.67, 617), // H points at the same-day RNR bill
    S(176, "2026-12-14", "Namratha", "Bannerghatta pharmacy 95, Dec 14 00:58", 95, 651), // same name, same day: amount decides
    S(178, "2026-12-14", "Namratha", "Bannerghatta pharmacy 2,393, Dec 14 01:12", 2393, 653),
    S(192, "2026-12-18", "Anant", "Corner House Ice Cream, Dec 18", 152, 692),
    S(193, "2026-12-18", "Charu", "Corner House Ice Cream, Dec 18", 100, 691), // H = Mulbagal Dosa Corner, a day later
    S(194, "2026-12-18", "Sarlana", "Corner House Ice Cream, Dec 18", 145, 691),
    S(195, "2026-12-18", "Sagar", "Corner House Ice Cream, Dec 18", 250, 691),
    S(196, "2026-12-18", "Radhika", "Corner House Ice Cream, Dec 18", 150, 691),
    S(200, "2026-12-19", "Ananya", "Zepto order PPIMRBLEF40110 (Nivia football)", 798.23, 697),
    S(201, "2026-12-19", "Namratha", "Zepto order (speaker and lamp)", 908, 694), // H right: kept
  ],
} as unknown as RawSheet;

const L = linkSplits(parseSheet(raw, { userName: "Vishu" }));
const bill = (splitRow: number) => L.get(splitRow)?.row;

describe("Splits links after Transactions rows moved", () => {
  it("an order id (digits, dashed or letters-and-digits) finds the bill whatever H says", () => {
    expect(bill(207)).toBe(617);
    expect(bill(214)).toBe(615);
    expect(bill(200)).toBe(693);
  });
  it("a stale H on a split bill a day apart with a different name is not trusted", () => {
    for (const r of [193, 194, 195, 196]) expect(bill(r)).toBe(687);
  });
  it("two same-name bills on one day: an exact share takes its bill, the rest take the bill whose K equals their sum", () => {
    expect(bill(192)).toBe(688);
    expect(bill(176)).toBe(649);
    expect(bill(178)).toBe(651);
  });
  it("a correct H is kept", () => {
    expect(bill(201)).toBe(694);
  });
});
