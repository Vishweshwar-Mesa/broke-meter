/** Text normalisation shared by every rule (mirrors Code.gs normText/normLower/nameKey). */

export function normText(v: unknown): string {
  return v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim();
}

export function normLower(v: unknown): string {
  return normText(v).toLowerCase();
}

/** Name key: trim, collapse spaces, lowercase, strip diacritics ("  Ánanya " → "ananya"). */
export function nameKey(v: unknown): string {
  return normLower(v).normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Placeholder values that mean "no name yet" in Splits B (assumed until step 8 records the live form). */
const PLACEHOLDERS = new Set(["", "?", "??", "-", "--", "na", "n/a", "unassigned", "unknown", "tbd", "name?", "someone"]);

export function isPlaceholderName(v: unknown): boolean {
  return PLACEHOLDERS.has(nameKey(v));
}

/** Capitalisation score used to break casing ties: "Arjun Kumar" beats "arjun kumar". */
export function casingScore(name: string): number {
  return name.split(" ").filter((w) => /^\p{Lu}/u.test(w)).length;
}
