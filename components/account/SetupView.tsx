"use client";
/** "Your data": connect your own Google Sheet, upload a statement each month, add by hand, or (soon) email. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/primitives";
import { ImportPanel } from "./ImportPanel";
import { LinkSheetForm } from "./AccountCard";
import { AssistantSetup } from "./AssistantSetup";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
type Sources = { ownerSheetLinked?: boolean; rules?: Record<string, string>; sheet: { url: string; connectedAt: string; lastOkAt: string | null; lastError: string | null } | null; imports: Array<{ at: string; file_name: string; added: number; skipped_duplicates: number }>; expenses: number };
const field = "h-11 w-full rounded-[12px] border border-border bg-raised px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

function Option({ id, title, tag, open, onToggle, children, summary }: { id: string; title: string; tag?: React.ReactNode; open: boolean; onToggle: () => void; children: React.ReactNode; summary: string }) {
  return (
    <section className="surface rounded-[20px]">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} className="flex w-full items-start justify-between gap-3 p-4 text-left">
        <span>
          <span className="flex items-center gap-2 text-t16 font-semibold">
            {title} {tag}
          </span>
          <span className="mt-0.5 block text-t13 text-muted">{summary}</span>
        </span>
        <span aria-hidden="true" className={`mt-1 text-muted transition-transform ${open ? "rotate-90" : ""}`}>
          ›
        </span>
      </button>
      {open && (
        <div id={id} className="border-t border-border p-4">
          {children}
        </div>
      )}
    </section>
  );
}

export function SetupView({ name }: { name: string }) {
  const [src, setSrc] = useState<Sources | null>(null);
  const [open, setOpen] = useState<"sheet" | "upload" | "hand" | "email" | "assistant" | null>("upload");
  const load = useCallback(async () => {
    const r = await fetch("/api/sources", { cache: "no-store" }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as ({ ok: boolean } & Sources) | null;
    if (b?.ok) setSrc(b);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const toggle = (k: typeof open) => setOpen(open === k ? null : k);

  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col gap-3 bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+24px)]" style={{ paddingTop: "calc(env(safe-area-inset-top) + 20px)" }}>
      <div className="flex items-center justify-between">
        <Link href="/" className="flex min-h-[44px] items-center text-t15 text-accent">
          ‹ Dashboard
        </Link>
      </div>
      <h1 className="text-t28 font-bold tracking-[-0.02em]">Your data</h1>
      <p className="-mt-1 text-t15 text-muted">
        {name}, choose how your expenses get into Broke Meter. You can use more than one way, and switch any time. Only you can see your data.
      </p>
      {src && (
        <p className="text-t13 text-muted">
          Now: {src.sheet ? "reading your Google Sheet" : `${src.expenses} ${src.expenses === 1 ? "expense" : "expenses"} in your account`}
          {src.imports[0] ? ` · last upload ${dateFmt.format(new Date(src.imports[0].at))}` : ""}
        </p>
      )}

      {src && !src.sheet && !src.ownerSheetLinked && (
        <section className="rounded-[20px] border border-accent/40 bg-accent/10 p-4">
          <h2 className="text-t16 font-semibold">Already have the Broke Meter sheet?</h2>
          <p className="mt-0.5 text-t13 text-muted">If you own the original sheet (the one Instinct fills), enter its passcode to open it in this account.</p>
          <LinkSheetForm />
        </section>
      )}

      <Option id="o-upload" title="Upload a statement" tag={<Badge tone="accent">Monthly</Badge>} summary="The PDF, CSV or Excel statement from your bank or card, once a month. Duplicates are skipped." open={open === "upload"} onToggle={() => toggle("upload")}>
        {src?.sheet ? <p className="text-t13 text-muted">Uploads go into your account; while a Google Sheet is connected, the dashboard shows the sheet. Disconnect it below to use uploads.</p> : null}
        <ImportPanel onDone={load} rules={src?.rules} />
      </Option>

      <Option id="o-sheet" title="Your own Google Sheet" tag={src?.sheet ? <Badge tone="accent">Connected</Badge> : undefined} summary="Keep a sheet like the owner's (you, or an assistant, fill it in). Broke Meter reads it." open={open === "sheet"} onToggle={() => toggle("sheet")}>
        <SheetSetup src={src} onChange={load} />
      </Option>

      <Option id="o-assistant" title="Let an assistant fill it" tag={<Badge tone="accent">Automatic</Badge>} summary="Instinct, Claude, ChatGPT, Gemini or similar reads your bank alerts and receipts and fills your sheet. Step-by-step setup." open={open === "assistant"} onToggle={() => toggle("assistant")}>
        <AssistantSetup
          name={name}
          sheetConnected={!!src?.sheet}
          onOpenSheet={() => {
            setOpen("sheet");
            requestAnimationFrame(() => document.getElementById("o-sheet")?.scrollIntoView({ behavior: "smooth", block: "center" }));
          }}
        />
      </Option>

      <Option id="o-hand" title="Add by hand" summary="Tap + on any screen to add an expense in a few seconds." open={open === "hand"} onToggle={() => toggle("hand")}>
        <p className="text-t14 text-muted">On the dashboard, tap the round + button. Amount, place and category are enough; add a time if you want it in Trends.</p>
        <Link href="/" className="mt-3 flex min-h-[44px] items-center justify-center rounded-[12px] bg-accent text-t14 font-semibold text-canvas">
          Go to dashboard
        </Link>
      </Option>

      <Option id="o-email" title="Connect your email" tag={<Badge tone="flag">Coming soon</Badge>} summary="Bank alerts and order emails turned into expenses automatically, like the owner's assistant." open={open === "email"} onToggle={() => toggle("email")}>
        <p className="text-t14 text-muted">
          You&apos;ll get a private Broke Meter address and set your email to forward bank alerts and order receipts to it. Each email becomes an expense (with the time it happened), and nothing else in your inbox is read.
        </p>
        <p className="mt-2 text-t13 text-muted">Until then, upload a statement once a month or connect a sheet.</p>
      </Option>
      <Link href="/" className="mt-2 flex min-h-[48px] items-center justify-center rounded-[12px] border border-border text-t15 font-medium">
        Skip for now
      </Link>
    </main>
  );
}

function SheetSetup({ src, onChange }: { src: Sources | null; onChange: () => Promise<void> }) {
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function copyScript() {
    const t = await fetch("/broke-meter-script.gs.txt").then((r) => r.text());
    try {
      await navigator.clipboard.writeText(t);
      setCopied(true);
    } catch {
      window.open("/broke-meter-script.gs.txt", "_blank");
    }
  }
  async function connect(method: "POST" | "DELETE") {
    setBusy(true);
    setMsg(null);
    const r = await fetch("/api/sources", { method, headers: H, body: JSON.stringify(method === "POST" ? { kind: "sheet", url, key } : { kind: "sheet" }) }).catch(() => null);
    const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string };
    setBusy(false);
    if (r?.ok && b?.ok) {
      setMsg({ tone: "ok", text: method === "POST" ? "Connected. Your dashboard now reads this sheet." : "Disconnected." });
      setUrl("");
      setKey("");
      await onChange();
    } else setMsg({ tone: "bad", text: b?.message ?? "Couldn't connect. Check the link and key." });
  }

  if (src?.sheet) {
    return (
      <div className="flex flex-col gap-2 text-t14">
        <p>
          Connected <span className="text-muted">({src.sheet.url})</span>
        </p>
        <p className="text-t13 text-muted">{src.sheet.lastError ? `Last check failed: ${src.sheet.lastError}` : src.sheet.lastOkAt ? `Last read ${dateFmt.format(new Date(src.sheet.lastOkAt))}` : ""}</p>
        {msg && <p className={`text-t13 ${msg.tone === "ok" ? "text-accent" : "text-bad"}`}>{msg.text}</p>}
        <button type="button" disabled={busy} onClick={() => void connect("DELETE")} className="min-h-[44px] rounded-[12px] border border-border text-t14 text-bad">
          Disconnect sheet
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 text-t14">
      <ol className="flex list-decimal flex-col gap-2 pl-5 text-muted marker:text-text">
        <li>
          Create a blank Google Sheet:{" "}
          <a href="https://sheets.new" target="_blank" rel="noreferrer" className="text-accent">
            sheets.new
          </a>
          .
        </li>
        <li>
          In the sheet: <span className="text-text">Extensions → Apps Script</span>. Delete what&apos;s there and paste the Broke Meter script.{" "}
          <button type="button" onClick={() => void copyScript()} className="text-accent underline-offset-2 active:underline">
            {copied ? "Script copied ✓" : "Copy the script"}
          </button>
        </li>
        <li>
          Save, choose <span className="text-text">setupBrokeMeter</span> in the function menu, press <span className="text-text">Run</span> and allow access. It adds the Transactions, Income and Splits tabs and shows your{" "}
          <span className="text-text">read key</span>.
        </li>
        <li>
          <span className="text-text">Deploy → New deployment → Web app</span>, Execute as: Me, Who has access: Anyone → Deploy. Copy the <span className="text-text">Web app URL</span>.
        </li>
        <li>Paste both below.</li>
      </ol>
      <label className="flex flex-col gap-1 text-t12 text-muted">
        Web app URL
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" autoCapitalize="none" autoCorrect="off" className={field} />
      </label>
      <label className="flex flex-col gap-1 text-t12 text-muted">
        Read key
        <input value={key} onChange={(e) => setKey(e.target.value.trim())} autoCapitalize="none" autoCorrect="off" className={`${field} money`} />
      </label>
      {msg && <p className={`text-t13 ${msg.tone === "ok" ? "text-accent" : "text-bad"}`}>{msg.text}</p>}
      <button type="button" disabled={busy || !url || !key} onClick={() => void connect("POST")} className="h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas disabled:opacity-50">
        {busy ? "Checking your sheet…" : "Connect"}
      </button>
      <p className="text-t12 text-muted">
        Fill the Transactions tab with one row per expense (Date, Amount, Merchant, Category, …). Broke Meter only reads your sheet; your key is stored encrypted. For times in Trends, add <span className="money">[time HH:MM transaction IST]</span> in Notes.
      </p>
    </div>
  );
}
