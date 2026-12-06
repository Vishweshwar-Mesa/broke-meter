"use client";
/** Settings → Currency: which currency amounts are shown in (data stays in INR; converted at the latest ECB rate). */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/primitives";
import { CURRENCIES, isCur, rateLabel, type Cur, type FxTable } from "@/lib/currency";

export const CURRENCY_KEY = "bm.currency";
export function readDisplayCurrency(): Cur {
  try {
    const v = localStorage.getItem(CURRENCY_KEY);
    return isCur(v) ? v : "INR";
  } catch {
    return "INR";
  }
}

export function CurrencyCard({ fx }: { fx: FxTable | null }) {
  const [cur, setCur] = useState<Cur>("INR");
  useEffect(() => setCur(readDisplayCurrency()), []);
  const pick = (c: Cur) => {
    setCur(c);
    try {
      if (c === "INR") localStorage.removeItem(CURRENCY_KEY);
      else localStorage.setItem(CURRENCY_KEY, c);
    } catch {
      /* storage unavailable: applies until the app is closed */
    }
    window.dispatchEvent(new CustomEvent("bm-currency", { detail: c }));
  };
  const rate = cur !== "INR" ? rateLabel(cur, "INR", fx, fx?.latest ?? null) : null;
  return (
    <Card title="Currency">
      <label htmlFor="display-cur" className="text-t12 text-muted">
        Show amounts in
      </label>
      <select id="display-cur" value={cur} onChange={(e) => pick(e.target.value as Cur)} className="mt-1 h-11 w-full rounded-[12px] border border-border bg-raised px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {CURRENCIES.map((c) => (
          <option key={c.code} value={c.code}>
            {c.code} · {c.name}
          </option>
        ))}
      </select>
      <p className="mt-2 text-t12 text-muted">
        {cur === "INR"
          ? "Your data is kept in rupees. Foreign payments are converted at that day's official ECB rate."
          : rate
            ? `Converted from rupees at the latest ECB rate (${rate}, ${fx?.latest}). Amounts you type, UPI links and your sheet stay in rupees.`
            : "Exchange rates aren't available right now, so amounts are shown in rupees."}
      </p>
      <p className="mt-1 text-t12 text-muted">Each bank account, card and person in Splits can also have its own currency.</p>
    </Card>
  );
}
