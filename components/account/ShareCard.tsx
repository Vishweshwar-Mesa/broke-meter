"use client";
/**
 * Settings → Share (owner only): make a view-only link to show the dashboard to someone. Whoever opens it
 * sees everything read-only, with no passcode or sign-in, until it expires. "Stop all links" ends them now.
 */
import { useState } from "react";
import { Card } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const OPTIONS = [
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
] as const;
const when = (ms: number) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

export function ShareCard() {
  const toast = useToast();
  const [hours, setHours] = useState<number>(24);
  const [link, setLink] = useState<{ url: string; until: number } | null>(null);
  const [busy, setBusy] = useState(false);

  async function make() {
    setBusy(true);
    const r = await fetch("/api/share", { method: "POST", headers: H, body: JSON.stringify({ hours }) }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as { ok?: boolean; url?: string; until?: number; message?: string } | null;
    setBusy(false);
    if (r?.ok && b?.url && b.until) {
      setLink({ url: b.url, until: b.until });
      await copy(b.url);
    } else toast(b?.message ?? "Couldn't make a link. Try again.", "error");
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    } catch {
      /* the link is shown below to copy by hand */
    }
  }
  async function stop() {
    if (!window.confirm("Stop every view-only link you've shared? Anyone using one will lose access right away.")) return;
    setBusy(true);
    const r = await fetch("/api/share", { method: "DELETE", headers: H }).catch(() => null);
    setBusy(false);
    if (r?.ok) {
      setLink(null);
      toast("All shared links stopped");
    } else toast("Couldn't stop them. Try again.", "error");
  }

  return (
    <Card title="Share a view-only link">
      <p className="text-t13 text-muted">Anyone with the link sees all your data (spending, balances, splits) without a passcode. They can&apos;t change anything. It stops working on its own.</p>
      <div role="radiogroup" aria-label="Link works for" className="mt-3 grid grid-cols-3 gap-1 rounded-[12px] border border-border bg-card p-1">
        {OPTIONS.map((o) => (
          <button key={o.hours} type="button" role="radio" aria-checked={hours === o.hours} onClick={() => setHours(o.hours)} className={`min-h-[40px] rounded-[9px] text-t13 font-semibold ${hours === o.hours ? "bg-raised text-text" : "text-muted"}`}>
            {o.label}
          </button>
        ))}
      </div>
      <button type="button" disabled={busy} onClick={() => void make()} className="mt-3 min-h-[44px] w-full rounded-[12px] bg-accent text-t14 font-semibold text-canvas disabled:opacity-50 active:scale-[0.98]">
        Make a link and copy it
      </button>
      {link && (
        <div className="mt-3 flex flex-col gap-2">
          <input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} aria-label="View-only link" className="h-11 rounded-[12px] border border-border bg-raised px-3 text-t13 text-text outline-none" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-t12 text-muted">Works until {when(link.until)}</span>
            <button type="button" onClick={() => void copy(link.url)} className="min-h-[40px] rounded-[10px] border border-border px-3 text-t13 font-medium">
              Copy
            </button>
          </div>
        </div>
      )}
      <button type="button" disabled={busy} onClick={() => void stop()} className="mt-2 min-h-[44px] w-full text-t13 text-bad disabled:opacity-50">
        Stop all shared links now
      </button>
    </Card>
  );
}
