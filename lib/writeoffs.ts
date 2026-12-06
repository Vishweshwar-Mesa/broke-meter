/**
 * App-only write-offs: a bill the owner no longer expects to recover is treated as settled in the app.
 * Stored in KV (never in the sheet), keyed by row identity so a reused row number never inherits it.
 */
import type { Model, SplitRow } from "./model";
import { normLower, normText } from "./text";
import { toPaise } from "./money";

/** Row identity: sheet row + expense date (A) + description (C) + share (E). */
export function rowIdentity(s: Pick<SplitRow, "row" | "v">): string {
  const v = s.v ?? [];
  return [s.row, normText(v[0]), normLower(v[2]), toPaise(v[4])].join("|");
}

/** Returns a model whose written-off rows have outstanding 0 and `writtenOff: true`. Pure. */
export function applyWriteOffs(model: Model, ids: ReadonlySet<string>): Model {
  if (!ids.size) return model;
  return {
    ...model,
    splits: model.splits.map((s) => (ids.has(rowIdentity(s)) ? { ...s, outstandingP: 0, writtenOff: true } : s)),
  };
}

/** Add or remove identities; returns the new sorted, de-duplicated list (capped). */
export function updateWriteOffs(current: string[], ids: string[], undo: boolean): string[] {
  const set = new Set(current);
  for (const id of ids) {
    if (undo) set.delete(id);
    else set.add(id);
  }
  return [...set].sort().slice(-1000);
}
