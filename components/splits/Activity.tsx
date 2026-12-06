"use client";
/**
 * Splits → Activity: what changed, in plain words, newest first and grouped by day (owner, 19 Nov: "the
 * activity page is very vague"). Each change reads like "Ananya paid you ₹250 · Domino's Pizza"; tap it for
 * the exact sheet cells and the device. Splits changes by default; app and settings changes (unlocking,
 * notifications, budget, share links) behind "Everything".
 */
import { useEffect, useMemo, useState } from "react";
import { Badge, Card, SegmentedControl, cx } from "@/components/ui/primitives";
import { dayLabel, describeEntry, type Described, type LogEntry } from "@/lib/activity";
import type { SplitRow } from "@/lib/model";

const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const full = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
const COL: Record<string, string> = { B: "name", E: "share", F: "paid so far", G: "still owed", I: "note", K: "status" };
const ICON: Record<Described["kind"], string> = { payment: "₹", split: "＋", name: "Aa", remove: "−", writeoff: "✕", group: "▦", repeat: "↻", other: "•" };

export function ActivityView({ rows = [] }: { rows?: SplitRow[] }) {
  const [state, setState] = useState<{ loading: boolean; entries: LogEntry[]; error?: string }>({ loading: true, entries: [] });
  const [open, setOpen] = useState<number | null>(null);
  const [scope, setScope] = useState<"splits" | "all">("splits");
  useEffect(() => {
    let alive = true;
    fetch("/api/activity?limit=300", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { ok: boolean; actions?: LogEntry[]; message?: string }) => alive && setState({ loading: false, entries: b.actions ?? [], error: b.ok ? undefined : b.message }))
      .catch(() => alive && setState({ loading: false, entries: [], error: "Couldn't load the activity log." }));
    return () => {
      alive = false;
    };
  }, []);
  const byRow = useMemo(() => new Map(rows.map((r) => [r.row, r])), [rows]);
  const items = useMemo(() => state.entries.map((e, i) => ({ e, i, d: describeEntry(e, byRow) })).filter((x) => scope === "all" || x.d.splits), [state.entries, byRow, scope]);
  const days = useMemo(() => {
    const now = new Date();
    const out: Array<{ label: string; items: typeof items }> = [];
    for (const it of items) {
      const label = dayLabel(it.e.at, now);
      const last = out[out.length - 1];
      if (last?.label === label) last.items.push(it);
      else out.push({ label, items: [it] });
    }
    return out;
  }, [items]);

  if (state.loading) return <Card><p className="text-t13 text-muted">Loading activity…</p></Card>;
  if (state.error) return <Card><p className="text-t13 text-flag">{state.error}</p></Card>;
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label="Show"
        value={scope}
        onChange={setScope}
        options={[
          { value: "splits", label: "Splits changes" },
          { value: "all", label: "Everything" },
        ]}
      />
      {days.length === 0 && (
        <Card>
          <p className="text-t13 text-muted">{scope === "splits" ? "No changes to splits yet. Payments you record, bills you add and names you fix will show here." : "No changes yet."}</p>
        </Card>
      )}
      {days.map((day) => (
        <section key={day.label} className="rounded-[22px] surface px-4 pb-1 pt-3">
          <h3 className="label mb-1">{day.label}</h3>
          <ul>
            {day.items.map(({ e, i, d }) => {
              const failed = !e.ok;
              const hasDetail = !!(e.changes?.length || e.added?.length || e.device);
              return (
                <li key={i} className="border-t border-border first:border-t-0">
                  <button type="button" aria-expanded={open === i} disabled={!hasDetail} onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-start gap-3 py-2.5 text-left">
                    <span aria-hidden="true" className={cx("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-t12 font-semibold", failed ? "bg-bad/15 text-bad" : d.kind === "payment" ? "bg-accent/15 text-accent" : "bg-raised text-muted")}>
                      {failed ? "!" : ICON[d.kind]}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cx("block text-t14", failed && "text-bad")}>{d.title}</span>
                      {d.lines.map((l, k) => (
                        <span key={k} className="block text-t12 text-muted">
                          {l}
                        </span>
                      ))}
                    </span>
                    <span className="shrink-0 text-t12 text-muted">{time.format(new Date(e.at))}</span>
                  </button>
                  {open === i && (
                    <div className="mb-2 ml-11 flex flex-col gap-1 rounded-[10px] bg-raised p-2 text-t12 text-muted">
                      <span>
                        {full.format(new Date(e.at))} IST{e.device ? ` · ${e.device}` : ""}
                      </span>
                      {e.changes?.map(([row, col, before, after], k) => (
                        <span key={`c${k}`}>
                          Sheet row {row}, {COL[col] ?? col}: {String(before ?? "") || "(blank)"} → <span className="text-text">{String(after ?? "") || "(blank)"}</span>
                        </span>
                      ))}
                      {e.added?.map(([name, desc, share], k) => (
                        <span key={`a${k}`}>
                          New row: {String(name || "Unnamed")} · {String(desc)} · ₹{String(share)}
                        </span>
                      ))}
                      {failed && <Badge tone="bad">Nothing was changed</Badge>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="px-1 text-t12 text-muted">Changes made from this app (times in IST). Tap one for the exact sheet cells. Changes Instinct makes directly in the sheet aren&apos;t listed here.</p>
    </div>
  );
}
