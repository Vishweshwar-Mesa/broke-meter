/**
 * Brand of a transaction (owner: "categorise into brands, not just the bigger bracket").
 *  1. Food orders: the restaurant from the notes ("… order 123 @ Domino's Pizza", "Restaurant: X", "from X")
 *     or from a "Platform - Restaurant" merchant ("Zomato - Punugullu & Co").
 *  2. Known brands by keyword (Apple, Claude, Uber, Amazon, Swiggy Instamart, Ownly, …).
 *  3. Otherwise the merchant, without "(…)" notes and company suffixes.
 * When a delivery app's restaurant isn't recorded: "<Platform> · restaurant not recorded".
 */
import type { Txn } from "./model";
import { normText } from "./text";

const KNOWN: Array<[RegExp, string]> = [
  [/swiggy\s*instamart|\binstamart\b/i, "Swiggy Instamart"],
  [/\bicloud\b|\bapple\b/i, "Apple"],
  [/\bclaude\b|anthropic/i, "Claude"],
  [/\buber\b/i, "Uber"],
  [/\bamazon\b/i, "Amazon"],
  [/\bnetflix\b/i, "Netflix"],
  [/\bspotify\b/i, "Spotify"],
  [/\bctrl\s*x\b|\bctrlx\b|\bownly\b/i, "Ownly"],
  [/\bswish\b/i, "Swish"],
  [/\bzepto\b/i, "Zepto"],
  [/\bblinkit\b/i, "Blinkit"],
  [/\bbigbasket\b/i, "BigBasket"],
  [/\bpvr\b/i, "PVR"],
  [/\bcinepolis\b/i, "Cinepolis"],
  [/\bmunchmart\b/i, "Munchmart"],
  [/\bsmartq\b/i, "SmartQ"],
  [/\bmakemytrip\b/i, "MakeMyTrip"],
  [/\bola\b|olacabs/i, "Ola"],
  [/\brapido\b/i, "Rapido"],
  [/\bmyntra\b/i, "Myntra"],
  [/\bflipkart\b/i, "Flipkart"],
];

const DELIVERY = /^(swiggy|zomato|eatsure|magicpin|ownly|swish)\b/i;

/** "Sansho by ITC Master Chef NO" / "Vedhas Dolphin Restaurant H NO | for mom" → clean restaurant name. */
export function cleanPlace(raw: string): string {
  return normText(
    raw
      .split("|")[0]
      .replace(/\(.*$/, "")
      .replace(/\s+(?:h\s*)?no\.?\s*$/i, "")
      .replace(/[\s,.;:-]+$/, ""),
  );
}

function stripCompany(s: string): string {
  return normText(
    s
      .replace(/^(?:upi|imps|neft|pos)\s*[:\-]\s*/i, "")
      .replace(/\(.*?\)/g, "")
      .replace(/\*.*$/, "")
      .replace(/\b(technologies|technology|private|pvt|ltd|limited|enterprises?|llp|inc|india|p)\b\.?/gi, "")
      .replace(/[\s,.-]+$/, ""),
  );
}

export function brandOf(t: Pick<Txn, "merchant" | "rawMerchant" | "notes" | "category">): string {
  const notes = t.notes ?? "";
  const at = /@\s*([^@]+)$/.exec(notes)?.[1] ?? /restaurant\s*[:\-–]\s*([^|·;\n]+)/i.exec(notes)?.[1] ?? /\b(?:order|dinner|lunch)\b[^@]*?\bfrom\s+([^|·;,\n(]+)/i.exec(notes)?.[1];
  const place = at ? cleanPlace(at) : "";
  const dash = /^(swiggy|zomato|eatsure|magicpin)\s*[-–:]\s*(.+)$/i.exec(normText(t.merchant));
  if (dash) return cleanPlace(dash[2]);
  const isFood = t.category === "food & delivery" || t.category === "food (dining out)";
  if (isFood && place && !DELIVERY.test(place)) return place;
  const hay = `${t.merchant} | ${t.rawMerchant}`;
  const known = KNOWN.find(([re]) => re.test(hay))?.[1];
  if (isFood && (known === undefined ? DELIVERY.test(normText(t.merchant)) : ["Swish", "Ownly"].indexOf(known) < 0 && /swiggy|zomato/i.test(hay))) {
    const platform = /zomato/i.test(hay) ? "Zomato" : /swiggy/i.test(hay) ? "Swiggy" : normText(t.merchant);
    return `${platform} · restaurant not recorded`;
  }
  if (known) return known;
  return stripCompany(t.merchant) || stripCompany(t.rawMerchant) || "Unknown";
}
