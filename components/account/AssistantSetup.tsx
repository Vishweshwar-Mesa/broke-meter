"use client";
/**
 * "Let an assistant fill it": step-by-step setup for Instinct or any other email assistant that writes the user's
 * own Broke Meter sheet. Builds the brief from the app's real reading rules, then checks the sheet with the same
 * parser the dashboard uses and writes a fix request naming the rows.
 */
import { useEffect, useMemo, useState } from "react";
import { ASSISTANTS, ASSISTANT_NEEDS, ASSISTANT_STEPS, assistantBrief, fixRequest, quickPrompts, sheetHealth, type AssistantId, type SheetHealth } from "@/lib/assistantSetup";
import { parseSheet } from "@/lib/model";
import type { SheetResponse } from "@/lib/schema";
import { istDate } from "@/lib/dates";

const field = "w-full rounded-[12px] border border-border bg-raised px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
const LS = "bm.assistantSetup";

type Saved = { assistant: AssistantId; accounts: string; backfill: string; splits: boolean; balances: boolean; sheetLink?: string };
const SHEET_LINK = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}/;
function load(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(LS) ?? "null") as Saved | null;
  } catch {
    return null;
  }
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-t12 font-semibold ${done ? "bg-accent text-canvas" : "border border-border text-muted"}`}>
        {done ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-t15 font-semibold">{title}</p>
        <div className="mt-1 text-t14 text-muted">{children}</div>
      </div>
    </li>
  );
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AssistantSetup({ name, sheetConnected, onOpenSheet }: { name: string; sheetConnected: boolean; onOpenSheet: () => void }) {
  const [assistant, setAssistant] = useState<AssistantId>("instinct");
  const [accounts, setAccounts] = useState("");
  const [backfill, setBackfill] = useState("");
  const [splits, setSplits] = useState(false);
  const [balances, setBalances] = useState(true);
  const [sheetLink, setSheetLink] = useState("");
  // Restore what this person typed last time (per device), after hydration.
  useEffect(() => {
    const saved = load();
    if (!saved) return;
    setAssistant(ASSISTANTS.some((a) => a.id === saved.assistant) ? saved.assistant : "instinct");
    setAccounts(typeof saved.accounts === "string" ? saved.accounts.slice(0, 2000) : "");
    setBackfill(typeof saved.backfill === "string" ? saved.backfill : "");
    setSplits(!!saved.splits);
    setBalances(saved.balances !== false);
    setSheetLink(typeof saved.sheetLink === "string" ? saved.sheetLink.slice(0, 300) : "");
  }, []);
  const [copied, setCopied] = useState<string | null>(null);
  const [health, setHealth] = useState<SheetHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);

  const brief = useMemo(
    () => assistantBrief({ name, accounts: accounts.split("\n"), backfillFrom: /^\d{4}-\d{2}-\d{2}$/.test(backfill) ? (backfill as never) : null, splits, balances }, assistant),
    [name, accounts, backfill, splits, balances, assistant],
  );
  const label = ASSISTANTS.find((a) => a.id === assistant)!.label;
  const who = assistant === "other" ? "your assistant" : label;

  function remember(p: Partial<Saved>) {
    try {
      localStorage.setItem(LS, JSON.stringify({ assistant, accounts, backfill, splits, balances, sheetLink, ...p }));
    } catch {
      /* private mode: nothing to remember */
    }
  }
  async function copyText(id: string, text: string) {
    const ok = await copy(text);
    setCopied(ok ? id : `fail:${id}`);
    remember({});
  }
  const link = SHEET_LINK.exec(sheetLink.trim())?.[0];
  const prompts = useMemo(() => quickPrompts({ backfillFrom: /^\d{4}-\d{2}-\d{2}$/.test(backfill) ? (backfill as never) : null }, link), [backfill, link]);
  async function check() {
    setChecking(true);
    setCheckErr(null);
    const r = await fetch("/api/transactions", { cache: "no-store" }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as { ok?: boolean; mode?: string; message?: string; data?: SheetResponse; config?: { userName: string } } | null;
    setChecking(false);
    if (!b?.ok || !b.data) return setCheckErr(b?.message ?? "Couldn't read your sheet. Try again.");
    if (b.mode !== "own_sheet") return setCheckErr("Connect your Google Sheet first (step 1).");
    setHealth(sheetHealth(parseSheet(b.data, { userName: b.config?.userName }), istDate(new Date())));
  }
  const fix = health ? fixRequest(health) : "";

  return (
    <div className="flex flex-col gap-4">
      <p className="text-t14 text-muted">
        An AI assistant that can read your email can log every payment for you: bank and UPI alerts, card spends, food and ride receipts. It writes them into your own Google Sheet, and Broke Meter reads that sheet. Broke Meter never sees your email.
      </p>

      <ol className="flex flex-col gap-5">
        <Step n={1} title="Create and connect your sheet" done={sheetConnected}>
          {sheetConnected ? (
            <p>Connected. Your assistant will write into this sheet.</p>
          ) : (
            <>
              <p>The assistant needs a Broke Meter sheet to write into. It takes about 3 minutes.</p>
              <button type="button" onClick={onOpenSheet} className="mt-2 min-h-[44px] rounded-[12px] border border-border px-4 text-t14 font-medium text-text">
                Set up the sheet
              </button>
            </>
          )}
        </Step>

        <Step n={2} title="Pick your assistant">
          <div role="radiogroup" aria-label="Assistant" className="mt-1 flex flex-wrap gap-2">
            {ASSISTANTS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={assistant === a.id}
                onClick={() => {
                  setAssistant(a.id);
                  remember({ assistant: a.id });
                }}
                className={`min-h-[40px] rounded-full border px-4 text-t14 ${assistant === a.id ? "border-accent bg-accent/15 text-text" : "border-border text-muted"}`}
              >
                {a.label}
              </button>
            ))}
          </div>
          <p className="mt-3">{who} will need:</p>
          <ul className="mt-1 flex flex-col gap-1.5">
            {ASSISTANT_NEEDS.map((x) => (
              <li key={x.id}>
                <span className="text-text">{x.label}.</span> {x.detail}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-text">How to set up {who}</p>
          <ol className="mt-1 flex list-decimal flex-col gap-1.5 pl-5 marker:text-text">
            {ASSISTANT_STEPS[assistant].map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
          <p className="mt-2 text-t13">Menus move around between app versions. If you can&apos;t find one, ask {who}: “How do I connect Gmail and Google Sheets and schedule a daily task?” It never needs your bank login, passwords or OTPs.</p>
        </Step>

        <Step n={3} title="Tell it about your accounts">
          <label className="mt-1 flex flex-col gap-1 text-t12">
            Your bank accounts, cards and wallets, one per line (optional but helps a lot)
            <textarea
              value={accounts}
              onChange={(e) => setAccounts(e.target.value)}
              onBlur={() => remember({})}
              rows={3}
              placeholder={"HDFC Savings ·1234 (bank)\nHDFC credit card ·5678 (credit)\nPaytm wallet (wallet)"}
              className={`${field} py-2`}
            />
          </label>
          <p className="mt-1 text-t12">Only the last 4 digits. Never your full card or account number.</p>
          <label className="mt-3 flex flex-col gap-1 text-t12">
            Also add past emails from (optional)
            <input type="date" value={backfill} onChange={(e) => setBackfill(e.target.value)} onBlur={() => remember({})} className={`${field} h-11`} />
          </label>
          <div className="mt-3 flex flex-col gap-2 text-t14 text-text">
            <label className="flex min-h-[40px] items-center gap-3">
              <input type="checkbox" checked={balances} onChange={(e) => (setBalances(e.target.checked), remember({ balances: e.target.checked }))} className="h-5 w-5 accent-[var(--accent)]" />
              Keep my account balances (Balances tab)
            </label>
            <label className="flex min-h-[40px] items-center gap-3">
              <input type="checkbox" checked={splits} onChange={(e) => (setSplits(e.target.checked), remember({ splits: e.target.checked }))} className="h-5 w-5 accent-[var(--accent)]" />
              I split bills with friends (Splits tab)
            </label>
          </div>
        </Step>

        <Step n={4} title="Copy the prompts" done={copied === "brief"}>
          <label className="mt-1 flex flex-col gap-1 text-t12">
            Your sheet link (optional: it&apos;s put into the prompts for you)
            <input value={sheetLink} onChange={(e) => setSheetLink(e.target.value)} onBlur={() => remember({})} placeholder="https://docs.google.com/spreadsheets/d/…" autoCapitalize="none" autoCorrect="off" className={`${field} h-11`} />
          </label>
          {sheetLink.trim() && !link && <p className="mt-1 text-t12 text-flag">That isn&apos;t a Google Sheets link (open the sheet and copy the address bar).</p>}
          <ul className="mt-3 flex flex-col gap-3">
            <PromptCard n={1} title="Setup instructions" when={assistant === "other" ? "Paste as its instructions / system prompt" : `Paste into ${label} first (as project / Gem instructions if it has them)`} text={brief} id="brief" copied={copied} onCopy={copyText} long />
            {prompts.map((p) => (
              <PromptCard key={p.id} n={p.n} title={p.title} when={p.when} text={p.text} id={p.id} copied={copied} onCopy={copyText} />
            ))}
          </ul>
        </Step>

        <Step n={5} title="Check what it wrote" done={!!health && health.checks.every((c) => c.status === "ok")}>
          <p>After {who} has run once, Broke Meter checks your sheet the way the dashboard reads it and tells you what to fix.</p>
          <button type="button" disabled={checking || !sheetConnected} onClick={() => void check()} className="mt-2 min-h-[44px] w-full rounded-[12px] border border-border text-t14 font-medium text-text disabled:opacity-50">
            {checking ? "Checking your sheet…" : health ? "Check again" : "Check my sheet"}
          </button>
          {checkErr && <p className="mt-1 text-t13 text-bad">{checkErr}</p>}
          {health && (
            <div className="mt-3 flex flex-col gap-2">
              <p className="text-t13">
                {health.score.ok} of {health.score.total} checks passed
              </p>
              <ul className="flex flex-col gap-2">
                {health.checks.map((c) => (
                  <li key={c.id} className="flex gap-2">
                    <span aria-hidden="true" className={c.status === "ok" ? "text-accent" : c.status === "warn" ? "text-flag" : "text-bad"}>
                      {c.status === "ok" ? "✓" : c.status === "warn" ? "!" : "✕"}
                    </span>
                    <span>
                      <span className="text-text">{c.label}:</span> {c.detail}
                      {c.rows.length > 0 && <span className="block text-t12">Rows {c.rows.join(", ")}{c.rows.length >= 8 ? "…" : ""}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              {fix && (
                <button type="button" onClick={() => void copyText("fix", fix)} className="mt-1 min-h-[44px] w-full rounded-[12px] bg-accent text-t14 font-semibold text-canvas">
                  {copied === "fix" ? `Copied ✓  Paste it into ${who}` : `Copy a fix-it prompt for ${who}`}
                </button>
              )}
            </div>
          )}
        </Step>
      </ol>
    </div>
  );
}

function PromptCard({ n, title, when, text, id, copied, onCopy, long }: { n: number; title: string; when: string; text: string; id: string; copied: string | null; onCopy: (id: string, text: string) => Promise<void>; long?: boolean }) {
  const failed = copied === `fail:${id}`;
  return (
    <li className="rounded-[14px] border border-border bg-raised p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-t14 font-semibold text-text">
            <span className="money text-muted">Prompt {n}</span> · {title}
          </p>
          <p className="text-t12 text-muted">{when}</p>
        </div>
        <button type="button" onClick={() => void onCopy(id, text)} className={`min-h-[40px] shrink-0 rounded-[10px] px-3 text-t13 font-semibold ${copied === id ? "bg-accent/15 text-accent" : "bg-accent text-canvas"}`}>
          {copied === id ? "Copied ✓" : "Copy"}
        </button>
      </div>
      {failed && <p className="mt-1 text-t12 text-bad">Couldn&apos;t copy. Select the text below and copy it.</p>}
      {long ? (
        <details className="mt-1" open={failed}>
          <summary className="min-h-[36px] cursor-pointer py-1.5 text-t12 text-accent">Read it ({text.split("\n").length} lines)</summary>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap text-t12 text-text">{text}</pre>
        </details>
      ) : (
        <p className="mt-2 whitespace-pre-wrap text-t12 text-text">{text}</p>
      )}
    </li>
  );
}
