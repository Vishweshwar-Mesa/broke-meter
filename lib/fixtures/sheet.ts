/**
 * SYNTHETIC fixture in the exact doGet response shape. No real data: names, merchants, amounts and
 * order ids are invented. Used by tests and by USE_FIXTURE=true. "Today" for this fixture is 2026-11-14 IST.
 *
 * Hand-computed checks (asserted in tests):
 *   Nov 2026 consumption ₹13,461.17 gross, ₹13,362.17 after a ₹99 refund · Oct 2026 ₹15,004 · Oct brother's ₹2,298
 *   Splits owed to me ₹5,255 · I owe ₹4,300
 */
import type { SheetResponse } from "../schema";

const HSBC = "HSBC credit card xx1111";
const AXIS = "Axis Bank UPI (A/c XX2222)";
const UNKNOWN = "unknown (no bank alert email)";
const BLR = "his - Bengaluru";
const ONLINE = "his - online";
const BRO = "brother's (Hyderabad) - excluded";

// A date, B amount, C merchant, D category, E payment, F source, G notes, H split?, I with, J his share,
// K recoverable, L recovered, M status, N raw merchant, O attribution
type T = [string, number | string, string, string, string, string, string, string, string, number | string, number | string, number | string, string, string, string];
const tx: T[] = [
  ["2026-09-12", 1499, "Cultfit", "health", HSBC, "billing@example.test", "Cult membership", "N", "", "", "", "", "", "CULTFIT BLR", BLR],
  ["2026-09-23", 649, "Netflix", "subscriptions", HSBC, "info@example.test", "Netflix Standard", "", "", "", "", "", "", "NETFLIX.COM", ONLINE],
  ["2025-11-20", 1499, "Amazon Prime", "subscriptions", HSBC, "prime@example.test", "Prime annual", "", "", "", "", "", "", "AMAZON PRIME", ONLINE],
  ["2026-10-12", 1499, "Cultfit", "health", HSBC, "billing@example.test", "Cult membership", "", "", "", "", "", "", "CULTFIT BLR", BLR],
  ["2026-10-15", 449, "Swiggy", "food & delivery", HSBC, "orders@example.test", "Swiggy order 1001 · Restaurant: Meghana Foods", "", "", "", "", "", "", "SWIGGY*BLR", BLR],
  ["2026-10-16", 75, "Apple iCloud", "subscriptions", HSBC, "apple@example.test", "iCloud+ 50GB", "", "", "", "", "", "", "APPLE.COM/BILL", ONLINE],
  ["2026-10-17", 1800, "Zomato", "food & delivery", AXIS, "orders@example.test", "Zomato order 2001 · Restaurant: Truffles", "Y", "Arjun, Priya", 600, 1200, 600, "partially recovered", "ZOMATO", BLR],
  ["2026-10-18", 5000, "Self transfer", "transfers", AXIS, "alerts@example.test", "To savings", "", "", "", "", "", "", "IMPS", ""],
  ["2026-10-19", 1299, "Amazon", "excluded (brother's)", HSBC, "orders@example.test", "Order 000-111", "", "", "", "", "", "", "AMAZON", BRO],
  ["2026-10-20", 149, "Uber One", "subscriptions", HSBC, "uber@example.test", "Uber One membership", "", "", "", "", "", "", "UBER ONE", ONLINE],
  ["2026-10-21", 320, "Uber", "transport", AXIS, "uber@example.test", "Trip to office", "", "", "", "", "", "", "UBER", BLR],
  ["2026-10-22", 2450, "Toit", "food (dining out)", HSBC, "alerts@example.test", "Dinner at Toit", "Y", "Rohan", 1225, 1225, 0, "pending", "TOIT BREWPUB", BLR],
  ["2026-10-23", 649, "Netflix", "subscriptions", HSBC, "info@example.test", "Netflix Standard", "", "", "", "", "", "", "NETFLIX.COM", ONLINE],
  ["2026-10-24", 899, "BigBasket", "groceries", AXIS, "orders@example.test", "Weekly groceries", "", "", "", "", "", "", "BIGBASKET", BLR],
  ["2026-10-25", 1999, "Claude.ai", "subscriptions", HSBC, "billing@example.test", "Claude Pro USD 23.60", "", "", "", "", "", "", "CLAUDE.AI SUBSCRIPTION", ONLINE],
  ["2026-10-26", 380, "Swiggy", "food & delivery", HSBC, "orders@example.test", "Swiggy order 1002 · Restaurant: meghana  foods", "", "", "", "", "", "", "SWIGGY*BLR", BLR],
  ["2026-10-27", 3200, "Myntra", "shopping", UNKNOWN, "", "Jacket", "", "", "", "", "", "", "MYNTRA", "no order email - unverified"],
  ["2026-10-28", 260, "Zomato", "food & delivery", AXIS, "orders@example.test", "Zomato order 2002 · Restaurant: Truffles", "", "", "", "", "", "", "ZOMATO", "attribution pending - Hyderabad"],
  ["2026-10-29", 1200, "Social", "food (dining out)", HSBC, "alerts@example.test", "Team lunch at Social", "Y", "colleague", "", 600, 0, "pending", "SOCIAL", BLR],
  ["2026-10-30", 2100, "Croma", "shopping", HSBC, "orders@example.test", "Headphones", "", "", "", "", "", "", "CROMA", BLR],
  ["2026-10-31", 999, "Amazon", "shopping", HSBC, "orders@example.test", "Order 000-222", "", "", "", "", "", "", "AMAZON", BRO],
  ["2026-11-01", 449, "Swiggy", "food & delivery", HSBC, "orders@example.test", "Order 3003 from Empire Restaurant", "", "", "", "", "", "", "SWIGGY*BLR", BLR],
  ["2026-11-02", 6000, "IndiGo", "travel", HSBC, "booking@example.test", "BLR-HYD flight", "Y", "Arjun Kumar", 3000, 3000, 1000, "partially recovered", "INDIGO", BLR],
  ["2026-11-03", 540, "Uber", "transport", AXIS, "uber@example.test", "Airport drop", "", "", "", "", "", "", "UBER", BLR],
  ["2026-11-04", 999, "PVR", "entertainment", HSBC, "tickets@example.test", "Movie", "", "", "", "", "", "", "PVR CINEMAS", BLR],
  ["2026-11-05", 649, "Apollo Pharmacy", "health", AXIS, "orders@example.test", "Medicines", "", "", "", "", "", "", "APOLLO", BLR],
  ["2026-11-06", 499, "Swiggy Instamart", "groceries", AXIS, "orders@example.test", "Instamart order", "", "", "", "", "", "", "INSTAMART", BLR],
  ["2026-11-07", 150, "Corner store", "misc stuff", AXIS, "", "Snacks", "", "", "", "", "", "", "STORE", BLR],
  ["2026-11-08", "1,250.50", "BigBasket", "groceries", AXIS, "orders@example.test", "Monthly groceries", "", "", "", "", "", "", "BIGBASKET", BLR],
  ["not a date", 300, "Kirana", "other", AXIS, "", "Unknown date", "", "", "", "", "", "", "KIRANA", BLR],
  ["2026-11-10", 2600, "Swiggy", "food & delivery", HSBC, "orders@example.test", "Swiggy order 1003 · Restaurant: Empire Restaurant", "Y", "Priya, Meera", 866.67, 1733.33, 866.67, "partially recovered", "SWIGGY*BLR", BLR],
  ["2026-11-11", 449, "Urban Company", "personal care", AXIS, "orders@example.test", "Haircut", "", "", "", "", "", "", "URBANCLAP", BLR],
  ["2026-11-12", 160, "Rapido", "transport", AXIS, "", "Bike taxi", "", "", "", "", "", "", "RAPIDO", BLR],
  ["2026-11-12", 1549, "Cultfit", "health", HSBC, "billing@example.test", "Cult membership", "", "", "", "", "", "", "CULTFIT BLR", BLR],
  ["2026-11-13", 800, "Truffles", "food (dining out)", HSBC, "alerts@example.test", "Lunch at Truffles", "Y", "Neha", 400, 400, 0, "pending", "TRUFFLES", BLR],
  ["2026-11-14", 2500, "Decathlon", "shopping", UNKNOWN, "", "Running shoes", "", "", "", "", "", "", "DECATHLON", BLR],
];

// A date, B name, C description, D direction, E share, F settled, G balance, H txn row, I total, J paid by, K status
type S = [string, string, string, string, number, number, number, number | string, number, string, string];
const sp: S[] = [
  ["2026-10-17", "Arjun", "Zomato · Truffles", "", 600, 600, 0, 8, 1800, "Vishu", "paid"],
  ["2026-10-17", "Priya", "Zomato · Truffles", "", 600, 0, 600, 8, 1800, "Vishu", "pending"],
  ["2026-10-22", "Rohan", "Dinner at Toit", "owed to me", 1225, 0, 1225, 13, 2450, "Vishu", "pending"],
  ["2026-10-29", "", "Team lunch at Social", "", 600, 0, 600, 20, 1200, "Vishu", "pending"],
  ["2026-11-02", "Arjun Kumar", "IndiGo BLR-HYD", "", 3000, 1000, 2000, 24, 6000, "Vishu", "partially paid"],
  ["2026-11-10", "Priya", "Swiggy party", "", 866.67, 866.67, 0, 32, 2600, "Vishu", "paid"],
  ["2026-11-10", "Meera", "Swiggy party", "", 866.66, 866.66, 0, 32, 2600, "Vishu", "paid"],
  ["2026-10-25", "Rohan", "Concert tickets", "i owe", 1500, 0, 1500, "", 3000, "Rohan", "pending"],
  ["2026-11-05", "Kabir", "Goa stay", "I Owe ", 4000, 1500, 2500, "", 12000, "Kabir", "partially paid"],
  ["2026-11-08", "  priya  ", "Cab to airport", "i owe", 350, 350, 0, "", 700, "Priya", "paid"],
  ["2026-11-09", "?", "Movie night", "", 300, 0, 300, "", 900, "Vishu", "pending"],
  ["2026-11-11", "Ánanya", "Brunch", "", 500, 200, 300, "", 1000, "Vishu", "Paid"],
  ["2026-11-12", "Ananya", "Coffee", "i owe", 200, 0, 200, "", 400, "Ananya", "pending"],
  ["2026-11-12", "Sam", "Snacks", "i owe", 100, 0, 100, "", 200, "Vishu", "pending"],
  ["2026-11-13", "Dev", "Parking", "", 150, 0, 150, "", 300, "Dev", "pending"],
  ["2026-11-13", "arjun", "Chai", "", 80, 0, 80, "", 160, "Vishu", "pending"],
];

const FORMULA_G_ROWS = new Set([12]); // Splits row 12 ("Movie night") has G = E − F as a formula

export const FIXTURE_SHEET: SheetResponse = {
  ok: true,
  fetchedAt: "2026-11-14T10:20:00.000Z",
  writesEnabled: false,
  transactions: tx.map((v, i) => ({ row: i + 2, v })),
  income: {
    header: ["Date", "Amount", "Type", "From", "Notes"],
    rows: [
      { row: 2, v: ["2026-10-18", 600, "payback (split recovery)", "Arjun", "Zomato · Truffles"] },
      { row: 3, v: ["2026-11-01", 85000, "salary", "Employer", "October salary"] },
      { row: 4, v: ["2026-11-03", 1000, "Payback (Split Recovery)", "Arjun Kumar", "IndiGo"] },
      { row: 5, v: ["2026-11-10", 866.67, "payback (split recovery)", "Priya", "Swiggy party"] },
      { row: 6, v: ["2026-11-05", 99, "Refund", "Amazon", "Refund for a returned item"] },
    ],
  },
  splits: sp.map((v, i) => ({ row: i + 2, v, f: { B: false, F: false, G: FORMULA_G_ROWS.has(i + 2), K: false } })),
  pendingMirror: [{ row: 8, at: "2026-11-14T10:00:00.000Z", F: 866.66 }],
};

/** "Now" that matches the fixture (15:50 IST on 14 Nov 2026). */
export const FIXTURE_NOW = new Date("2026-11-14T10:20:00.000Z");
