"use client";
/** Upload a CSV/Excel statement: read in the browser, confirm columns, preview, import (server re-validates). */
import { useEffect, useMemo, useState } from "react";
import { EMPTY_ACCOUNTS, setBalance, type AccountsState } from "@/lib/accounts";
import { saveAccounts } from "@/components/views/BalancesView";
import { FIELD_LABELS, findHeader, guessMapping, parseCsv, reviewReasons, toImportRows, type Cell, type Field, type Mapping, type StatementKind } from "@/lib/importParse";
import Link from "next/link";
import { extractPdfItems, guessStatementKind, itemsToRows, PdfPasswordError, type PdfJs } from "@/lib/pdfRows";
import { categoryLabel } from "@/lib/categories";
import { formatINR, toPaise } from "@/lib/money";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const MAP_FIELDS: Field[] = ["date", "merchant", "amount", "debit", "credit", "drcr", "category", "notes", "payment", "time"];

async function loadPdfjs(): Promise<PdfJs> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  return pdfjs as unknown as PdfJs;
}

/** PDF statements are read here on the device (password included); only expense lines are sent later. */
/** Same cap as the server (ImportBody in lib/server/sourceHandlers.ts). */
const MAX_IMPORT_ROWS = 3000;

async function readPdf(f: File, password?: string): Promise<{ rows: Cell[][]; kind: StatementKind }> {
  const { items, text } = await extractPdfItems(await loadPdfjs(), new Uint8Array(await f.arrayBuffer()), password);
  if (!items.length) throw new Error("This PDF has no readable text (it may be a scanned image). Download the statement again as a regular PDF, CSV or Excel.");
  const { rows, headerFound } = itemsToRows(items);
  if (!headerFound) throw new Error("Couldn't find the transactions table in this PDF. Try the CSV or Excel download from your bank instead.");
  return { rows, kind: guessStatementKind(text) };
}

async function readFile(f: File): Promise<Cell[][]> {
  if (/\.xlsx$/i.test(f.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    return (await readSheet(f)) as Cell[][];
  }
  if (/\.xls$/i.test(f.name)) throw new Error("Old .xls files aren't supported. In Excel, use File → Save As → .xlsx or .csv.");
  return parseCsv(await f.text());
}

export function ImportPanel({ onDone, rules = {} }: { onDone: () => Promise<void>; rules?: Record<string, string> }) {
  const [file, setFile] = useState<string>("");
  const [rows, setRows] = useState<Cell[][] | null>(null);
  const [header, setHeader] = useState(-1);
  const [mapping, setMapping] = useState<Mapping>({});
  const [negativeIsSpend, setNegativeIsSpend] = useState(true);
  const [kind, setKind] = useState<StatementKind>("bank");
  const [pending, setPending] = useState<{ file: File; wrong: boolean } | null>(null);
  const [password, setPassword] = useState("");
  /** Import gate (owner, Part B): flagged rows must be ticked one by one; the total must be confirmed. */
  const [approved, setApproved] = useState<Set<number>>(new Set());
  const [totalOk, setTotalOk] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [incomePick, setIncomePick] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  /** Closing balance → Accounts (owner: balances typed + from statements). */
  const [accounts, setAccounts] = useState<AccountsState | null>(null);
  const [saveBal, setSaveBal] = useState(true);
  const [balTo, setBalTo] = useState<string>("new");
  const [balName, setBalName] = useState("Bank account");
  useEffect(() => {
    void fetch("/api/accounts", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { accounts?: AccountsState } | null) => {
        if (!b?.accounts) return;
        setAccounts(b.accounts);
        const bank = b.accounts.accounts.find((a) => a.kind === "bank");
        if (bank) setBalTo(bank.id);
      })
      .catch(() => {});
  }, []);

  async function pick(f: File | undefined, pendingPassword?: string) {
    setMsg(null);
    if (pendingPassword === undefined) setPending(null);
    if (!f) return;
    if (f.size > 5_000_000) return setMsg({ tone: "bad", text: "That file is over 5 MB. Export one month at a time." });
    try {
      let r: Cell[][];
      if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") {
        try {
          const pdf = await readPdf(f, pendingPassword);
          r = pdf.rows;
          setKind(pdf.kind);
          setPending(null);
          setPassword("");
        } catch (e) {
          if (e instanceof PdfPasswordError) {
            setPending({ file: f, wrong: e.wrong });
            setFile(f.name);
            setRows(null);
            return;
          }
          throw e;
        }
      } else r = await readFile(f);
      const h = findHeader(r);
      setApproved(new Set());
      setIncomePick(new Set());
      setTotalOk(false);
      setDone(null);
      setFile(f.name);
      setRows(r);
      setHeader(h);
      const m = h >= 0 ? guessMapping(r[h]!.map((c) => String(c ?? ""))) : {};
      setMapping(m);
      // Single amount column: guess the sign used for spending from the data (most lines are spending).
      if (h >= 0 && m.amount !== undefined && m.debit === undefined) {
        const vals = r.slice(h + 1).map((x) => String(x[m.amount!] ?? "").trim()).filter(Boolean);
        setNegativeIsSpend(vals.filter((v) => /^-|^\(/.test(v)).length > vals.length / 2);
      }
      if (h < 0) setMsg({ tone: "bad", text: "Couldn't find the header row (Date, Description, Amount). Check the file is a statement or the Broke Meter template." });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof Error ? e.message : "Couldn't read that file." });
    }
  }

  const headerCells = rows && header >= 0 ? rows[header]!.map((c) => String(c ?? "")) : [];
  const parsed = rows && header >= 0 && mapping.date !== undefined && mapping.merchant !== undefined ? toImportRows(rows, header, mapping, { negativeIsSpend, kind, rules }) : null;
  const review = useMemo(() => {
    if (!parsed) return null;
    const seen = new Map<string, number>();
    for (const r of parsed.rows) seen.set(`${r.date}|${r.amount}|${r.merchant}`, (seen.get(`${r.date}|${r.amount}|${r.merchant}`) ?? 0) + 1);
    const reasons = parsed.rows.map((r, i) => reviewReasons(r, { learned: parsed.learned[i], duplicate: (seen.get(`${r.date}|${r.amount}|${r.merchant}`) ?? 0) > 1 }));
    const flagged = reasons.flatMap((x, i) => (x.length ? [i] : []));
    const include = parsed.rows.map((_, i) => reasons[i]!.length === 0 || approved.has(i));
    const chosen = parsed.rows.filter((_, i) => include[i]);
    const totalP = chosen.reduce((a, r) => a + (Number.isNaN(toPaise(r.amount)) ? 0 : toPaise(r.amount)), 0);
    const dates = chosen.map((r) => r.date).sort();
    const biggest = [...chosen].sort((a, b) => toPaise(b.amount) - toPaise(a.amount)).slice(0, 3);
    return { reasons, flagged, chosen, totalP, from: dates[0], to: dates[dates.length - 1], biggest };
  }, [parsed, approved]);
  const singleAmount = mapping.amount !== undefined && mapping.debit === undefined && mapping.credit === undefined;

  const tooMany = (review?.chosen.length ?? 0) > MAX_IMPORT_ROWS;
  const closing = kind === "bank" ? parsed?.closing : undefined;
  async function submit() {
    if ((!review?.chosen.length && !incomePick.size) || !totalOk || tooMany) return;
    setBusy(true);
    setMsg(null);
    const r = await fetch("/api/expenses/import", { method: "POST", headers: H, body: JSON.stringify({ fileName: file, rows: review?.chosen ?? [], income: (parsed?.income ?? []).filter((_, i) => incomePick.has(i)) }) }).catch(() => null);
    const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string; added?: number; incomeAdded?: number; skippedDuplicates?: number; rejectedCount?: number };
    setBusy(false);
    if (r?.ok && b?.ok) {
      setMsg({ tone: "ok", text: `Added ${b.added} expenses${b.incomeAdded ? ` and ${b.incomeAdded} income or refund line${b.incomeAdded === 1 ? "" : "s"}` : ""}${b.skippedDuplicates ? `, skipped ${b.skippedDuplicates} already imported` : ""}${b.rejectedCount ? `, ${b.rejectedCount} lines couldn't be used` : ""}.` });
      let balNote = "";
      if (closing && saveBal) {
        const base = accounts ?? EMPTY_ACCOUNTS;
        const existing = base.accounts.find((a) => a.id === balTo);
        const next = setBalance(base, { id: existing?.id, name: existing?.name ?? (balName.trim() || "Bank account"), kind: existing?.kind ?? "bank", balanceP: closing.balanceP, asOf: closing.date, source: "statement" });
        if (next !== base) {
          const sv = await saveAccounts(next);
          balNote = sv.ok ? ` Balance saved to Accounts.` : ` The balance wasn't saved (${sv.message ?? "try again"}).`;
          if (sv.ok) setAccounts(next);
        } else balNote = " Your account already has a newer balance, so it was kept.";
      }
      setMsg((m) => (m ? { ...m, text: m.text + balNote } : m));
      setRows(null);
      setDone(b.added ?? 0);
      await onDone();
    } else setMsg({ tone: "bad", text: b?.message ?? "Import failed. Try again." });
  }

  return (
    <div className="flex flex-col gap-3 text-t14">
      <label className="flex min-h-[52px] cursor-pointer items-center justify-center rounded-[12px] border border-dashed border-border bg-raised px-3 text-center text-t14 font-medium">
        {file ? `${file} · choose another` : "Choose a PDF, CSV or Excel statement"}
        <input type="file" accept=".pdf,application/pdf,.csv,.xlsx,.xls,text/csv" className="sr-only" onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = ""; // allow choosing the same file again
          }} />
      </label>
      <p className="text-t12 text-muted">
        Use the monthly statement PDF your bank emails you, or download one from net banking (PDF, CSV or Excel), or use the{" "}
        <a href="/broke-meter-template.csv" download className="text-accent">
          Broke Meter template
        </a>
        . The file is read on this phone; only the expense lines are sent.
      </p>

      {pending && (
        <form
          className="flex flex-col gap-2 rounded-[12px] border border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void pick(pending.file, password);
          }}
        >
          <label htmlFor="pdf-pass" className="text-t13">
            {pending.wrong ? "That password didn't open it. Try again." : "This statement is password-protected."}
            <span className="block text-t12 text-muted">Banks usually use part of your name, date of birth or customer ID; the statement email says which. It&apos;s only used on this device.</span>
          </label>
          <input id="pdf-pass" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 rounded-[12px] border border-border bg-raised px-3 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
          <button type="submit" disabled={!password} className="min-h-[44px] rounded-[12px] bg-accent text-t14 font-semibold text-canvas disabled:opacity-50">
            Open statement
          </button>
        </form>
      )}

      {rows && header >= 0 && (
        <>
          <label className="flex items-center justify-between gap-3 text-t13">
            <span>This statement is for</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as StatementKind)} className="h-10 rounded-[10px] border border-border bg-raised px-2 text-t13 text-text">
              <option value="bank">a bank account (UPI, debit card…)</option>
              <option value="credit">a credit card</option>
            </select>
          </label>
          <details className="rounded-[12px] border border-border p-3">
            <summary className="cursor-pointer text-t13 font-medium">Columns (found automatically, change if wrong)</summary>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {MAP_FIELDS.map((f) => (
                <label key={f} className="flex flex-col gap-1 text-t12 text-muted">
                  {FIELD_LABELS[f]}
                  <select
                    value={mapping[f] ?? ""}
                    onChange={(e) => setMapping({ ...mapping, [f]: e.target.value === "" ? undefined : Number(e.target.value) })}
                    className="h-10 rounded-[10px] border border-border bg-raised px-2 text-t13 text-text"
                  >
                    <option value="">—</option>
                    {headerCells.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </details>
          {singleAmount && (
            <label className="flex items-center justify-between gap-3 text-t13">
              <span>Money spent shows as a negative number</span>
              <input type="checkbox" checked={negativeIsSpend} onChange={(e) => setNegativeIsSpend(e.target.checked)} className="h-5 w-5 accent-[var(--accent)]" />
            </label>
          )}
          {parsed && review && (
            <div className="flex flex-col gap-3">
              <p className="text-t13 text-muted">
                {parsed.rows.length} expenses found
                {parsed.skippedIncoming ? ` · ${parsed.skippedIncoming} incoming (salary, refunds, credits) skipped` : ""}
                {parsed.skippedCash ? ` · ${parsed.skippedCash} ATM cash withdrawals skipped (add cash spends by hand)` : ""}
                {parsed.errors.length ? ` · ${parsed.errors.length} lines can't be read (e.g. line ${parsed.errors[0]!.line}: ${parsed.errors[0]!.reason})` : ""}
              </p>
              {closing && (
                <div className="rounded-[12px] border border-border p-3">
                  <label className="flex min-h-[44px] items-center justify-between gap-3">
                    <span>
                      <span className="block text-t13 font-semibold">Closing balance {formatINR(closing.balanceP)}</span>
                      <span className="block text-t12 text-muted">on {closing.date} · save it to Accounts → Balances</span>
                    </span>
                    <input type="checkbox" checked={saveBal} onChange={(e) => setSaveBal(e.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
                  </label>
                  {saveBal && (
                    <div className="mt-2 flex flex-col gap-2">
                      <select value={balTo} onChange={(e) => setBalTo(e.target.value)} aria-label="Which account" className="h-10 rounded-[10px] border border-border bg-raised px-2 text-t13 text-text">
                        {(accounts?.accounts ?? []).filter((a) => a.kind === "bank").map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                        <option value="new">New bank account…</option>
                      </select>
                      {balTo === "new" && <input value={balName} maxLength={40} onChange={(e) => setBalName(e.target.value)} aria-label="Account name" placeholder="e.g. HDFC Savings" className="h-10 rounded-[10px] border border-border bg-raised px-2 text-t13 text-text" />}
                    </div>
                  )}
                </div>
              )}
              {tooMany && (
                <p role="alert" className="text-t13 font-semibold text-bad">
                  One upload takes up to {MAX_IMPORT_ROWS.toLocaleString("en-IN")} expenses. Split the statement into smaller date ranges (for example one month each) and upload each part.
                </p>
              )}

              {parsed.income.length > 0 && (
                <div className="rounded-[12px] border border-accent/40 p-3">
                  <p className="text-t13 font-semibold">Money in found</p>
                  <p className="text-t12 text-muted">Tick salary to count it as income, and refunds to take them off your spending.</p>
                  <ul className="mt-1">
                    {parsed.income.map((x, i) => (
                      <li key={i}>
                        <label className="flex min-h-[48px] items-center gap-3 py-1 text-t13">
                          <input
                            type="checkbox"
                            checked={incomePick.has(i)}
                            onChange={(e) => {
                              const n = new Set(incomePick);
                              if (e.target.checked) n.add(i);
                              else n.delete(i);
                              setIncomePick(n);
                            }}
                            className="h-5 w-5 shrink-0 accent-[var(--accent)]"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {x.kind === "refund" ? "Refund" : "Salary"} · {x.date}
                            {x.from ? ` · ${x.from}` : ""}
                          </span>
                          <span className="money shrink-0 text-good">{formatINR(toPaise(x.amount))}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {review.flagged.length > 0 && (
                <div className="rounded-[12px] border border-flag/40 p-3">
                  <p className="text-t13 font-semibold">Check these {review.flagged.length} before importing</p>
                  <p className="text-t12 text-muted">Tick the ones that are right. Unticked lines are left out; you can add them later.</p>
                  <ul className="mt-2 flex flex-col">
                    {review.flagged.map((i) => {
                      const r = parsed.rows[i]!;
                      return (
                        <li key={i} className="border-t border-border first:border-t-0">
                          <label className="flex min-h-[48px] items-start gap-3 py-2">
                            <input
                              type="checkbox"
                              checked={approved.has(i)}
                              onChange={(e) => {
                                const n = new Set(approved);
                                if (e.target.checked) n.add(i);
                                else n.delete(i);
                                setApproved(n);
                                setTotalOk(false);
                              }}
                              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]"
                            />
                            <span className="min-w-0 flex-1 text-t13">
                              <span className="flex justify-between gap-2">
                                <span className="truncate">
                                  {r.date} · {r.merchant}
                                </span>
                                <span className="money shrink-0">{Number.isNaN(toPaise(r.amount)) ? r.amount : formatINR(toPaise(r.amount))}</span>
                              </span>
                              <span className="block text-t12 text-flag">{review.reasons[i]!.join(" · ")}</span>
                              <span className="block text-t12 text-muted">{categoryLabel(r.category)}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div className="rounded-[12px] border border-border p-3">
                <p className="text-t13 text-muted">You&apos;re adding</p>
                <p className="money text-t24 font-semibold">{formatINR(review.totalP)}</p>
                <p className="text-t13 text-muted">
                  {review.chosen.length} expenses{review.from ? ` · ${review.from} to ${review.to}` : ""}
                </p>
                {review.biggest.length > 0 && (
                  <p className="mt-1 text-t12 text-muted">Biggest: {review.biggest.map((r) => `${r.merchant} ${formatINR(toPaise(r.amount))}`).join(", ")}</p>
                )}
                <label className="mt-3 flex items-start gap-3 text-t13">
                  <input type="checkbox" checked={totalOk} onChange={(e) => setTotalOk(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]" />
                  <span>This matches the money spent on my statement{parsed.skippedCash ? " (not counting ATM cash)" : ""}.</span>
                </label>
              </div>
              <p className="text-t12 text-muted">Categories come from your file, your past edits, or well-known merchants (Swiggy, Uber, Amazon…). Change any later from Transactions; Broke Meter remembers it next time.</p>
            </div>
          )}
          <button type="button" disabled={busy || (!review?.chosen.length && !incomePick.size) || !totalOk || tooMany} onClick={() => void submit()} className="h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas disabled:opacity-50">
            {busy ? "Importing…" : `Import ${review?.chosen.length ?? 0} expenses`}
          </button>
        </>
      )}
      {msg && <p className={`text-t13 ${msg.tone === "ok" ? "text-accent" : "text-bad"}`}>{msg.text}</p>}
      {done !== null && done > 0 && (
        <Link href="/" className="flex h-12 items-center justify-center rounded-[12px] bg-accent text-t15 font-semibold text-canvas">
          View my dashboard
        </Link>
      )}
    </div>
  );
}
