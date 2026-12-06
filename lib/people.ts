/**
 * People list derived from the sheet (spec §5 "People list and name consistency"). No separate storage.
 * Every distinct non-blank B plus every distinct J on "i owe" rows, excluding my own name and
 * placeholders, deduped by nameKey, shown in the most frequent casing, sorted by use count then recency.
 */
import type { SplitRow } from "./model";
import { casingScore, isPlaceholderName, nameKey, normText } from "./text";
import { isNamePrefix } from "./rules";

export type Person = { key: string; name: string; uses: number; lastDate: string };

export function buildPeople(splits: SplitRow[], userName = "Vishu"): Person[] {
  const me = nameKey(userName);
  const acc = new Map<string, { uses: number; lastDate: string; casings: Map<string, number> }>();
  const add = (raw: string, date: string) => {
    const name = normText(raw);
    const key = nameKey(name);
    if (!key || key === me || isPlaceholderName(name)) return;
    const e = acc.get(key) ?? { uses: 0, lastDate: "", casings: new Map() };
    e.uses++;
    if (date > e.lastDate) e.lastDate = date;
    e.casings.set(name, (e.casings.get(name) ?? 0) + 1);
    acc.set(key, e);
  };
  for (const s of splits) {
    add(s.name, s.date ?? "");
    if (s.direction === "i_owe") add(s.paidBy, s.date ?? "");
  }
  const people: Person[] = [...acc.entries()].map(([key, e]) => ({
    key,
    name: [...e.casings.entries()].sort((a, b) => b[1] - a[1] || casingScore(b[0]) - casingScore(a[0]) || a[0].localeCompare(b[0]))[0][0],
    uses: e.uses,
    lastDate: e.lastDate,
  }));
  return people.sort((a, b) => b.uses - a.uses || b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name));
}

export type Suggestion = { name: string; kind: "same" | "prefix" };

/**
 * "Did you mean <name>?" for typed text. Same normalised key → that person (if the casing differs).
 * First-name / prefix match in either direction ("arjun" ↔ "Arjun Kumar", "arj" → "Arjun Kumar"
 * only as a typed prefix of at least 3 letters) → the best-used person. Returns null when nothing fits
 * or the text already equals a known name exactly.
 */
export function suggestName(typed: string, people: Person[]): Suggestion | null {
  const text = normText(typed);
  const key = nameKey(text);
  if (!key) return null;
  const same = people.find((p) => p.key === key);
  if (same) return same.name === text ? null : { name: same.name, kind: "same" };
  const hit = people.find(
    (p) => isNamePrefix(key, p.key) || isNamePrefix(p.key, key) || (key.length >= 3 && p.key.startsWith(key)),
  );
  return hit ? { name: hit.name, kind: "prefix" } : null;
}

/** Contacts picker support (Android Chrome over HTTPS). Hidden elsewhere, no error. Name only. */
export function contactsPickerSupported(nav: unknown, win: unknown): boolean {
  return !!nav && typeof nav === "object" && "contacts" in nav && !!win && typeof win === "object" && "ContactsManager" in win;
}

/** Rows a "Merge into <canonical>" action renames: every row whose normalised B equals `fromKey`. */
export function mergeRows(splits: SplitRow[], fromKey: string): SplitRow[] {
  return splits.filter((s) => !s.unnamed && nameKey(s.name) === fromKey);
}

/** Unnamed rows of the same event (for "use for all unnamed rows of this event"). */
export function unnamedRowsOfEvent(splits: SplitRow[], eventKey: string, keyOf: (s: SplitRow) => string): SplitRow[] {
  return splits.filter((s) => s.unnamed && keyOf(s) === eventKey);
}
