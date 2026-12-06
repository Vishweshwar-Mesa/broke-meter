/**
 * For users whose own assistant fills their sheet (owner decision, 25 Nov, Part B): assistant-written rows count
 * straight away, but the user is shown what's new since they last looked, and told when rows need fixing or the
 * assistant seems to have stopped. Rows the app can't read (no readable date, no rupee amount) are already out of
 * totals until fixed; this only makes that visible. Pure; the "seen" marker lives on the device.
 */
import type { ISODate } from "./dates";
import type { Model, Txn } from "./model";
import { fixRequest, quickPrompts, type SheetHealth } from "./assistantSetup";

export type NewRows = { rows: Txn[]; countedP: number; heldOut: number; maxRow: number };

/** Rows after the last one the user marked as looked at. null seen = first visit: nothing is "new" yet. */
export function newSince(model: Model, seenRow: number | null): NewRows {
  const maxRow = model.txns.reduce((m, t) => Math.max(m, t.row), 0);
  if (seenRow === null) return { rows: [], countedP: 0, heldOut: 0, maxRow };
  const rows = model.txns.filter((t) => t.row > seenRow).sort((a, b) => b.row - a.row);
  return {
    rows,
    countedP: rows.reduce((s, t) => s + t.mineP, 0),
    heldOut: rows.filter((t) => t.flags.includes("bad_date") || t.flags.includes("bad_amount")).length,
    maxRow,
  };
}

/** Checks whose rows the user should get fixed (freshness and the Income tab are reported separately). */
const FIXABLE = new Set(["dates", "amounts", "categories", "payment", "times", "splits", "duplicates"]);

export type AssistantAlert =
  | { kind: "fix"; rows: number; summary: string; prompt: string }
  | { kind: "stale"; days: number; prompt: string };

export function assistantAlerts(h: SheetHealth, today: ISODate, staleDays = 4): AssistantAlert[] {
  const out: AssistantAlert[] = [];
  const bad = h.checks.filter((c) => FIXABLE.has(c.id) && c.status !== "ok");
  if (bad.length) {
    const rows = new Set(bad.flatMap((c) => c.rows)).size;
    out.push({ kind: "fix", rows, summary: bad.map((c) => c.label.toLowerCase()).join(", "), prompt: fixRequest({ ...h, checks: bad }) });
  }
  if (h.lastDate) {
    const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${h.lastDate}T00:00:00Z`)) / 86_400_000);
    if (days > staleDays) out.push({ kind: "stale", days, prompt: quickPrompts({ backfillFrom: null }).find((p) => p.id === "now")!.text });
  }
  return out;
}
