"use client";
/**
 * Accounts → Balances (owner, 17 Nov 2026). What you have in each account and what you owe on cards,
 * as typed by you or read from an uploaded statement's closing balance. Nothing is estimated: each
 * balance shows its date, and balances older than 30 days are marked out of date.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Card, MoneyText, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { ACCOUNT_KINDS, accountKey, accountsSummary, mergeSheetAccounts, runningBalances, storedOnly, suggestAccounts, withRunning, EMPTY_ACCOUNTS, removeAccount, removeTyped, setBalance, STALE_DAYS, typedLookalikes, type Account, type AccountKind, type AccountsState, type Ledger, type Unplaced as UnplacedItem, type UnplacedWhy, orderingKey } from "@/lib/accounts";
import { shortDate, type ISODate } from "@/lib/dates";
import { formatINR, toPaise } from "@/lib/money";
import { CURRENCIES, curInfo, formatCur, type Cur, type FxTable } from "@/lib/currency";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const field = "h-11 w-full rounded-[12px] border border-border bg-raised px-3 text-t16 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
/** Bank-card faces per account type: same in light and dark, so each card always looks like itself. */
const CARD_STYLE: Record<AccountKind, { bg: string; text: string }> = {
  bank: { bg: "linear-gradient(135deg, #4b36e8 0%, #8b7cff 100%)", text: "text-white" },
  credit: { bg: "linear-gradient(135deg, #17151f 0%, #3b2d52 60%, #ff6a5c 160%)", text: "text-white" },
  cash: { bg: "linear-gradient(135deg, #4fd1a5 0%, #1f9e78 100%)", text: "text-[#0b0b10]" },
  wallet: { bg: "linear-gradient(135deg, #1677ff 0%, #4fd8e0 100%)", text: "text-white" },
};
const KIND_LABEL = Object.fromEntries(ACCOUNT_KINDS.map((k) => [k.id, k.label])) as Record<AccountKind, string>;

export async function saveAccounts(next: AccountsState): Promise<{ ok: boolean; message?: string }> {
  const r = await fetch("/api/accounts", { method: "PUT", headers: H, body: JSON.stringify({ accounts: next.accounts, ...(next.orderings ? { orderings: next.orderings } : {}) }) }).catch(() => null);
  const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
  return { ok: !!(r?.ok && b?.ok), message: b?.message };
}

/** An account's amount: in its own currency when it isn't INR; INR follows the display currency. */
function AcctMoney({ p, cur, className }: { p: number; cur?: Cur; className?: string }) {
  if (!cur || cur === "INR") return <MoneyText p={p} className={className} />;
  return <span className={cx("money", className)}>{formatCur(p / 100, cur)}</span>;
}

const fmtAcct = (p: number, cur?: Cur) => (!cur || cur === "INR" ? formatINR(p) : formatCur(p / 100, cur));
const ago = (days: number) => (days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);

/**
 * `stored` = balances you saved (typed or from a statement); `sheet` = the sheet's Balances tab. The screen
 * shows them merged (one row per account, newest wins) but every save sends only `stored`.
 */
/** "Transactions row 553" only for sheet users (it helps fixing the sheet); app accounts see "payment" / "money in". */
function rowRef(stream: string, row: number, sheetRows: boolean): string {
  if (!sheetRows) return stream === "in" ? "money in" : "payment";
  return `${stream === "in" ? "Income" : "Transactions"} row ${row}`;
}

export function BalancesView({ stored: storedRaw, sheet = [], today, canEdit, demo, refresh, onNeedUnlock, payments = [], ledger = { out: [], in: [] }, fx = null, sheetRows = false }: { sheetRows?: boolean; stored: AccountsState | null; sheet?: Account[]; today: ISODate; canEdit: boolean; demo?: boolean; refresh: () => Promise<unknown>; onNeedUnlock: () => void; payments?: string[]; ledger?: Ledger; fx?: FxTable | null }) {
  const stored = useMemo(() => storedOnly(storedRaw), [storedRaw]);
  const state = useMemo(() => mergeSheetAccounts(stored, sheet), [stored, sheet]);
  // Each balance moved on by the payments and deposits recorded since it was taken (owner, 19 Nov).
  const run = useMemo(() => runningBalances(state?.accounts ?? [], ledger, stored?.orderings ?? [], fx), [state, ledger, stored, fx]);
  const toast = useToast();
  const [deciding, setDeciding] = useState<string | null>(null);
  /** Your answer for a same-day movement: after the balance, already included, or null to undo. */
  const [flash, setFlash] = useState<string | null>(null);
  async function decide(a: Account, d: { row: number; stream: "out" | "in" }, after: boolean | null) {
    if (!canEdit) return onNeedUnlock();
    const k = orderingKey(a, d.stream, d.row);
    setDeciding(k);
    const base = stored ?? EMPTY_ACCOUNTS;
    const rest = (base.orderings ?? []).filter((o) => `${o.key}|${o.asOf}|${o.sheet}|${o.row}` !== k);
    const next: AccountsState = { ...base, orderings: after === null ? rest : [...rest, { key: accountKey(a.name), asOf: a.asOf, sheet: d.stream, row: d.row, after, at: new Date().toISOString() }] };
    const r = await saveAccounts(next);
    setDeciding(null);
    if (!r.ok) return toast(r.message ?? "Couldn't save. Try again.", "error");
    toast(after === null ? "Answer removed" : after ? "Applied: happened after this balance" : "Noted: already in this balance");
    await refresh();
  }
  /** One tap for every same-day movement of an account (owner, 3 Dec: answering one by one was tedious). */
  async function decideAll(a: Account, items: Array<{ row: number; stream: "out" | "in" }>, after: boolean) {
    if (!canEdit) return onNeedUnlock();
    setDeciding("all");
    const base = stored ?? EMPTY_ACCOUNTS;
    const keys = new Set(items.map((d) => orderingKey(a, d.stream, d.row)));
    const rest = (base.orderings ?? []).filter((o) => !keys.has(`${o.key}|${o.asOf}|${o.sheet}|${o.row}`));
    const at = new Date().toISOString();
    const next: AccountsState = { ...base, orderings: [...rest, ...items.map((d) => ({ key: accountKey(a.name), asOf: a.asOf, sheet: d.stream, row: d.row, after, at }))].slice(-300) };
    const r = await saveAccounts(next);
    setDeciding(null);
    if (!r.ok) return toast(r.message ?? "Couldn't save. Try again.", "error");
    toast(after ? `Applied all ${items.length}` : `Noted: all ${items.length} were already in this balance`);
    await refresh();
  }
  const s = useMemo(() => accountsSummary(withRunning(state, run.moves), today, fx), [state, run, today, fx]);
  const lastRow = useMemo(() => ledger.out.reduce((m, e) => Math.max(m, e.row), 0), [ledger]);
  const lastIncomeRow = useMemo(() => ledger.in.reduce((m, e) => Math.max(m, e.row), 0), [ledger]);
  const sameDayTotal = useMemo(() => {
    let count = 0;
    for (const m of run.moves.values()) count += m.sameDay.length;
    return { count };
  }, [run]);
  const sheetByKey = useMemo(() => new Map(sheet.map((a) => [accountKey(a.name), a])), [sheet]);
  const suggestions = useMemo(() => suggestAccounts(payments, state), [payments, state]);
  const [editing, setEditing] = useState<Account | null | undefined>(undefined); // null = new account
  const original = (a: Account) => state?.accounts.find((x) => x.id === a.id) ?? a;
  const [menuFor, setMenuFor] = useState<Account | null>(null);
  const [undo, setUndo] = useState<{ name: string; prev: AccountsState } | null>(null);
  const [notSame, setNotSame] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      setNotSame(new Set(JSON.parse(localStorage.getItem("bm.notSameAccount") ?? "[]") as string[]));
    } catch {
      /* storage unavailable */
    }
  }, []);
  const lookalikes = useMemo(() => typedLookalikes(stored, sheet).filter((x) => !notSame.has(`${x.typed.id}|${accountKey(x.sheet.name)}`)), [stored, sheet, notSame]);
  /** Delete a balance you typed (the sheet is never changed); Undo restores it exactly, answers included. */
  async function deleteTyped(a: Account) {
    if (demo || a.source === "sheet") return;
    if (!canEdit) return onNeedUnlock();
    const prev = stored ?? EMPTY_ACCOUNTS;
    const r = await saveAccounts(removeTyped(prev, a.id, new Date(), sheet));
    setMenuFor(null);
    if (!r.ok) return toast(r.message ?? "Couldn't delete. Try again.", "error");
    setUndo({ name: a.name, prev });
    await refresh();
  }
  async function undoDelete() {
    if (!undo) return;
    const r = await saveAccounts(undo.prev);
    if (!r.ok) return toast(r.message ?? "Couldn't undo. Try again.", "error");
    setUndo(null);
    toast(`Restored "${undo.name}"`);
    await refresh();
  }
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), 12000);
    return () => clearTimeout(t);
  }, [undo]);
  const keepBoth = (typedId: string, sheetName: string) => {
    const next = new Set(notSame).add(`${typedId}|${accountKey(sheetName)}`);
    setNotSame(next);
    try {
      localStorage.setItem("bm.notSameAccount", JSON.stringify([...next]));
    } catch {
      /* storage unavailable */
    }
  };
  const [prefill, setPrefill] = useState<{ name: string; kind: AccountKind } | null>(null);
  const open = (a: Account | null, pre: { name: string; kind: AccountKind } | null = null) => {
    if (demo) return;
    if (!canEdit) return onNeedUnlock();
    setPrefill(pre);
    setEditing(a);
  };
  const seen = suggestions.length > 0 && (
    <Card title="Seen in your spending">
      <p className="-mt-1 mb-1 text-t12 text-muted">Accounts and cards you&apos;ve paid with. Tap one to add its balance.</p>
      <ul>
        {suggestions.map((g) => (
          <li key={g.name} className="border-t border-border first:border-t-0">
            <button type="button" onClick={() => open(null, { name: g.name, kind: g.kind })} className="flex min-h-[52px] w-full items-center justify-between gap-3 py-2 text-left">
              <span className="min-w-0">
                <span className="block truncate text-t15">{g.name}</span>
                <span className="block text-t12 text-muted">
                  {KIND_LABEL[g.kind]} · used {g.uses} time{g.uses === 1 ? "" : "s"}
                </span>
              </span>
              <span className="shrink-0 text-t13 text-accent">Add balance</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );

  if (!s.accounts.length) {
    return (
      <div className="flex flex-col gap-3" data-view="balances">
        <section className="surface rounded-[22px] p-5">
          <h2 className="text-t20 font-semibold tracking-[-0.01em]">Your balances</h2>
          <p className="mt-1 text-t14 text-muted">Add your bank accounts, cash, wallets and credit cards. Type a balance whenever you check it; uploading a bank statement fills in its closing balance for you.</p>
          <button type="button" onClick={() => open(null)} className="mt-4 h-12 w-full rounded-[12px] bg-accent text-t15 font-semibold text-canvas">
            Add an account
          </button>
        </section>
        {seen}
        {editing !== undefined && <AccountSheet stored={stored ?? EMPTY_ACCOUNTS} account={editing} prefill={prefill} sheetCopy={editing ? sheetByKey.get(accountKey(editing.name)) ?? null : null} today={today} onClose={() => setEditing(undefined)} onSaved={refresh} lastRow={lastRow} lastIncomeRow={lastIncomeRow} currentP={editing ? run.moves.get(editing.id)?.nowP : undefined} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-view="balances">
      <section className="hero-glow rounded-[24px] p-5">
        <p className="label">Money in your bank accounts</p>
        <MoneyText p={s.bankP} className={cx("money-hero mt-1 block text-t40 leading-[44px]", s.bankP < 0 && "text-bad")} />
        <p className="text-t12 text-muted">Estimated from each account&apos;s last balance and the payments recorded since. Card dues are not taken off.</p>
        <dl className="mt-3 grid grid-cols-2 gap-2 text-t13">
          {s.hasCards && (
            <div className="rounded-[12px] bg-raised p-2.5">
              <dt className="text-t12 text-muted">Card dues</dt>
              <dd>{s.duesP > 0 ? <MoneyText p={s.duesP} className="font-semibold text-bad" /> : <span className="text-muted">No dues</span>}</dd>
            </div>
          )}
          <div className="rounded-[12px] bg-raised p-2.5">
            <dt className="text-t12 text-muted">Cash in hand</dt>
            <dd>{s.hasCash ? <MoneyText p={s.cashP} className="font-semibold" /> : <span className="text-muted">Not set</span>}</dd>
          </div>
        </dl>
        {s.hasCards && (
          <p className="mt-2 text-t12 text-muted">
            Net position (bank + cash − card dues): <MoneyText p={s.netP} className={s.netP < 0 ? "text-bad" : "text-text"} />
          </p>
        )}
        {sameDayTotal.count > 0 && (
          <p className="mt-2 text-t12 text-muted">
            {sameDayTotal.count} payment{sameDayTotal.count === 1 ? "" : "s"} from the same day as a balance {sameDayTotal.count === 1 ? "is" : "are"} waiting for one tap: before or after that balance? Until then {sameDayTotal.count === 1 ? "it's" : "they're"} left out. Answer under each account below.
          </p>
        )}
        {s.staleCount > 0 && (
          <p className="mt-2 text-t12 text-flag">
            {s.staleCount} balance{s.staleCount === 1 ? " is" : "s are"} more than {STALE_DAYS} days old. Tap {s.staleCount === 1 ? "it" : "one"} to update.
          </p>
        )}
      </section>

      {s.accounts.length > 0 && (
        // Account cards (owner, 7 Dec: bank-card style, swipe across instead of reading a list). Tap → its details.
        <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none]" data-no-pull aria-label="Your accounts">
          {s.accounts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => {
                const el = document.getElementById(`acct-${a.id}`);
                el?.scrollIntoView({ behavior: "smooth", block: "center" });
                setFlash(a.id);
                setTimeout(() => setFlash((f) => (f === a.id ? null : f)), 1400);
              }}
              className={cx("relative flex aspect-[1.62] w-[76%] max-w-[300px] shrink-0 snap-start flex-col justify-between overflow-hidden rounded-[22px] p-4 text-left shadow-lg active:scale-[0.98] transition-transform", CARD_STYLE[a.kind].text)}
              style={{ background: CARD_STYLE[a.kind].bg }}
            >
              <span aria-hidden="true" className="pointer-events-none absolute -right-10 -top-12 h-40 w-40 rounded-full bg-white/10" />
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0">
                  <span className="block text-t12 opacity-75">{KIND_LABEL[a.kind]}</span>
                  <span className="font-display block truncate text-t17 font-semibold">{a.name}</span>
                </span>
                <span aria-hidden="true" className="text-t20">{a.kind === "bank" ? "🏦" : a.kind === "cash" ? "💵" : a.kind === "wallet" ? "📱" : "💳"}</span>
              </span>
              <span>
                <span className="block text-t12 opacity-75">{a.kind === "credit" ? (a.balanceP > 0 ? "Due" : a.balanceP < 0 ? "In credit" : "No dues") : "Balance"}</span>
                <AcctMoney cur={a.currency} p={Math.abs(a.balanceP)} className="money-hero block text-t28 leading-tight" />
                <span className={cx("block text-t11", a.stale ? "font-semibold" : "opacity-75")}>{a.stale ? "Old balance · tap to update" : a.future ? `as of ${shortDate(a.asOf)}` : ago(a.ageDays)}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      <Card
        title="Accounts"
        action={
          !demo ? (
            <button type="button" onClick={() => open(null)} className="min-h-[44px] px-1 text-t13 text-accent">
              + Add
            </button>
          ) : undefined
        }
      >
        {lookalikes.map(({ typed, sheet: sh }) => (
          <div key={`${typed.id}${sh.id}`} className="mb-2 rounded-[12px] border border-flag/50 bg-flag/10 p-3 text-t13">
            <p>
              Your typed <strong>{typed.name}</strong> (<MoneyText p={Math.abs(typed.balanceP)} />, {shortDate(typed.asOf)}) looks like <strong>{sh.name}</strong> from your sheet (<MoneyText p={Math.abs(sh.balanceP)} />, {shortDate(sh.asOf)}). Both are being counted, and payments from that bank can&apos;t be placed.
            </p>
            {!demo && (
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={() => void deleteTyped(typed)} className="min-h-[40px] flex-1 rounded-[10px] bg-bad px-3 text-t13 font-semibold text-canvas">
                  Delete my typed one
                </button>
                <button type="button" onClick={() => keepBoth(typed.id, sh.name)} className="min-h-[40px] flex-1 rounded-[10px] border border-border px-3 text-t13">
                  They&apos;re different
                </button>
              </div>
            )}
          </div>
        ))}
        {undo && (
          <div role="status" className="mb-2 flex items-center justify-between gap-3 rounded-[12px] bg-raised p-3 text-t13">
            <span className="min-w-0">Deleted your typed &quot;{undo.name}&quot;. Your sheet isn&apos;t changed.</span>
            <button type="button" onClick={() => void undoDelete()} className="min-h-[40px] shrink-0 px-2 font-semibold text-accent">
              Undo
            </button>
          </div>
        )}
        {!demo && s.accounts.some((a) => original(a).source !== "sheet") && <p className="mb-1 text-t12 text-muted">Tip: swipe left or press and hold an account for Edit and Delete.</p>}
        <ul>
          {s.accounts.map((a) => (
            <li key={a.id} id={`acct-${a.id}`} className={cx("border-t border-border transition-colors duration-500 first:border-t-0", flash === a.id && "rounded-[12px] bg-accent/10")}>
              <SwipeActions
                disabled={!!demo}
                label={a.name}
                typed={original(a).source !== "sheet"}
                onEdit={() => open(original(a))}
                onMenu={() => (canEdit ? setMenuFor(original(a)) : onNeedUnlock())}
                onDelete={() => void deleteTyped(original(a))}
              >
              <button type="button" onClick={() => open(original(a))} className="flex min-h-[56px] w-full items-start gap-3 bg-[var(--card)] py-2.5 text-left">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-raised text-t12 font-semibold text-muted" aria-hidden="true">
                  {a.kind === "bank" ? "₹" : a.kind === "cash" ? "💵" : a.kind === "wallet" ? "UPI" : "💳"}
                </span>
                <span className="min-w-0 flex-1">
                  {/* Name and amount share the top line; details use the full width below (owner, 3 Dec: rows were squeezed). */}
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-t15">{a.name}</span>
                    {a.kind === "credit" && a.balanceP === 0 ? (
                      <span className="shrink-0 text-t14 text-muted">No dues</span>
                    ) : a.kind === "credit" ? (
                      // Dues are shown the same way everywhere: a positive amount you owe, in red, labelled "due".
                      <span className={cx("shrink-0 text-t15", a.balanceP > 0 ? "text-bad" : "text-good")}>
                        <AcctMoney cur={a.currency} p={Math.abs(a.balanceP)} /> <span className="text-t12">{a.balanceP > 0 ? "due" : "in credit"}</span>
                      </span>
                    ) : (
                      <AcctMoney cur={a.currency} p={a.balanceP} className={cx("shrink-0 text-t15", a.balanceP < 0 && "text-bad")} />
                    )}
                  </span>
                  <span className={cx("block text-t12", a.stale ? "text-flag" : "text-muted")}>
                    {KIND_LABEL[a.kind]} · {a.future ? shortDate(a.asOf) : ago(a.ageDays)}
                    {a.source === "statement" ? " · from statement" : a.source === "sheet" ? " · from your sheet" : ""}
                  </span>
                  {(() => {
                    const m = run.moves.get(a.id);
                    if (!m) return null;
                    const card = a.kind === "credit";
                    const moved = m.outCount || m.inCount || m.billCount;
                    return (
                      <>
                        {moved > 0 && (
                          <span className="mt-0.5 block text-t12 text-muted">
                            {card ? "Dues" : "Balance"} <AcctMoney cur={a.currency} p={Math.abs(m.startP)} /> on {shortDate(a.asOf)}
                            {m.outCount > 0 && (
                              <>
                                {" "}· {card ? "+" : "−"}
                                <AcctMoney cur={a.currency} p={m.outP} /> {card ? "charged" : "paid out"} ({m.outCount})
                              </>
                            )}
                            {m.inCount > 0 && (
                              <>
                                {" "}· {card ? "−" : "+"}
                                <AcctMoney cur={a.currency} p={Math.abs(m.inP)} /> {card ? "credited" : "in"} ({m.inCount})
                              </>
                            )}
                            {m.billCount > 0 && (
                              <>
                                {" "}· −<AcctMoney cur={a.currency} p={m.billP} /> bill paid ({m.billCount})
                              </>
                            )}
                          </span>
                        )}
                        {m.sameDay.length > 0 && (
                          <span className="mt-0.5 block text-t12 text-muted">
                            {m.sameDay.length} from {shortDate(a.asOf)} not counted yet ({m.sameDayP < 0 ? "−" : "+"}
                            <AcctMoney cur={a.currency} p={Math.abs(m.sameDayP)} />
                            {card ? " to dues" : ""}): were they after this balance?
                          </span>
                        )}
                      </>
                    );
                  })()}
                </span>
              </button>
              </SwipeActions>
              {(run.moves.get(a.id)?.confirmed.length ?? 0) > 0 && (
                <ul className="mb-2 ml-12 text-t12 text-muted">
                  {run.moves.get(a.id)!.confirmed.map((d) => (
                    <li key={`c${d.stream}${d.row}`} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        You said: {d.label} ({d.deltaP < 0 ? "−" : "+"}
                        <AcctMoney cur={a.currency} p={Math.abs(d.deltaP)} />) {d.after ? "happened after" : "was already in"} this balance
                      </span>
                      {!demo && (
                        <button type="button" onClick={() => void decide(original(a), d, null)} className="min-h-[32px] shrink-0 px-1 text-accent">
                          Undo
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {(run.moves.get(a.id)?.assumed.length ?? 0) > 0 && (
                <details className="mb-2 ml-12 text-t12 text-muted">
                  <summary className="min-h-[32px] cursor-pointer">
                    {run.moves.get(a.id)!.assumed.length} from {shortDate(a.asOf)} counted as after the {a.asOfTime} balance (no time recorded) · <span className="text-accent">change</span>
                  </summary>
                  <ul className="mt-1">
                    {run.moves.get(a.id)!.assumed.map((d) => {
                      const acct = original(a);
                      const busy = deciding === orderingKey(acct, d.stream, d.row);
                      return (
                        <li key={`a${d.stream}${d.row}`} className="flex items-center justify-between gap-2 border-t border-border py-1.5 first:border-t-0">
                          <span className="min-w-0 truncate">
                            {d.label} · {rowRef(d.stream, d.row, sheetRows)} ({d.deltaP < 0 ? "−" : "+"}
                            <AcctMoney cur={a.currency} p={Math.abs(d.deltaP)} />)
                          </span>
                          {!demo && (
                            <button type="button" disabled={busy} onClick={() => void decide(acct, d, false)} className="min-h-[36px] shrink-0 rounded-[10px] border border-border px-2 text-t12 disabled:opacity-40">
                              Already included
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              )}
              {(run.moves.get(a.id)?.sameDay.length ?? 0) > 0 && (
                <details className="mb-2 ml-12 text-t12 text-muted">
                  <summary className="min-h-[32px] cursor-pointer text-accent">Answer for the {run.moves.get(a.id)!.sameDay.length} from {shortDate(a.asOf)}</summary>
                  {!demo && (
                    <span className="mt-1 flex gap-2">
                      <button type="button" disabled={deciding !== null} onClick={() => void decideAll(original(a), run.moves.get(a.id)!.sameDay, true)} className="min-h-[40px] flex-1 rounded-[10px] bg-accent text-t12 font-semibold text-canvas disabled:opacity-40">
                        All happened after
                      </button>
                      <button type="button" disabled={deciding !== null} onClick={() => void decideAll(original(a), run.moves.get(a.id)!.sameDay, false)} className="min-h-[40px] flex-1 rounded-[10px] border border-border text-t12 disabled:opacity-40">
                        All already included
                      </button>
                    </span>
                  )}
                  <p className="mt-2">Or one by one:</p>
                  <ul className="mt-1">
                    {run.moves.get(a.id)!.sameDay.map((d) => {
                      const acct = original(a);
                      const busy = deciding === orderingKey(acct, d.stream, d.row);
                      return (
                        <li key={`${d.stream}${d.row}`} className="border-t border-border py-1.5 first:border-t-0">
                          <span className="flex justify-between gap-3">
                            <span className="min-w-0 truncate">
                              {d.label} · {rowRef(d.stream, d.row, sheetRows)}
                              {d.time ? ` · ${d.time}` : " · time unknown"}
                            </span>
                            <span className="shrink-0">
                              {d.deltaP < 0 ? "−" : "+"}
                              <AcctMoney cur={a.currency} p={Math.abs(d.deltaP)} />
                            </span>
                          </span>
                          {!demo && (
                            <span className="mt-1 flex gap-2">
                              <button type="button" disabled={busy} onClick={() => void decide(acct, d, true)} className="min-h-[36px] flex-1 rounded-[10px] border border-accent/60 text-t12 text-accent disabled:opacity-40">
                                Happened after
                              </button>
                              <button type="button" disabled={busy} onClick={() => void decide(acct, d, false)} className="min-h-[36px] flex-1 rounded-[10px] border border-border text-t12 disabled:opacity-40">
                                Already included
                              </button>
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-1">The balance has no proven time, so these aren&apos;t applied. If you know, tell the app: &quot;Happened after&quot; applies it; &quot;Already included&quot; leaves the balance as it is.</p>
                </details>
              )}
            </li>
          ))}
        </ul>
        {!demo && (
          <button type="button" onClick={() => open(null)} className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-[12px] border border-dashed border-border text-t14 font-medium text-accent active:scale-[0.98]">
            <span aria-hidden="true" className="text-t18 leading-none">+</span> Add an account
          </button>
        )}
      </Card>
      {seen}
      {menuFor && (
        <BottomSheet open onClose={() => setMenuFor(null)} title={menuFor.name}>
          <div className="flex flex-col gap-2">
            <p className="text-t13 text-muted">
              <AcctMoney cur={menuFor.currency} p={Math.abs(menuFor.balanceP)} /> on {shortDate(menuFor.asOf)} · {menuFor.source === "sheet" ? "from your sheet's Balances tab" : menuFor.source === "statement" ? "from a statement" : "typed by you"}
            </p>
            <button type="button" onClick={() => { const a = menuFor; setMenuFor(null); open(a); }} className="min-h-[48px] rounded-[12px] border border-border text-t15 font-medium">
              {menuFor.source === "sheet" ? "Type my own balance" : "Edit balance"}
            </button>
            {menuFor.source !== "sheet" ? (
              <DeleteButton name={menuFor.name} onConfirm={() => void deleteTyped(menuFor)} />
            ) : (
              <p className="text-t12 text-muted">This one comes from your sheet. To remove it, delete its row in the Balances tab (Instinct can do that).</p>
            )}
          </div>
        </BottomSheet>
      )}
      {run.unplaced.length > 0 && <Unplaced items={run.unplaced} sheetRows={sheetRows} />}
      <p className="px-1 text-t12 text-muted">
        Your typed, statement and sheet balances are kept as they are; the figures above are estimates on top of them. Each starts from what you typed (or your statement or sheet said) and moves with the payments recorded since: spending comes off a bank balance and adds to card dues. Money coming in is added when the Income tab says which account it went into. Not live bank data; type the real balance whenever you check it.
      </p>
      {editing !== undefined && <AccountSheet stored={stored ?? EMPTY_ACCOUNTS} account={editing} prefill={prefill} sheetCopy={editing ? sheetByKey.get(accountKey(editing.name)) ?? null : null} today={today} onClose={() => setEditing(undefined)} onSaved={refresh} lastRow={lastRow} lastIncomeRow={lastIncomeRow} currentP={editing ? run.moves.get(editing.id)?.nowP : undefined} />}
    </div>
  );
}

/** Two-step delete so one stray tap can't remove a balance. */
function DeleteButton({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <div className="grid grid-cols-2 gap-2">
      <button type="button" onClick={() => setSure(false)} className="min-h-[48px] rounded-[12px] border border-border text-t14">
        Keep
      </button>
      <button type="button" onClick={onConfirm} className="min-h-[48px] rounded-[12px] bg-bad text-t14 font-semibold text-canvas">
        Delete
      </button>
    </div>
  ) : (
    <button type="button" onClick={() => setSure(true)} className="min-h-[48px] rounded-[12px] text-t15 text-bad">
      Delete my typed balance for {name}
    </button>
  );
}

const LONG_PRESS = 450;
/**
 * Swipe left on an account for Edit / Delete; press and hold (or right-click) for the same as a sheet. A tap still
 * opens the editor. Touch listeners only move this row; vertical scrolling is never blocked. Balances from your
 * sheet get Edit only (they're removed in the sheet itself).
 */
function SwipeActions({ disabled, label, typed, onEdit, onMenu, onDelete, children }: { disabled: boolean; label: string; typed: boolean; onEdit: () => void; onMenu: () => void; onDelete: () => void; children: ReactNode }) {
  const W = typed ? 160 : 80;
  const [x, setXState] = useState(0);
  const xRef = useRef(0); // the live position (touch events can outrun re-renders)
  const setX = (v: number) => {
    xRef.current = v;
    setXState(v);
  };
  const [shown, setShown] = useState(false);
  const t = useRef<{ x: number; y: number; base: number; axis: "x" | "y" | null; timer: ReturnType<typeof setTimeout> | null; long: boolean } | null>(null);
  const end = () => {
    const s = t.current;
    if (s?.timer) clearTimeout(s.timer);
    if (s?.axis === "x") {
      const open = xRef.current < -W / 2;
      setShown(open);
      setX(open ? -W : 0);
    }
  };
  if (disabled) return <>{children}</>;
  return (
    <div className="relative overflow-hidden">
      <div className="absolute inset-y-0 right-0 flex" style={{ width: W }} aria-hidden={!shown}>
        <button type="button" tabIndex={shown ? 0 : -1} onClick={() => { setShown(false); setX(0); onEdit(); }} className="flex-1 bg-raised text-t13 font-medium">
          Edit
        </button>
        {typed && (
          <button type="button" tabIndex={shown ? 0 : -1} onClick={() => { setShown(false); setX(0); onMenu(); }} className="flex-1 bg-bad text-t13 font-semibold text-canvas">
            Delete
          </button>
        )}
      </div>
      <div
        style={{ transform: `translateX(${x}px)`, transition: t.current?.axis === "x" ? "none" : "transform 200ms ease" }}
        onTouchStart={(e) => {
          const p = e.touches[0]!;
          const s = { x: p.clientX, y: p.clientY, base: shown ? -W : 0, axis: null as "x" | "y" | null, timer: null as ReturnType<typeof setTimeout> | null, long: false };
          s.timer = setTimeout(() => {
            s.long = true;
            navigator.vibrate?.(10);
            onMenu();
          }, LONG_PRESS);
          t.current = s;
        }}
        onTouchMove={(e) => {
          const s = t.current;
          if (!s) return;
          const p = e.touches[0]!;
          const dx = p.clientX - s.x, dy = p.clientY - s.y;
          if (!s.axis && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
            s.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
            if (s.timer) clearTimeout(s.timer);
          }
          if (s.axis === "x") setX(Math.max(-W, Math.min(0, s.base + dx)));
        }}
        onTouchEnd={end}
        onTouchCancel={end}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu();
        }}
        onClickCapture={(e) => {
          // After a long press or a swipe, the finger lifting isn't a tap.
          if (t.current?.long || t.current?.axis === "x" || shown) {
            e.stopPropagation();
            e.preventDefault();
            if (shown && t.current?.axis !== "x") {
              setShown(false);
              setX(0);
            }
          }
          t.current = null;
        }}
        aria-label={`${label}: tap to edit; press and hold for more`}
      >
        {children}
      </div>
    </div>
  );
}

const WHY: Record<UnplacedWhy, string> = {
  no_account: "doesn't say which account paid",
  ambiguous: "matches more than one of your accounts",
  no_cash_baseline: "paid in cash, but no cash-in-hand balance is set",
  card_unknown: "card bill payment: which card was paid isn't named",
  source_unknown: "card settlement seen on the card side only: the paying bank isn't known",
  pair_candidate: "possible pair with another settlement",
  refund_unlinked: "refund applied to the card; original purchase not linked",
  foreign: "foreign currency, no rupee amount yet",
  receiving_unknown: "money in: receiving account not known",
  receiving_missing: "moved between your own accounts, but the receiving side has no money-in row",
  no_date: "no date",
  duplicate_ref: "same reference as another entry: counted once",
  possible_duplicate: "card credit close to a bill payment with no shared reference: applied, please confirm",
};

/** What couldn't be applied to any balance, and why (so the sheet can be fixed). */
function Unplaced({ items, sheetRows }: { items: UnplacedItem[]; sheetRows: boolean }) {
  const [open, setOpen] = useState(false);
  const total = items.reduce((s, u) => s + u.amountP, 0);
  return (
    <section className="rounded-[22px] border border-flag/40 px-4">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-[48px] w-full items-center justify-between gap-3 text-left text-t13">
        <span>
          <span className="block text-text">
            {items.length} {items.length === 1 ? "entry needs" : "entries need"} an account or a check{total ? <> (<MoneyText p={total} />)</> : null}
          </span>
          <span className="block text-t12 text-muted">Not applied to any balance (or flagged). Tap to see why.</span>
        </span>
        <span aria-hidden="true" className="text-muted">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <ul className="pb-2">
          {items.map((u) => (
            <li key={`${u.row}${u.why}`} className="flex items-start justify-between gap-3 border-t border-border py-2 text-t13">
              <span className="min-w-0">
                <span className="block truncate">{u.label}</span>
                <span className="block text-t12 text-muted">
                  {u.date ? shortDate(u.date) : "No date"} · {rowRef(u.stream, u.row, sheetRows)} · {WHY[u.why]}
                  {u.note ? `: ${u.note}` : ""}
                </span>
              </span>
              {u.amountP ? <MoneyText p={u.amountP} className="shrink-0" /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Edit one account. `account` is the row tapped (yours or the sheet's); saving always writes your own balance:
 * it updates your saved entry for that account, or adds one that overrides the sheet's older figure.
 */
function AccountSheet({ stored, account, prefill, sheetCopy, today, onClose, onSaved, lastRow = 0, lastIncomeRow = 0, currentP }: { stored: AccountsState; account: Account | null; prefill?: { name: string; kind: AccountKind } | null; sheetCopy: Account | null; today: ISODate; onClose: () => void; onSaved: () => Promise<unknown>; lastRow?: number; lastIncomeRow?: number; currentP?: number }) {
  const state = stored;
  const mineFor = (n: string) => stored.accounts.find((a) => accountKey(a.name) === accountKey(n));
  const toast = useToast();
  const [name, setName] = useState(account?.name ?? prefill?.name ?? "");
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? prefill?.kind ?? "bank");
  const [cur, setCur] = useState<Cur>(account?.currency ?? "INR");
  const sym = curInfo(cur).symbol.trim();
  const startP = currentP ?? account?.balanceP ?? 0;
  const [amount, setAmount] = useState(account ? String(Math.abs(startP) / 100) : "");
  const [negative, setNegative] = useState(!!account && account.kind !== "credit" && startP < 0);
  const [asOf, setAsOf] = useState(today);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(next: AccountsState, done: string) {
    setBusy(true);
    setErr(null);
    const r = await saveAccounts(next);
    setBusy(false);
    if (!r.ok) return setErr(r.message ?? "Couldn't save. Try again.");
    toast(done);
    await onSaved();
    onClose();
  }

  return (
    <BottomSheet open onClose={onClose} title={account ? `Update ${account.name}` : "Add an account"}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const p = toPaise(amount);
          if (!name.trim()) return setErr("Name the account.");
          if (Number.isNaN(p) || p < 0 || p > 1e12) return setErr(`Enter the balance in ${cur === "INR" ? "rupees" : cur}, like 25,000.`);
          // Your own entry for this account (by id, or by name when you tapped the sheet's row); else a new one.
          const mine = (account && account.source !== "sheet" ? account : null) ?? mineFor(account?.name ?? name);
          if (!account && mine) return setErr(`You already have "${mine.name}". Tap it in the list to update it.`);
          void save(setBalance(state, { id: mine?.id, name, kind, currency: cur, balanceP: kind !== "credit" && negative ? -p : p, asOf, source: "manual", ...(asOf === today && lastRow ? { throughRow: lastRow } : {}), ...(asOf === today && lastIncomeRow ? { throughIncomeRow: lastIncomeRow } : {}) }), account ? "Balance updated" : "Account added");
        }}
      >
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Name
          <input value={name} maxLength={40} autoFocus={!account && !prefill} placeholder="e.g. HDFC Savings" onChange={(e) => setName(e.target.value)} className={field} />
        </label>
        <fieldset className="flex flex-col gap-1 text-t12 text-muted">
          <legend className="mb-1">Type</legend>
          <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
            {ACCOUNT_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="radio"
                aria-checked={kind === k.id}
                onClick={() => setKind(k.id)}
                className={cx("flex min-h-[56px] flex-col justify-end rounded-[14px] p-2.5 text-left text-t13 font-semibold ring-offset-2 ring-offset-[var(--card)] transition-shadow", CARD_STYLE[k.id].text, kind === k.id ? "ring-2 ring-[var(--text)]" : "opacity-70")}
                style={{ background: CARD_STYLE[k.id].bg }}
              >
                {k.label}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Currency
          <select value={cur} onChange={(e) => setCur(e.target.value as Cur)} className={field}>
            {CURRENCIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-t12 text-muted">
            {kind === "credit" ? `Amount you owe (${sym})` : `Balance (${sym})`}
            <input inputMode="decimal" autoFocus={!!account || !!prefill} value={amount} placeholder="25000" onChange={(e) => setAmount(e.target.value)} className={`${field} money`} />
          </label>
          <label className="flex flex-col gap-1 text-t12 text-muted">
            As of
            <input type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} className={field} />
          </label>
        </div>
        {kind !== "credit" && kind !== "cash" && (
          <label className="flex min-h-[44px] items-center justify-between gap-3 text-t13">
            Overdrawn (balance below zero)
            <input type="checkbox" checked={negative} onChange={(e) => setNegative(e.target.checked)} className="h-5 w-5 accent-[var(--accent)]" />
          </label>
        )}
        {account && (
          <p className="text-t12 text-muted">
            {fmtAcct(Math.abs(account.balanceP), account.currency)} on {shortDate(account.asOf)}
            {currentP !== undefined && currentP !== account.balanceP ? `, about ${fmtAcct(Math.abs(currentP), account.currency)} now with the payments recorded since (filled in above; type the real figure if you know it)` : ""}
            {account.source === "sheet" ? ". From your sheet: saving a newer balance here replaces it in the app; your sheet isn't changed." : "."}
          </p>
        )}
        {err && (
          <p role="alert" className="text-t13 text-bad">
            {err}
          </p>
        )}
        <button type="submit" disabled={busy || !amount.trim()} className="h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas disabled:opacity-50">
          {busy ? "Saving…" : account ? "Save balance" : "Add account"}
        </button>
        {account && account.source !== "sheet" && (
          <button type="button" disabled={busy} onClick={() => void save(removeAccount(state, account.id), sheetCopy ? "Back to your sheet's balance" : "Account removed")} className="min-h-[44px] text-t13 text-bad">
            {sheetCopy ? `Undo my balance: use the sheet's ${fmtAcct(Math.abs(sheetCopy.balanceP), sheetCopy.currency)} (${shortDate(sheetCopy.asOf)}) again` : "Delete this typed balance"}
          </button>
        )}
        {account?.source === "sheet" && <p className="text-t12 text-muted">This account comes from your sheet&apos;s Balances tab. To remove it, delete its row there.</p>}
      </form>
    </BottomSheet>
  );
}
