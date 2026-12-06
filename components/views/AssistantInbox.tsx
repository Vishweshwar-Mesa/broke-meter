"use client";
/** Overview, own-sheet accounts: what the assistant added since you last looked, rows to fix, and "it stopped". */
import { useEffect, useMemo, useState } from "react";
import { sheetHealth } from "@/lib/assistantSetup";
import { assistantAlerts, newSince } from "@/lib/assistantInbox";
import { shortDate, type ISODate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import type { Model } from "@/lib/model";

const SEEN = "bm.assistantSeenRow";
const readSeen = (): number | null => {
  try {
    const v = localStorage.getItem(SEEN);
    return v === null ? null : Number.isFinite(+v) ? +v : null;
  } catch {
    return null;
  }
};
const writeSeen = (n: number) => {
  try {
    localStorage.setItem(SEEN, String(n));
  } catch {
    /* private mode */
  }
};

export function AssistantInbox({ model, today }: { model: Model; today: ISODate }) {
  const [seen, setSeen] = useState<number | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    const s = readSeen();
    if (s === null) {
      // First visit: everything already in the sheet counts as looked at.
      const max = model.txns.reduce((m, t) => Math.max(m, t.row), 0);
      writeSeen(max);
      setSeen(max);
    } else setSeen(s);
  }, [model]);
  const fresh = useMemo(() => (seen === undefined ? null : newSince(model, seen)), [model, seen]);
  const alerts = useMemo(() => assistantAlerts(sheetHealth(model, today), today), [model, today]);
  if (seen === undefined) return null;

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      setCopied(`fail:${id}`);
    }
  }
  const done = () => {
    if (!fresh) return;
    writeSeen(fresh.maxRow);
    setSeen(fresh.maxRow);
    setOpen(false);
  };

  return (
    <>
      {alerts.map((a) => (
        <section key={a.kind} className="rounded-[16px] border border-flag/40 bg-flag/10 p-4">
          <p className="text-t15 font-semibold">{a.kind === "fix" ? `${a.rows} ${a.rows === 1 ? "row needs" : "rows need"} fixing in your sheet` : `Nothing new from your assistant for ${a.days} days`}</p>
          <p className="mt-0.5 text-t13 text-muted">
            {a.kind === "fix" ? `Problems with: ${a.summary}. Rows without a readable date or rupee amount stay out of your totals until they're fixed.` : "Is it still running? Paste this to catch up."}
          </p>
          <button type="button" onClick={() => void copy(a.kind, a.prompt)} className="mt-3 min-h-[44px] w-full rounded-[12px] bg-accent text-t14 font-semibold text-canvas">
            {copied === a.kind ? "Copied ✓  Paste it into your assistant" : a.kind === "fix" ? "Copy a fix-it prompt" : "Copy an “update now” prompt"}
          </button>
          {copied === `fail:${a.kind}` && <p className="mt-2 whitespace-pre-wrap text-t12 text-text">{a.prompt}</p>}
        </section>
      ))}
      {fresh && fresh.rows.length > 0 && (
        <section className="surface rounded-[20px] p-4">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-start justify-between gap-3 text-left">
            <span>
              <span className="block text-t15 font-semibold">
                New from your assistant: {fresh.rows.length} {fresh.rows.length === 1 ? "row" : "rows"}
              </span>
              <span className="block text-t13 text-muted">
                {formatMoney(fresh.countedP)} counted{fresh.heldOut ? ` · ${fresh.heldOut} not counted until fixed` : ""} · have a quick look
              </span>
            </span>
            <span aria-hidden="true" className={`mt-1 text-muted transition-transform ${open ? "rotate-90" : ""}`}>
              ›
            </span>
          </button>
          {open && (
            <ul className="mt-3 flex flex-col divide-y divide-border">
              {fresh.rows.slice(0, 30).map((t) => (
                <li key={t.row} className="flex items-baseline justify-between gap-3 py-2 text-t14">
                  <span className="min-w-0">
                    <span className="block truncate">{t.merchant || t.rawMerchant || "No merchant"}</span>
                    <span className="block text-t12 text-muted">
                      {t.date ? shortDate(t.date) : "no readable date"} · {t.category || "no category"} · row {t.row}
                      {t.flags.length ? <span className="text-flag"> · check this</span> : null}
                    </span>
                  </span>
                  <span className="money shrink-0">{t.amountRaw || formatMoney(t.amountP)}</span>
                </li>
              ))}
              {fresh.rows.length > 30 && <li className="py-2 text-t12 text-muted">and {fresh.rows.length - 30} more</li>}
            </ul>
          )}
          <button type="button" onClick={done} className="mt-3 min-h-[44px] w-full rounded-[12px] border border-border text-t14 font-medium">
            Looks right
          </button>
        </section>
      )}
    </>
  );
}
