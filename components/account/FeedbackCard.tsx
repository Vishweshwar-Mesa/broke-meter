"use client";
/**
 * Feedback, feature requests and problem reports (pilot users; also opened from the header search). Stored in
 * the feedback table with the type in `page` ("feedback" | "request" | "problem"); the owner sees everyone's.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/primitives";
import type { FeedbackKind } from "@/lib/featureSearch";

const KINDS: Array<{ id: FeedbackKind; label: string; prompt: string; button: string }> = [
  { id: "request", label: "Feature request", prompt: "What would you like Broke Meter to do? What would it help you with?", button: "Send request" },
  { id: "problem", label: "Something's wrong", prompt: "What happened, and what did you expect? Which screen were you on?", button: "Report problem" },
  { id: "feedback", label: "Feedback", prompt: "Something confusing, missing or great? Tell us.", button: "Send feedback" },
];
const KIND_LABEL: Record<string, string> = { request: "Feature request", problem: "Problem", feedback: "Feedback" };

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const fmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

export function FeedbackCard({ isOwner, signedIn, initialKind = "feedback", bare = false }: { isOwner: boolean; signedIn: boolean; initialKind?: FeedbackKind; bare?: boolean }) {
  const [kind, setKind] = useState<FeedbackKind>(initialKind);
  const k = KINDS.find((x) => x.id === kind)!;
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [inbox, setInbox] = useState<Array<{ at: string; message: string; page: string; device: string | null; profiles: { display_name: string } | null }> | null>(null);
  useEffect(() => {
    if (!isOwner) return;
    void fetch("/api/feedback", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { ok?: boolean; feedback?: typeof inbox }) => b.ok && setInbox(b.feedback ?? []))
      .catch(() => {});
  }, [isOwner]);
  if (!signedIn) return null;
  const body = (
    <>
      <div role="radiogroup" aria-label="Type of message" className="mb-3 grid grid-cols-3 gap-1 rounded-[12px] border border-border bg-card p-1">
        {KINDS.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={kind === x.id} onClick={() => setKind(x.id)} className={`min-h-[40px] rounded-[9px] px-1 text-t12 font-semibold ${kind === x.id ? "bg-raised text-text" : "text-muted"}`}>
            {x.label}
          </button>
        ))}
      </div>
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg(null);
          const r = await fetch("/api/feedback", { method: "POST", headers: H, body: JSON.stringify({ message: text, page: kind }) }).catch(() => null);
          const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
          setBusy(false);
          if (r?.ok && b?.ok) {
            setText("");
            setMsg({ ok: true, text: kind === "request" ? "Thanks! Request noted. You'll hear back within 7 days." : "Thanks, sent. You'll hear back within 7 days." });
          } else setMsg({ ok: false, text: b?.message ?? "Couldn't send it. Try again." });
        }}
      >
        <label htmlFor="fb" className="text-t12 text-muted">
          {k.prompt}
        </label>
        <textarea id="fb" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} className="rounded-[12px] border border-border bg-raised px-3 py-2 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
        {msg && <p className={`text-t13 ${msg.ok ? "text-accent" : "text-bad"}`}>{msg.text}</p>}
        <button type="submit" disabled={busy || !text.trim()} className="min-h-[44px] rounded-[12px] bg-accent text-t14 font-semibold text-canvas disabled:opacity-50">
          {k.button}
        </button>
      </form>
      {isOwner && inbox && (
        <div className="mt-4 border-t border-border pt-3">
          <h3 className="label mb-2">From pilot users · {inbox.length}</h3>
          {inbox.length === 0 ? (
            <p className="text-t13 text-muted">No feedback yet.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {inbox.map((f, i) => (
                <li key={i} className="text-t14">
                  {KIND_LABEL[f.page] && <span className="mb-0.5 inline-block rounded-full bg-accent/15 px-2 py-0.5 text-t12 font-semibold text-accent">{KIND_LABEL[f.page]}</span>}
                  <p>{f.message}</p>
                  <p className="text-t12 text-muted">
                    {f.profiles?.display_name ?? "Someone"} · {fmt.format(new Date(f.at))}
                    {f.device ? ` · ${f.device}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
  return bare ? <div>{body}</div> : <Card title="Requests & feedback">{body}</Card>;
}
