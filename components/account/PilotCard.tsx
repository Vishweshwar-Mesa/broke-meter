"use client";
/**
 * Settings → Pilot (owner only): sign-ups and the pilot metric (monthly active uploaders) with the kill criterion
 * from the build plan: at least 3 of the first 10 invitees active in a 2nd month. Counts and dates only.
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/primitives";
import { shortDate } from "@/lib/dates";
import type { PilotSummary } from "@/lib/pilot";

const VERDICT: Record<PilotSummary["firstTen"]["verdict"], { text: string; tone: string }> = {
  collecting: { text: "Still inviting: fewer than 10 people so far", tone: "text-muted" },
  on_track: { text: "Waiting: give everyone time for a 2nd month", tone: "text-muted" },
  pass: { text: "Passed: enough people came back for a 2nd month", tone: "text-accent" },
  kill: { text: "Kill criterion hit: stop and interview the invitees", tone: "text-bad" },
};
const MODE: Record<string, string> = { app: "uploads / by hand", own_sheet: "own sheet", no_profile: "didn't finish sign-up" };

export function PilotCard() {
  const [s, setS] = useState<PilotSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    const r = await fetch("/api/pilot", { cache: "no-store" }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as ({ ok: boolean; message?: string } & PilotSummary) | null;
    if (b?.ok) setS(b);
    else setErr(b?.message ?? "Couldn't load pilot numbers.");
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card title="Pilot">
      {err && <p className="text-t13 text-bad">{err}</p>}
      {!s && !err && <p className="text-t13 text-muted">Loading…</p>}
      {s && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              [s.signups, "signed up", s.newThisWeek ? `+${s.newThisWeek} this week` : "none this week"],
              [s.withData, "added data", `${s.activeThisMonth} this month`],
              [s.signedInThisWeek, "opened it", "this week"],
            ].map(([n, label, sub]) => (
              <div key={String(label)} className="rounded-[12px] bg-raised p-2">
                <p className="money text-t20 font-semibold">{n}</p>
                <p className="text-t12 text-text">{label}</p>
                <p className="text-t12 text-muted">{sub}</p>
              </div>
            ))}
          </div>
          <div>
            <p className="text-t14">
              First 10 invitees active in a 2nd month: <span className="money font-semibold">{s.firstTen.secondMonth}</span> of {s.firstTen.size} <span className="text-muted">(need {s.firstTen.need})</span>
            </p>
            <p className={`text-t13 ${VERDICT[s.firstTen.verdict].tone}`}>
              {VERDICT[s.firstTen.verdict].text}
              {s.firstTen.judgeOn && s.firstTen.verdict === "on_track" ? ` (decide on ${shortDate(s.firstTen.judgeOn)})` : ""}
            </p>
            <p className="mt-1 text-t12 text-muted">Active = uploaded a statement, added an expense, or their own sheet had rows dated that month.</p>
          </div>
          {s.users.length > 0 && (
            <div>
              <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-[40px] text-t13 text-accent">
                {open ? "Hide" : "Show"} each person (no names)
              </button>
              {open && (
                <ul className="flex flex-col divide-y divide-border text-t13">
                  {s.users.map((u, i) => (
                    <li key={i} className="flex justify-between gap-2 py-2">
                      <span>
                        #{i + 1} · joined {shortDate(u.joined)} · {u.provider}
                        <span className="block text-t12 text-muted">
                          {MODE[u.mode] ?? u.mode} · last in {u.lastSignIn ? shortDate(u.lastSignIn) : "never"}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-t12 text-muted">{u.months.length ? `${u.months.length} active month${u.months.length === 1 ? "" : "s"}` : "no data yet"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
