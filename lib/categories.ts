/** Categories (spec §5) and their colour token keys (CSS variables --cat-<key>, Tailwind bg-cat-<key>). */
export const CATEGORIES = [
  "food & delivery",
  "food (dining out)",
  "groceries",
  "quick commerce",
  "travel",
  "local travel",
  "shopping",
  "entertainment",
  "health",
  "personal care",
  "subscriptions",
  "other",
  "transfers",
  "excluded (brother's)",
] as const;

export const TRANSFERS = "transfers";
export const BROTHERS = "excluded (brother's)";
export const FOOD_DELIVERY = "food & delivery";
export const DINING_OUT = "food (dining out)";
export const LOCAL_TRAVEL = "local travel";
export const QUICK_COMMERCE = "quick commerce";

const COLOR_KEY: Record<string, string> = {
  "food & delivery": "food-delivery",
  "food (dining out)": "dining-out",
  groceries: "groceries",
  "quick commerce": "quick-commerce",
  travel: "travel",
  "local travel": "transport",
  shopping: "shopping",
  entertainment: "entertainment",
  health: "health",
  "personal care": "personal-care",
  subscriptions: "subscriptions",
  other: "other",
};

/** Token key for a category, or null for unknown (UI renders a neutral hatch). */
export function categoryColorKey(category: string): string | null {
  return COLOR_KEY[category] ?? null;
}

export function isKnownCategory(category: string): boolean {
  return (CATEGORIES as readonly string[]).includes(category);
}

/** Display name: first letter capitalised ("local travel" → "Local travel"). */
export function categoryLabel(category: string): string {
  return category ? category.charAt(0).toUpperCase() + category.slice(1) : "Other";
}

/**
 * Subcategories, derived from the merchant (merchant C + raw merchant N) unless the sheet says one
 * explicitly ("local travel - cabs"). Owner: Uber rides → Local travel → Cabs. Uber One (membership)
 * stays in subscriptions because only local-travel rows get a subcategory.
 */
export const SUBCATEGORY_RULES: Record<string, Array<[RegExp, string]>> = {
  "local travel": [
    [/\b(uber|ola|olacabs|rapido|blusmart|namma\s*yatri|meru|indrive|quick\s*ride)\b|\bcab\b|\btaxi\b/i, "cabs"],
    [/charg|\bev\b|fuel|petrol|diesel|indian\s*oil|iocl|bpcl|hpcl|bharat\s*petroleum|tata\s*power/i, "EV charging & fuel"],
    [/metro|bmtc|\bbus\b|\bauto\b|train|railway/i, "metro, bus & auto"],
    [/parking|fastag|\btoll/i, "parking & tolls"],
  ],
};

export function subcategoryOf(category: string, merchant: string, rawMerchant: string, explicit?: string | null): string | null {
  if (explicit) return explicit;
  const rules = SUBCATEGORY_RULES[category];
  if (!rules) return null;
  const hay = `${merchant} | ${rawMerchant}`;
  return rules.find(([re]) => re.test(hay))?.[1] ?? "other";
}
