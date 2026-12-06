"use client";
/**
 * Record payment for several shares at once (a whole bill, one person in a bill, or one person across
 * all their bills): Pending · Part payment (amount received now, applied to the oldest shares first) ·
 * Paid. The preview is built locally with the TS planner mirror; Confirm sends one normal set_paid per
 * changed row (own idempotency key) and the Apps Script re-validates each.
 */
import { useMemo, useRef, useState } from "react";
import { newIdempotencyKey, postAction } from "@/components/data/useDashboard";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { MoneyText, PrimaryButton, SegmentedControl, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { UnlockPrompt } from "@/components/ui/Unlock";
import { planPayment, type PaymentMode } from "@/lib/distribute";
import type { SplitRow } from "@/lib/model";
import { formatINR, toPaise } from "@/lib/money";
import { convert, curInfo, formatCur, rateLabel, type Cur, type FxTable } from "@/lib/currency";
import { ctxFromSplits, directionLine, expectedFor, planAction, publicPlan } from "@/lib/planner";
import { DiffPreview } from "./DiffPreview";

type Mode = "pending" | "part" | "paid";

export function SettleSheet({
  title,
  rows,
  allRows,
  onClose,
  refresh,
  initialMode = "part",
  initialAmountP,
  cur = "INR",
  fx = null,
}: {
  title: string;
  rows: SplitRow[];
  allRows: SplitRow[];
  onClose: () => void;
  refresh: () => Promise<unknown>;
  initialMode?: Mode;
  /** Pre-filled part payment (e.g. from "simplest way to settle"). */
  initialAmountP?: number;
  /** The person's currency (owner, 25 Nov): the amount is typed in it and recorded in rupees at today's rate. */
  cur?: Cur;
  fx?: FxTable | null;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(initialMode);
  const rateDay = fx?.latest ?? null;
  const toCur = (p: number) => (cur === "INR" ? p : convert(p, "INR", cur, fx, rateDay));
  const foreign = cur !== "INR" && toCur(100_00) !== null;
  const [amount, setAmount] = useState(initialAmountP ? String((foreign ? toCur(initialAmountP)! : initialAmountP) / 100) : "");
  const [step, setStep] = useState<"edit" | "preview">("edit");
  const keys = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [needUnlock, setNeedUnlock] = useState(false);
  const [done, setDone] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const direction = rows[0]?.direction ?? "owed_to_me";
  const owed = direction === "owed_to_me";
  // Typed in the person's currency → rupees at the latest ECB rate (the sheet stays in rupees).
  const typedP = toPaise(amount);
  const amountP = foreign && !Number.isNaN(typedP) ? (convert(typedP, cur, "INR", fx, rateDay) ?? NaN) : typedP;
  const pm: PaymentMode = mode === "pending" ? { kind: "pending" } : mode === "paid" ? { kind: "paid" } : { kind: "add", amountP: Number.isNaN(amountP) ? 0 : amountP };
  const plan = useMemo(() => planPayment(rows, pm), [rows, mode, amountP]); // eslint-disable-line react-hooks/exhaustive-deps
  const settledP = rows.reduce((a, r) => a + (r.writtenOff ? 0 : r.settledP), 0);

  const preview = useMemo(() => {
    const ctx = ctxFromSplits(allRows);
    const byRow = new Map(allRows.map((r) => [r.row, r]));
    const ok = plan.changes.flatMap((c) => {
      const p = planAction({ action: "set_paid", payload: { paid: c.toP / 100 }, expected: [expectedFor(byRow.get(c.row)!)] }, ctx);
      return p.ok ? [publicPlan(p.plan)] : [];
    });
    return {
      action: "set_paid",
      cells: ok.flatMap((p) => p.cells),
      verify: ok.flatMap((p) => p.verify),
      warnings: [...new Map(ok.flatMap((p) => p.warnings).map((w) => [w.code, w])).values()],
      rows: ok.flatMap((p) => p.rows),
    };
  }, [plan, allRows]);

  async function confirm() {
    setBusy(true);
    setError(null);
    const finished = [...done];
    try {
      for (const c of plan.changes) {
        if (finished.includes(c.row)) continue;
        const k = `${c.row}:${c.toP}`;
        if (!keys.current.has(k)) keys.current.set(k, newIdempotencyKey());
        const { status, body } = await postAction({ action: "set_paid", rows: [c.row], payload: { paid: c.toP / 100 }, dryRun: false, idempotencyKey: keys.current.get(k) });
        if (status === 401) {
          setNeedUnlock(true);
          setDone(finished);
          return;
        }
        if (!body.ok) {
          setDone(finished);
          setError(`Stopped at row ${c.row}: ${body.message ?? body.error ?? "couldn't save"}. ${finished.length} of ${plan.changes.length} saved.`);
          void refresh();
          return;
        }
        finished.push(c.row);
        setDone([...finished]);
      }
      const word = mode === "pending" ? "Reset to pending" : mode === "paid" ? "Marked paid" : `Recorded ${formatINR(plan.receivedP)}`;
      toast(`${word}. Instinct will pick this up within about 30 minutes.`);
      void refresh();
      onClose();
    } catch {
      setDone(finished);
      setError("Connection lost. Tap Confirm again; shares already saved won't be saved twice.");
    } finally {
      setBusy(false);
    }
  }

  const nothing = plan.changes.length === 0;
  return (
    <BottomSheet open onClose={onClose} title={`Record payment · ${title}`}>
      <div className="rounded-[12px] border border-border bg-card p-3 text-t14">
        <p>
          {owed ? "Still owed to you " : "You still owe "}
          <MoneyText p={plan.owedP} className={cx("font-semibold", owed ? "text-accent" : "text-bad")} />
        </p>
        <p className="mt-0.5 text-t12 text-muted">
          {rows.length} {rows.length === 1 ? "share" : "shares"} · {owed ? "received" : "paid"} so far <MoneyText p={settledP} />
        </p>
      </div>

      {step === "edit" ? (
        <div className="mt-3 flex flex-col gap-3">
          <SegmentedControl
            label="Payment"
            value={mode}
            onChange={(v) => setMode(v)}
            options={[
              { value: "pending", label: "Pending" },
              { value: "part", label: "Part payment" },
              { value: "paid", label: "Paid" },
            ]}
          />
          {mode === "part" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="received-now" className="text-t13 text-muted">
                {owed ? "Amount received now" : "Amount you paid now"}
              </label>
              <div className="flex h-12 items-center rounded-[12px] border border-border bg-card px-4 focus-within:ring-2 focus-within:ring-accent">
                <span className="mr-1 text-muted">{foreign ? curInfo(cur).symbol.trim() : "₹"}</span>
                <input id="received-now" inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} className="money h-full flex-1 bg-transparent text-t17 outline-none focus-visible:outline-none" />
              </div>
              <div className="flex gap-2">
                {[0.5, 1].map((f) => (
                  <button key={f} type="button" onClick={() => setAmount(String((foreign ? toCur(Math.round(plan.owedP * f))! : Math.round(plan.owedP * f)) / 100))} className="min-h-[36px] rounded-[10px] border border-border px-3 text-t13 text-muted">
                    {f === 1 ? "All" : "Half"} ({foreign ? formatCur(toCur(Math.round(plan.owedP * f))! / 100, cur) : formatINR(Math.round(plan.owedP * f))})
                  </button>
                ))}
              </div>
              {foreign && !Number.isNaN(amountP) && amountP > 0 && <p className="text-t12 text-muted">= {formatINR(amountP)} recorded in your sheet ({rateLabel(cur, "INR", fx, rateDay)}, ECB {rateDay}).</p>}
              <p className="text-t12 text-muted">Applied to the oldest shares first. {plan.receivedP > 0 && `Still owed after this: ${formatINR(plan.remainingP)}.`}</p>
              {plan.overflowP > 0 && <p className="text-t12 text-flag">That&apos;s {formatINR(plan.overflowP)} more than is owed; only {formatINR(plan.receivedP)} will be recorded.</p>}
            </div>
          )}
          {mode === "paid" && <p className="text-t13 text-muted">Every share here is marked fully {owed ? "received" : "paid"}.</p>}
          {mode === "pending" && <p className="text-t13 text-muted">Sets every share here back to nothing {owed ? "received" : "paid"}.</p>}
          <PrimaryButton onClick={() => setStep("preview")} disabled={nothing}>
            {nothing ? "Nothing to change" : `Preview ${plan.changes.length} ${plan.changes.length === 1 ? "change" : "changes"}`}
          </PrimaryButton>
        </div>
      ) : (
        <div className="mt-3">
          <DiffPreview plan={preview} rows={allRows} footer={directionLine(direction)} />
          {error && (
            <p role="alert" className="mt-3 rounded-[12px] border border-bad/50 bg-bad/10 p-3 text-t13">
              {error}
            </p>
          )}
          {needUnlock ? (
            <div className="mt-3">
              <UnlockPrompt
                reason="Enter the passcode to save payments."
                onUnlocked={() => {
                  setNeedUnlock(false);
                  void confirm();
                }}
              />
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
              <PrimaryButton tone="neutral" onClick={() => setStep("edit")} disabled={busy}>
                Back
              </PrimaryButton>
              <PrimaryButton onClick={confirm} disabled={busy}>
                {busy ? `Saving ${done.length + 1} of ${plan.changes.length}…` : "Confirm"}
              </PrimaryButton>
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
