"use client";
/** Inline passcode prompt: viewing is public, changes need the passcode once per device (90-day cookie). */
import { useState } from "react";
import { PrimaryButton } from "./primitives";

export function UnlockPrompt({ onUnlocked, reason = "Enter the passcode to make changes." }: { onUnlocked: () => void; reason?: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json", "x-broke-meter": "1" }, body: JSON.stringify({ passcode: code }) });
      if (r.ok) {
        setCode("");
        onUnlocked();
        return;
      }
      const b = (await r.json().catch(() => ({}))) as { message?: string };
      setError(b.message ?? "That passcode didn't work.");
    } catch {
      setError("You seem to be offline. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-[12px] border border-border bg-card p-3">
      <label htmlFor="unlock-passcode" className="text-t13 text-muted">
        {reason}
      </label>
      <div className="flex gap-2">
        <input
          id="unlock-passcode"
          type="password"
          autoComplete="current-password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="h-11 min-w-0 flex-1 rounded-[12px] border border-border bg-raised px-3 text-t15 outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        <div className="w-28 shrink-0">
          <PrimaryButton type="submit" disabled={busy || !code}>
            {busy ? "…" : "Unlock"}
          </PrimaryButton>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-t12 text-flag">
          {error}
        </p>
      )}
    </form>
  );
}
