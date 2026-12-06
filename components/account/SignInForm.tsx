"use client";
/** Email sign-in with a 6-digit code typed here (works inside the iPhone home-screen app), plus Google. */
import { useState } from "react";
import { solve } from "@/lib/pow";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const input = "h-12 w-full rounded-[12px] border border-border bg-raised px-4 text-t16 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
const primary = "h-12 w-full rounded-[12px] bg-accent text-t15 font-semibold text-canvas transition-transform active:scale-[0.98] disabled:opacity-50";

export function SignInForm({ initialError }: { initialError: string | null }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [checking, setChecking] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot, hidden from people

  /** Solve this device's small puzzle (about a second), then ask for the code. */
  async function sendCode() {
    setChecking(true);
    setError(null);
    try {
      const c = (await (await fetch("/api/auth/challenge", { cache: "no-store" })).json()) as { ok?: boolean; challenge?: string; bits?: number };
      if (!c.ok || !c.challenge || !c.bits) throw new Error("no challenge");
      const nonce = await solve(c.challenge, c.bits);
      setChecking(false);
      return post("/api/auth/email", { email, challenge: c.challenge, nonce, website });
    } catch {
      setChecking(false);
      setError("Couldn't check this device. Try again.");
      return null;
    }
  }

  async function post(url: string, body: unknown) {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(url, { method: "POST", headers: H, body: JSON.stringify(body) });
      const b = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; next?: string };
      if (!r.ok || !b.ok) setError(b.message ?? "Something went wrong. Try again.");
      return r.ok && b.ok ? b : null;
    } catch {
      setError("You seem to be offline. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (step === "code") {
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const b = await post("/api/auth/verify", { email, code });
          if (b) window.location.replace(b.next ?? "/");
        }}
        className="flex flex-col gap-3"
      >
        <p className="text-t14 text-muted">
          Enter the code sent to <span className="text-text">{email}</span>, or tap the link in the email on this device.
        </p>
        <label htmlFor="code" className="label">
          Code
        </label>
        <input id="code" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={10} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} className={`${input} money tracking-[0.3em]`} />
        {error && <p role="alert" className="text-t13 text-bad">{error}</p>}
        <button type="submit" disabled={busy || code.length < 6} className={primary}>
          {busy ? "Checking…" : "Sign in"}
        </button>
        <button type="button" onClick={() => setStep("email")} className="min-h-[44px] text-t13 text-muted">
          Use a different email
        </button>
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <a href="/api/auth/google" className="flex h-12 items-center justify-center gap-2 rounded-[12px] border border-border bg-raised text-t15 font-medium text-text active:scale-[0.98]">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z" />
          <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
          <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6h-4a12 12 0 0 0 0 10.8l4-3.1z" />
          <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z" />
        </svg>
        Continue with Google
      </a>
      <div className="flex items-center gap-3 text-t12 text-muted">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (await sendCode()) setStep("code");
        }}
        className="flex flex-col gap-3"
      >
        <label htmlFor="email" className="label">
          Email
        </label>
        <input aria-hidden="true" tabIndex={-1} autoComplete="off" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        <input id="email" type="email" autoComplete="email" inputMode="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
        {error && <p role="alert" className="text-t13 text-bad">{error}</p>}
        <button type="submit" disabled={busy || checking || !email.includes("@")} className={primary}>
          {checking ? "Checking this device…" : busy ? "Sending…" : "Email me a sign-in code"}
        </button>
      </form>
      <button type="button" disabled={!email.includes("@")} onClick={() => setStep("code")} className="min-h-[40px] text-t13 text-accent disabled:text-muted">
        I already have a code
      </button>
      <p className="text-t12 text-muted">No password needed. New here? This creates your account.</p>
    </div>
  );
}
