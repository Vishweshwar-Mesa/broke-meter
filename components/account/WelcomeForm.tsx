"use client";
/** First run: pick a display name and an optional @username (for finding friends later). */
import { useState } from "react";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const input = "h-12 w-full rounded-[12px] border border-border bg-raised px-4 text-t16 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";

export function WelcomeForm({ email }: { email: string | null }) {
  const [name, setName] = useState(() => (email ? email.split("@")[0]!.replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : ""));
  const [handle, setHandle] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const r = await fetch("/api/profile", { method: "POST", headers: H, body: JSON.stringify({ name, handle, consent }) });
          const b = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string };
          if (r.ok && b.ok) window.location.replace("/setup");
          else setError(b.message ?? "Couldn't save. Try again.");
        } catch {
          setError("You seem to be offline. Try again.");
        } finally {
          setBusy(false);
        }
      }}
      className="flex flex-col gap-3"
    >
      <label htmlFor="name" className="label">
        Your name
      </label>
      <input id="name" autoComplete="name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} className={input} />
      <label htmlFor="handle" className="label">
        Username <span className="font-normal">(optional, lets friends find you)</span>
      </label>
      <div className="flex items-center gap-1 rounded-[12px] border border-border bg-raised pl-4 focus-within:ring-2 focus-within:ring-accent">
        <span className="text-t16 text-muted">@</span>
        <input id="handle" autoCapitalize="none" autoCorrect="off" maxLength={20} value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))} className="h-12 min-w-0 flex-1 bg-transparent pr-4 text-t16 text-text outline-none" />
      </div>
      <label className="flex items-start gap-3 py-1 text-t14">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]" />
        <span>
          I agree to the{" "}
          <a href="/privacy" target="_blank" className="text-accent underline underline-offset-2">
            privacy notice
          </a>
          . You can export or delete your data any time.
        </span>
      </label>
      {error && <p role="alert" className="text-t13 text-bad">{error}</p>}
      <button type="submit" disabled={busy || !name.trim() || !consent} className="h-12 w-full rounded-[12px] bg-accent text-t15 font-semibold text-canvas active:scale-[0.98] disabled:opacity-50">
        {busy ? "Saving…" : "Continue"}
      </button>
    </form>
  );
}
