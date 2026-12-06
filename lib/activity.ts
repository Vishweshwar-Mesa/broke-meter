/**
 * Splits → Activity in plain words (owner, 19 Nov 2026: "the activity page of splits is very vague").
 * The server log stores sheet rows and cells ("row 12 F: 0 → 250"); this turns each entry into a sentence
 * about people, bills and rupees ("Ananya paid you ₹250 · Domino's Pizza"), using the current Splits rows
 * to put names on row numbers. Pure.
 */
import { formatINR, toPaise } from "./money";
import type { SplitRow } from "./model";

export type LogEntry = {
  at: string;
  action: string;
  ok: boolean;
  summary: string;
  rows?: number[];
  changes?: Array<[number, string, unknown, unknown]>;
  added?: Array<[unknown, unknown, unknown]>;
  error?: string;
  device?: string;
};

export type Described = { kind: "payment" | "split" | "name" | "remove" | "writeoff" | "group" | "repeat" | "other"; title: string; lines: string[]; splits: boolean };

export const SPLIT_ACTIONS = new Set(["set_paid", "add_split", "edit_split", "remove_from_split", "set_name", "merge_names", "write_off", "group", "recurring"]);

const ERRORS: Record<string, string> = {
  stale: "the sheet had changed since the app last read it; refresh and try again",
  conflict: "the sheet had changed since the app last read it; refresh and try again",
  writes_disabled: "saving to the sheet is switched off",
  unauthorized: "this device wasn't unlocked",
  wrong_passcode: "wrong passcode",
};

const rupees = (v: unknown) => {
  const p = toPaise(v);
  return Number.isNaN(p) ? String(v ?? "") : formatINR(p);
};
const bill = (r: SplitRow | undefined) => (r?.description ? r.description : "a bill");
const who = (r: SplitRow | undefined, fallback = "Someone") => (r?.name && !r.unnamed ? r.name : fallback);

export function describeEntry(e: LogEntry, byRow: Map<number, SplitRow>): Described {
  const splits = SPLIT_ACTIONS.has(e.action);
  const ch = e.changes ?? [];
  const cell = (row: number, col: string) => ch.find((c) => c[0] === row && c[1] === col);
  const firstRow = e.rows?.[0] ?? ch[0]?.[0];
  const r = firstRow ? byRow.get(firstRow) : undefined;
  const fail = (title: string): Described => ({ kind: "other", title: `Not saved: ${title}`, lines: [e.error ? `Why: ${ERRORS[e.error] ?? e.error.replace(/_/g, " ")}` : ""].filter(Boolean), splits });

  switch (e.action) {
    case "set_paid": {
      const rowsChanged = [...new Set(ch.filter((c) => c[1] === "F").map((c) => c[0]))];
      const list = rowsChanged.length ? rowsChanged : firstRow ? [firstRow] : [];
      const lines: string[] = [];
      let total = 0;
      let dir: SplitRow["direction"] | null = null;
      for (const n of list) {
        const sr = byRow.get(n);
        const f = cell(n, "F");
        const before = f ? toPaise(f[2]) || 0 : 0;
        const after = f ? toPaise(f[3]) || 0 : 0;
        total += after - before;
        dir = sr?.direction ?? dir;
        const k = cell(n, "K")?.[3];
        lines.push(`${bill(sr)}: ${formatINR(before)} → ${formatINR(after)} paid${k ? ` (${String(k)})` : ""}`);
      }
      const name = who(r, "Someone");
      const amount = formatINR(Math.abs(total));
      let title: string;
      if (total < 0) title = dir === "i_owe" ? `Payment to ${name} reduced by ${amount}` : `Payment from ${name} reduced by ${amount}`;
      else if (total === 0) title = `Payment status changed for ${name}`;
      else title = dir === "i_owe" ? `You paid ${name} ${amount}` : `${name} paid you ${amount}`;
      if (list.length === 1 && total >= 0) title += ` · ${bill(r)}`;
      if (!e.ok) return fail(title.charAt(0).toLowerCase() + title.slice(1));
      return { kind: "payment", title, lines: list.length > 1 ? lines : lines.slice(0, 1), splits };
    }
    case "add_split": {
      const people = (e.added ?? []).map(([n, , s]) => `${String(n || "Unnamed")} ${rupees(s)}`);
      const desc = String(e.added?.[0]?.[1] ?? /"([^"]+)"/.exec(e.summary)?.[1] ?? "a bill");
      const iOwe = /I owe ([^,)]+)/.exec(e.summary)?.[1];
      const title = iOwe ? `You owe ${iOwe.trim()} ${people[0]?.replace(/^.* (₹)/, "$1") ?? ""} · ${desc}` : `New split · ${desc}`;
      if (!e.ok) return fail(title);
      return { kind: "split", title, lines: iOwe ? [] : [`With ${people.join(", ")}`], splits };
    }
    case "edit_split": {
      const lines = ch.filter((c) => c[1] === "E").map((c) => `${who(byRow.get(c[0]))}: share ${rupees(c[2])} → ${rupees(c[3])}`);
      const notes = ch.filter((c) => c[1] === "I").map((c) => `${who(byRow.get(c[0]))}: note changed`);
      const title = `Changed shares · ${bill(r)}`;
      if (!e.ok) return fail(title);
      return { kind: "split", title, lines: [...lines, ...notes], splits };
    }
    case "remove_from_split": {
      const names = (e.rows ?? []).map((n) => who(byRow.get(n), "someone"));
      const title = `Took ${names.join(", ") || "someone"} off · ${bill(r)}`;
      if (!e.ok) return fail(title);
      return { kind: "remove", title, lines: [], splits };
    }
    case "set_name": {
      const c = ch.find((x) => x[1] === "B");
      const to = String(c?.[3] ?? /"([^"]+)"/.exec(e.summary)?.[1] ?? "");
      const from = String(c?.[2] ?? "").trim();
      const n = e.rows?.length ?? 1;
      const title = `${from ? `Renamed ${from} to` : "Named"} ${to}${n > 1 ? ` (${n} shares)` : ""} · ${bill(r)}`;
      if (!e.ok) return fail(title);
      return { kind: "name", title, lines: [], splits };
    }
    case "merge_names": {
      const to = /"([^"]+)"/.exec(e.summary)?.[1] ?? "";
      const from = [...new Set(ch.filter((c) => c[1] === "B").map((c) => String(c[2] ?? "").trim()).filter(Boolean))];
      const title = `Merged ${from.join(", ") || "a name"} into ${to}`;
      if (!e.ok) return fail(title);
      return { kind: "name", title, lines: [`${e.rows?.length ?? 0} shares`], splits };
    }
    case "write_off": {
      const undo = /^Undid/.test(e.summary);
      const rows = (e.rows ?? []).map((n) => byRow.get(n)).filter((x): x is SplitRow => !!x);
      const amount = rows.reduce((s, x) => s + x.outstandingP, 0);
      const names = [...new Set(rows.map((x) => who(x, "someone")))];
      const title = `${undo ? "Undid write-off" : "Wrote off"}${names.length ? ` for ${names.join(", ")}` : ""}${!undo && amount ? ` (${formatINR(amount)})` : ""}${rows[0] ? ` · ${bill(rows[0])}` : ""}`;
      return { kind: "writeoff", title, lines: ["App only; your sheet isn't changed"], splits };
    }
    case "group":
      return { kind: "group", title: e.summary.replace(/^Added a bill to group/, "Moved a bill into group"), lines: [], splits };
    case "recurring":
      return { kind: "repeat", title: e.summary, lines: [], splits };
    default:
      return { kind: "other", title: e.summary, lines: e.error ? [`Why: ${ERRORS[e.error] ?? e.error.replace(/_/g, " ")}`] : [], splits };
  }
}

/** "Today", "Yesterday" or "Mon, 17 Nov" in IST. */
export function dayLabel(iso: string, now: Date): string {
  const d = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(x);
  const day = d(new Date(iso));
  if (day === d(now)) return "Today";
  if (day === d(new Date(now.getTime() - 86400000))) return "Yesterday";
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(new Date(iso));
}
