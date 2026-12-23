"use client";
import { autoCategory } from "@/lib/importParse";
import { CURRENCIES, parseForeign, type Cur } from "@/lib/currency";
/** Add or edit an expense (accounts whose data lives in the app). Saves via /api/expenses; RLS keeps it to this account. */
import { useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useToast } from "@/components/ui/Toast";
import { CATEGORIES, BROTHERS, TRANSFERS, categoryLabel } from "@/lib/categories";
import type { Txn } from "@/lib/model";
import { parseTimeTag } from "@/lib/timeAnalysis";
import { paymentType } from "@/lib/payments";

const PAY_OPTIONS = [
  { value: "UPI", id: "upi" },
  { value: "Credit card", id: "credit" },
  { value: "Debit card", id: "debit" },
  { value: "Cash", id: "cash" },
  { value: "Net banking", id: "bank" },
] as const;

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const field = "h-11 w-full rounded-[12px] border border-border bg-raised px-3 text-t16 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent";
const SPEND_CATEGORIES = CATEGORIES.filter((c) => c !== TRANSFERS && c !== BROTHERS);

type Kind = "mine" | "transfer" | "not_mine";

/** Values filled in from a voice/typed command; the form still has to be saved by hand. */
export type ExpensePrefill = { amount?: string; merchant?: string; category?: string; payType?: string };

export function ExpenseSheet({ today, txn, onClose, onSaved, prefill }: { today: string; txn?: Txn | null; onClose: () => void; onSaved: () => Promise<unknown>; prefill?: ExpensePrefill }) {
  const toast = useToast();
  const tag = txn ? parseTimeTag(txn.notes) : null;
  const [date, setDate] = useState(txn?.date ?? today);
  // Currency (owner, 25 Nov): INR by default; another currency is saved as "USD 23.60" and converted at that
  // day's ECB rate when shown.
  const foreignStart = txn?.fx ?? (txn?.amountRaw ? parseForeign(txn.amountRaw) : null);
  const [cur, setCur] = useState<Cur>(foreignStart?.cur ?? "INR");
  const [amount, setAmount] = useState(prefill?.amount ?? (txn ? (foreignStart ? String(foreignStart.minor / 100) : txn.amountRaw || String(txn.amountP / 100)) : ""));
  const [merchant, setMerchant] = useState(prefill?.merchant ?? txn?.merchant ?? "");
  const [category, setCategory] = useState(prefill?.category && SPEND_CATEGORIES.includes(prefill.category as never) ? prefill.category : txn && SPEND_CATEGORIES.includes(txn.category as never) ? txn.category : autoCategory(prefill?.merchant ?? ""));
  const [categoryTouched, setCategoryTouched] = useState(!!txn || !!prefill?.category);
  const initialType = prefill?.payType ?? (txn ? PAY_OPTIONS.find((o) => o.id === paymentType(txn.payment))?.value ?? "" : "UPI");
  const [payType, setPayType] = useState(initialType);
  const [payWho, setPayWho] = useState(() => (txn ? txn.payment.replace(/\b(upi|credit card|debit card|cash|net banking)\b/gi, "").replace(/\s+/g, " ").trim() : ""));
  const payment = [payWho.trim(), payType].filter(Boolean).join(" ");
  const [time, setTime] = useState(tag?.status === "verified" ? tag.tag.hhmm : "");
  const [notes, setNotes] = useState(txn ? txn.notes.replace(/\[\s*time\b[^\]]*\]/gi, "").trim() : "");
  const [kind, setKind] = useState<Kind>(txn?.excluded === "transfer" ? "transfer" : txn?.attribution.includes("not mine") ? "not_mine" : "mine");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function send(method: "POST" | "PATCH" | "DELETE", body: unknown, done: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/expenses", { method, headers: H, body: JSON.stringify(body) });
      const b = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!r.ok || !b.ok) return setError(b.message ?? "Couldn't save. Try again.");
      toast(done);
      await onSaved();
      onClose();
    } catch {
      setError("You seem to be offline. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const expense = { date, amount: cur === "INR" ? amount : `${cur} ${amount.replace(/[^\d.,]/g, "")}`, merchant, category, payment, notes, time, excluded: kind === "mine" ? null : kind };

  return (
    <BottomSheet open onClose={onClose} title={txn ? "Edit expense" : "Add expense"}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void (txn ? send("PATCH", { row: txn.row, expense }, "Saved") : send("POST", { expense }, "Expense added"));
        }}
        className="flex flex-col gap-3"
      >
        {/*
          Amount first, full width and big (pilot feedback, 23 Dec: on Android the currency picker took the whole
          half-width cell and the amount box shrank to nothing, so there was nowhere to type the amount).
        */}
        <label className="flex flex-col gap-1 text-t12 text-muted">
          How much?
          <span className="flex items-center gap-2 rounded-[16px] border border-border bg-raised p-1.5 focus-within:ring-2 focus-within:ring-accent">
            <select aria-label="Currency" value={cur} onChange={(e) => setCur(e.target.value as Cur)} className="h-11 w-[84px] shrink-0 rounded-[12px] bg-card px-2 text-t15 font-semibold text-text outline-none">
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code}
                </option>
              ))}
            </select>
            <input
              aria-label="Amount"
              inputMode="decimal"
              enterKeyHint="next"
              autoFocus={!txn}
              placeholder="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="money-hero h-12 min-w-[6ch] flex-1 bg-transparent px-1 text-t28 text-text outline-none placeholder:text-muted/50"
            />
          </span>
          {cur !== "INR" && <span className="text-t12">Converted to rupees at that day&apos;s rate.</span>}
        </label>
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Where
          <input
            placeholder="e.g. Swiggy, Uber, Zepto"
            maxLength={120}
            value={merchant}
            onChange={(e) => {
              setMerchant(e.target.value);
              // Less typing: the category follows the shop name until you pick one yourself.
              if (!categoryTouched) {
                const c = autoCategory(e.target.value);
                if (c !== "other" && SPEND_CATEGORIES.includes(c as never)) setCategory(c);
              }
            }}
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Category
          <select
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setCategoryTouched(true);
            }}
            className={field}
          >
            {SPEND_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Date
            <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Time (optional)
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={field} />
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3">
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Paid with
            <select value={payType} onChange={(e) => setPayType(e.target.value)} className={field}>
              {PAY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.value}
                </option>
              ))}
              <option value="">Not sure</option>
            </select>
          </label>
        </div>
        {payType && payType !== "Cash" && (
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Which bank or card (optional)
            <input placeholder={payType === "UPI" ? "e.g. HDFC" : "e.g. HDFC xx1234"} maxLength={60} value={payWho} onChange={(e) => setPayWho(e.target.value)} className={field} />
          </label>
        )}
        <label className="flex flex-col gap-1 text-t12 text-muted">
          Notes (optional)
          <input maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} className={field} />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-t12 text-muted">Counts as</legend>
          <div className="grid grid-cols-3 gap-1 rounded-[12px] border border-border bg-card p-1">
            {(
              [
                ["mine", "My spending"],
                ["transfer", "Transfer"],
                ["not_mine", "Not mine"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`min-h-[40px] rounded-[9px] text-t13 font-medium ${kind === k ? "bg-raised text-text" : "text-muted"}`}>
                {label}
              </button>
            ))}
          </div>
          <p className="text-t12 text-muted">
            {kind === "not_mine"
              ? "Someone else's purchase: it's hidden from the app and never counted."
              : "Transfers (like a credit-card bill) aren't counted as your spending."}
          </p>
        </fieldset>
        {error && <p role="alert" className="text-t13 text-bad">{error}</p>}
        {!txn && (!amount.trim() || !merchant.trim()) && <p className="text-center text-t12 text-muted">{!amount.trim() ? "Enter the amount at the top to add it" : "Add where you paid"}</p>}
        <button type="submit" disabled={busy || !amount.trim() || !merchant.trim()} className="h-12 rounded-[12px] bg-accent text-t15 font-semibold text-canvas active:scale-[0.98] disabled:opacity-50">
          {busy ? "Saving…" : txn ? "Save" : "Add expense"}
        </button>
        {txn &&
          (confirmDelete ? (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-[44px] rounded-[12px] border border-border text-t14">
                Keep
              </button>
              <button type="button" disabled={busy} onClick={() => void send("DELETE", { row: txn.row }, "Deleted")} className="min-h-[44px] rounded-[12px] bg-bad text-t14 font-semibold text-canvas">
                Delete
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="min-h-[44px] text-t13 text-bad">
              Delete this expense
            </button>
          ))}
      </form>
    </BottomSheet>
  );
}
