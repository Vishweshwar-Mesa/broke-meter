"use client";

import { useState } from "react";

export function LoginForm() {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!passcode || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-broke-meter": "1" },
        body: JSON.stringify({ passcode }),
      });
      if (res.ok) {
        window.location.replace("/");
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      setError(body.message ?? "Couldn't sign in. Try again.");
    } catch {
      setError("You seem to be offline. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
      <label htmlFor="passcode" className="text-t12 font-medium uppercase tracking-wide text-muted">
        Passcode
      </label>
      <input
        id="passcode"
        type="password"
        autoComplete="current-password"
        autoFocus
        value={passcode}
        onChange={(e) => setPasscode(e.target.value)}
        className="h-12 rounded-xl border border-border bg-raised px-4 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />
      {error && (
        <p role="alert" className="text-t13 text-bad">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || !passcode}
        className="h-12 rounded-xl bg-accent text-t15 font-semibold text-canvas transition-transform active:scale-[0.97] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-text"
      >
        {busy ? "Checking…" : "Unlock"}
      </button>
    </form>
  );
}
