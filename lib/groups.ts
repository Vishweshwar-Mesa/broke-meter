/**
 * Splitwise-style groups ("Flat", "Goa trip"), stored in the app's KV — never in the sheet. A group holds
 * bill keys (the same key the Splits page groups rows by: "t<transaction row>" or "<direction>|<date>|<description>").
 * Pure: every change is a validated op on the list.
 */
import type { SplitTemplate } from "./splitwise";

/** defaultSplit: how this group's new bills are split unless changed (e.g. a flat that's always 60/40). */
export type Group = { id: string; name: string; createdAt: string; bills: string[]; defaultSplit?: SplitTemplate };

export type GroupOp =
  | { op: "create"; name: string; id: string }
  | { op: "rename"; id: string; name: string }
  | { op: "delete"; id: string }
  | { op: "assign"; id: string; bill: string }
  | { op: "unassign"; bill: string }
  | { op: "set_default"; id: string; split: SplitTemplate | null };

export const GROUP_NAME_MAX = 40;
export const GROUPS_MAX = 50;

export function cleanGroupName(raw: string): string | null {
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s || s.length > GROUP_NAME_MAX || /[\u0000-\u001f]/.test(s)) return null;
  return s;
}

/** Applies one op; a bill belongs to at most one group (assigning moves it). */
export function applyGroupOp(groups: Group[], op: GroupOp, now: string): { ok: true; groups: Group[]; summary: string } | { ok: false; error: string } {
  const find = (id: string) => groups.find((g) => g.id === id);
  switch (op.op) {
    case "create": {
      const name = cleanGroupName(op.name);
      if (!name) return { ok: false, error: "group_name_invalid" };
      if (groups.length >= GROUPS_MAX) return { ok: false, error: "too_many_groups" };
      if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "group_name_taken" };
      return { ok: true, groups: [...groups, { id: op.id, name, createdAt: now, bills: [] }], summary: `Created group "${name}"` };
    }
    case "rename": {
      const g = find(op.id);
      const name = cleanGroupName(op.name);
      if (!g) return { ok: false, error: "group_missing" };
      if (!name) return { ok: false, error: "group_name_invalid" };
      if (groups.some((x) => x.id !== g.id && x.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: "group_name_taken" };
      return { ok: true, groups: groups.map((x) => (x.id === g.id ? { ...x, name } : x)), summary: `Renamed group "${g.name}" to "${name}"` };
    }
    case "delete": {
      const g = find(op.id);
      if (!g) return { ok: false, error: "group_missing" };
      return { ok: true, groups: groups.filter((x) => x.id !== g.id), summary: `Deleted group "${g.name}" (its ${g.bills.length} bills stay, ungrouped)` };
    }
    case "assign": {
      const g = find(op.id);
      if (!g) return { ok: false, error: "group_missing" };
      if (!op.bill) return { ok: false, error: "bill_missing" };
      return {
        ok: true,
        groups: groups.map((x) => (x.id === g.id ? { ...x, bills: [...new Set([...x.bills, op.bill])] } : { ...x, bills: x.bills.filter((b) => b !== op.bill) })),
        summary: `Added a bill to group "${g.name}"`,
      };
    }
    case "set_default": {
      const g = find(op.id);
      if (!g) return { ok: false, error: "group_missing" };
      const groups2 = groups.map((x) => {
        if (x.id !== g.id) return x;
        const { defaultSplit: _old, ...rest } = x; // eslint-disable-line @typescript-eslint/no-unused-vars
        return op.split ? { ...rest, defaultSplit: op.split } : rest;
      });
      return { ok: true, groups: groups2, summary: op.split ? `Set the default split for "${g.name}"` : `Cleared the default split for "${g.name}"` };
    }
    case "unassign": {
      const from = groups.find((x) => x.bills.includes(op.bill));
      if (!from) return { ok: false, error: "bill_not_in_group" };
      return { ok: true, groups: groups.map((x) => ({ ...x, bills: x.bills.filter((b) => b !== op.bill) })), summary: `Took a bill out of group "${from.name}"` };
    }
  }
}

export function groupOfBill(groups: Group[], bill: string): Group | undefined {
  return groups.find((g) => g.bills.includes(bill));
}
