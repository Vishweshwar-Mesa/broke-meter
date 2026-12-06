/**
 * Splitwise's five ways to split a bill, in integer paise. Every method returns one amount per participant
 * that adds up EXACTLY to the total (leftover paise from rounding go to the largest fractional remainders,
 * ties to the earlier participant) — or an error saying what to fix.
 *  - equal:   total ÷ n
 *  - exact:   each amount as entered; must add up to the total
 *  - percent: each % of the total; must add up to 100
 *  - shares:  weights (e.g. 2 strips vs 1); total × weight ÷ Σweights
 *  - adjust:  equal split of (total − Σadjustments), then each person's adjustment added (can be negative)
 */
import { toPaise } from "./money";

export type SplitMethod = "equal" | "exact" | "percent" | "shares" | "adjust";
export const SPLIT_METHODS: Array<{ id: SplitMethod; label: string; hint: string }> = [
  { id: "equal", label: "Equally", hint: "Everyone pays the same" },
  { id: "exact", label: "Exact ₹", hint: "Type each person's amount" },
  { id: "percent", label: "%", hint: "Percent of the bill each" },
  { id: "shares", label: "Shares", hint: "e.g. 2 photo strips vs 1" },
  { id: "adjust", label: "Adjust", hint: "Equal split, plus or minus ₹ for some people" },
];

export type SplitResult = { ok: true; amountsP: number[] } | { ok: false; error: string };

/** Split `totalP` by weights so the parts add up exactly (largest-remainder rounding). */
export function apportion(totalP: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (totalP * w) / sum);
  const out = raw.map((x) => Math.floor(x));
  let left = totalP - out.reduce((a, x) => a + x, 0);
  const order = raw.map((x, i) => ({ i, r: x - Math.floor(x) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k].i] += 1;
  return out;
}

const num = (v: string | number | undefined): number => (v === undefined || v === "" ? 0 : typeof v === "number" ? v : Number(String(v).replace(/[,%\s₹]/g, "")));

export function splitBill(totalP: number, method: SplitMethod, values: Array<string | number | undefined>): SplitResult {
  const n = values.length;
  if (n === 0) return { ok: false, error: "Add at least one person." };
  if (!(totalP > 0)) return { ok: false, error: "The bill amount must be more than ₹0." };
  switch (method) {
    case "equal":
      return { ok: true, amountsP: apportion(totalP, values.map(() => 1)) };
    case "exact": {
      const a = values.map((v) => toPaise(v === undefined ? "" : String(v)));
      if (a.some((x) => Number.isNaN(x) || x < 0)) return { ok: false, error: "Amounts must be numbers of ₹0 or more." };
      const sum = a.reduce((s, x) => s + x, 0);
      if (sum !== totalP) return { ok: false, error: `Amounts add up to ₹${(sum / 100).toFixed(2)}, not ₹${(totalP / 100).toFixed(2)}.` };
      return { ok: true, amountsP: a };
    }
    case "percent": {
      const p = values.map(num);
      if (p.some((x) => !Number.isFinite(x) || x < 0)) return { ok: false, error: "Percentages must be 0 or more." };
      const sum = p.reduce((s, x) => s + x, 0);
      if (Math.abs(sum - 100) > 0.001) return { ok: false, error: `Percentages add up to ${+sum.toFixed(3)}%, not 100%.` };
      return { ok: true, amountsP: apportion(totalP, p) };
    }
    case "shares": {
      const w = values.map(num);
      if (w.some((x) => !Number.isFinite(x) || x < 0)) return { ok: false, error: "Shares must be 0 or more." };
      if (w.reduce((s, x) => s + x, 0) <= 0) return { ok: false, error: "Give at least one person a share." };
      return { ok: true, amountsP: apportion(totalP, w) };
    }
    case "adjust": {
      const adj = values.map((v) => {
        const s = v === undefined ? "" : String(v).trim();
        const neg = s.startsWith("-") || s.startsWith("−");
        const p = toPaise(s.replace(/^[-−+]/, ""));
        return Number.isNaN(p) ? NaN : neg ? -p : p;
      });
      if (adj.some((x) => Number.isNaN(x))) return { ok: false, error: "Adjustments must be amounts like 50 or -20." };
      const rest = totalP - adj.reduce((s, x) => s + x, 0);
      if (rest < 0) return { ok: false, error: "Adjustments add up to more than the bill." };
      const base = apportion(rest, values.map(() => 1));
      const out = base.map((b, i) => b + adj[i]);
      if (out.some((x) => x < 0)) return { ok: false, error: "An adjustment makes someone's share negative." };
      return { ok: true, amountsP: out };
    }
  }
}
