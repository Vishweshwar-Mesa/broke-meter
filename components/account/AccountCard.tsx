"use client";
/** Settings → Account: who's signed in, sign out, and (owner only) link this account to the Google Sheet. */
import { useState } from "react";
import { Card } from "@/components/ui/primitives";
import type { Account } from "@/components/data/useDashboard";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };

export function LinkSheetForm() {
  const [passcode, setPasscode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="mt-3 flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        const r = await fetch("/api/account/link-sheet", { method: "POST", headers: H, body: JSON.stringify({ passcode }) }).catch(() => null);
        const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
        setBusy(false);
        if (r?.ok && b?.ok) window.location.reload();
        else setMsg(b?.message ?? "Couldn't link. Try again.");
      }}
    >
      <label htmlFor="link-pass" className="text-t12 text-muted">
        Your dashboard passcode
      </label>
      <input id="link-pass" type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} className="h-11 rounded-[12px] border border-border bg-raised px-3 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
      {msg && <p className="text-t13 text-bad">{msg}</p>}
      <button type="submit" disabled={busy || !passcode} className="min-h-[44px] rounded-[12px] bg-accent text-t14 font-semibold text-canvas disabled:opacity-50">
        Link the Google Sheet
      </button>
    </form>
  );
}

export function AccountCard({ account, dataMode, ownerSheetLinked = true }: { account: Account; dataMode: "sheet" | "app" | "own_sheet" | "demo"; ownerSheetLinked?: boolean }) {
  const [linking, setLinking] = useState(false);

  if (dataMode === "demo") {
    return (
      <Card title="Account">
        <p className="text-t13 text-muted">You&apos;re looking at a demo with sample data. Create a free account to track your own expenses.</p>
        <a href="/demo?exit=1" className="mt-3 flex min-h-[44px] items-center justify-center rounded-[12px] bg-accent text-t14 font-semibold text-canvas">
          Create my account
        </a>
      </Card>
    );
  }
  if (account?.mode === "unlinked") {
    return (
      <Card title="Account">
        <p className="text-t14">Signed in as {account.email}</p>
        <p className="mt-1 text-t13 text-muted">Link this account to your Google Sheet so it opens your dashboard on any device.</p>
        <LinkSheetForm />
      </Card>
    );
  }
  if (!account) {
    return (
      <Card title="Account">
        <p className="text-t13 text-muted">This device is using the owner&apos;s passcode. Sign in with an account to keep your own profile.</p>
        <a href="/signin" className="mt-3 flex min-h-[44px] items-center justify-center rounded-[12px] border border-border text-t14 font-medium">
          Sign in
        </a>
      </Card>
    );
  }
  return (
    <Card title="Account">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent/15 text-t17 font-semibold text-accent">
          {account.name.trim().charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-t16 font-medium">{account.name}</span>
          <span className="block truncate text-t12 text-muted">
            {account.handle ? `@${account.handle} · ` : ""}
            {account.email ?? ""}
          </span>
        </span>
      </div>
      <p className="mt-3 text-t12 text-muted">{dataMode === "sheet" ? "Your data comes from your Google Sheet (kept up to date by Instinct)." : dataMode === "own_sheet" ? "Your data comes from your own Google Sheet." : "Your expenses are stored privately in your account."}</p>

      {dataMode === "app" &&
        !ownerSheetLinked &&
        (linking ? (
          <LinkSheetForm />
        ) : (
          <button type="button" onClick={() => setLinking(true)} className="mt-3 min-h-[40px] text-left text-t13 text-muted underline-offset-2 active:underline">
            Own the Google Sheet? Link it to this account
          </button>
        ))}

      {dataMode !== "sheet" && (
        <a href="/setup" className="mt-3 flex min-h-[44px] items-center justify-center rounded-[12px] bg-accent/15 text-t14 font-semibold text-accent">
          Your data: sheet, upload or email
        </a>
      )}
      <button
        type="button"
        onClick={async () => {
          await fetch("/api/auth/signout", { method: "POST", headers: H }).catch(() => null);
          window.location.replace("/signin");
        }}
        className="mt-3 min-h-[44px] w-full rounded-[12px] border border-border text-t14 font-medium text-bad"
      >
        Sign out
      </button>
      <PrivacyControls email={account.email} />
    </Card>
  );
}

/** Export, delete (type your email to confirm), privacy notice. */
function PrivacyControls({ email }: { email: string | null }) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-4 flex flex-col gap-2 border-t border-border pt-3 text-t13">
      <a href="/api/account/export" className="flex min-h-[44px] items-center text-accent">
        Export my data (JSON)
      </a>
      <a href="/privacy" className="flex min-h-[44px] items-center text-muted">
        Privacy notice
      </a>
      {!confirming ? (
        <button type="button" onClick={() => setConfirming(true)} className="flex min-h-[44px] items-center text-left text-bad">
          Delete my account
        </button>
      ) : (
        <form
          className="flex flex-col gap-2 rounded-[12px] border border-bad/40 p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            const r = await fetch("/api/account", { method: "DELETE", headers: H, body: JSON.stringify({ confirm: typed }) }).catch(() => null);
            const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
            setBusy(false);
            if (r?.ok && b?.ok) window.location.replace("/signin");
            else setMsg(b?.message ?? "Couldn't delete. Try again.");
          }}
        >
          <p className="text-t13">This permanently deletes your account and everything in it. It can&apos;t be undone. A Google Sheet you connected stays in your Google account.</p>
          <label htmlFor="del-email" className="text-t12 text-muted">
            Type {email ?? "your email"} to confirm
          </label>
          <input id="del-email" autoCapitalize="none" autoCorrect="off" value={typed} onChange={(e) => setTyped(e.target.value)} className="h-11 rounded-[12px] border border-border bg-raised px-3 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-bad" />
          {msg && <p className="text-bad">{msg}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setConfirming(false)} className="min-h-[44px] rounded-[12px] border border-border">
              Keep my account
            </button>
            <button type="submit" disabled={busy || !email || typed.trim().toLowerCase() !== email.toLowerCase()} className="min-h-[44px] rounded-[12px] bg-bad font-semibold text-canvas disabled:opacity-40">
              Delete forever
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
