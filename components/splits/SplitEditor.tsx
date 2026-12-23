"use client";
/**
 * Create or edit a split, Splitwise-style: who paid, who's in it, and how to split (equally, exact ₹, %, shares,
 * adjustment). Your own part is never written (it isn't a Splits row). Saving turns the difference into the
 * normal write actions — add_split (new people), edit_split (changed amounts), remove_from_split (people taken
 * off, only if they haven't paid) — previewed first, then applied one by one with their own idempotency keys.
 */
import { useMemo, useRef, useState } from "react";
import { newIdempotencyKey, postAction } from "@/components/data/useDashboard";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Chip, MoneyText, PrimaryButton, SegmentedControl, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { UnlockPrompt } from "@/components/ui/Unlock";
import type { ISODate } from "@/lib/dates";
import type { SplitRow, Txn } from "@/lib/model";
import { formatINR, toPaise } from "@/lib/money";
import { suggestName, type Person } from "@/lib/people";
import { SPLIT_METHODS, splitBill, type SplitMethod } from "@/lib/splitMethods";
import { nameKey } from "@/lib/text";
import { addMonths, monthKey, monthStart } from "@/lib/dates";
import type { SplitTemplate } from "@/lib/splitwise";

type Participant = { key: string; name: string; isMe: boolean; row?: SplitRow; value: string };
type Step = { action: "add_split" | "edit_split" | "remove_from_split"; rows: number[]; payload: Record<string, unknown>; label: string };

export type SplitEditorProps = {
  /** The transaction being split (I paid), if any. */
  txn?: Txn | null;
  /** Existing live rows of this bill (edit mode). */
  existing?: SplitRow[];
  people: Person[];
  userName: string;
  today: ISODate;
  onClose: () => void;
  refresh: () => Promise<unknown>;
  /** New bill pre-filled from a group's default split or a repeating bill. */
  prefill?: { description?: string; totalP?: number; payer?: string; split?: SplitTemplate; title?: string };
  /** After every step saved: the new bill's key (to put it in a group, mark a repeating bill done). */
  onSaved?: (bill: { key: string; date: string }) => Promise<void> | void;
  /** Group a repeating bill made here belongs to. */
  groupId?: string;
};

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };

export function SplitEditor({ txn, existing = [], people, userName, today, onClose, refresh, prefill, onSaved, groupId }: SplitEditorProps) {
  const toast = useToast();
  const editing = existing.length > 0;
  const first = existing[0];
  const initialOther = first?.direction === "i_owe" ? first.paidBy || first.name : "";
  const prePayer = prefill?.payer && prefill.payer !== "me" ? prefill.payer : null;
  const [payer, setPayer] = useState<"me" | "other">(first?.direction === "i_owe" || prePayer ? "other" : "me");
  const [payerName, setPayerName] = useState(initialOther || prePayer || "");
  const [description, setDescription] = useState(first?.description ?? (txn ? [txn.merchant, txn.notes].filter(Boolean).join(" · ").slice(0, 120) : (prefill?.description ?? "")));
  const [date, setDate] = useState<string>(first?.date ?? txn?.date ?? today);
  const othersP = existing.filter((r) => r.direction === "owed_to_me").reduce((a, r) => a + r.shareP, 0);
  const [total, setTotal] = useState(txn ? String(txn.amountP / 100) : editing && first.direction === "owed_to_me" ? String(othersP / 100) : editing ? String(first.shareP / 100) : prefill?.totalP ? String(prefill.totalP / 100) : "");
  const [method, setMethod] = useState<SplitMethod>(editing ? "exact" : (prefill?.split?.method ?? "equal"));
  const [repeat, setRepeat] = useState(false);
  const [parts, setParts] = useState<Participant[]>(() => {
    if (editing && first.direction === "owed_to_me") {
      // Your part = bill − everyone else, so the exact amounts add up to the bill from the start.
      const myShareP = txn ? Math.max(0, txn.amountP - othersP) : 0;
      return [
        { key: "me", name: "You", isMe: true, value: String(myShareP / 100) },
        ...existing.map((r) => ({ key: `row${r.row}`, name: r.name || "Unnamed", isMe: false, row: r, value: String(r.shareP / 100) })),
      ];
    }
    if (editing) return [{ key: "me", name: "You", isMe: true, row: first, value: String(first.shareP / 100) }];
    if (prefill?.split?.members.length) return prefill.split.members.map((m, i) => ({ key: m.me ? "me" : `pre${i}`, name: m.me ? "You" : m.name, isMe: !!m.me, value: m.value }));
    return [{ key: "me", name: "You", isMe: true, value: "" }];
  });
  const [newName, setNewName] = useState("");
  const [step, setStep] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState(false);
  const [needUnlock, setNeedUnlock] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  const totalP = toPaise(total);
  const result = useMemo(
    () => (Number.isNaN(totalP) || totalP <= 0 ? { ok: false as const, error: "Enter the bill amount." } : splitBill(totalP, method, parts.map((p) => (method === "equal" ? undefined : p.value)))),
    [totalP, method, parts],
  );
  const amountOf = (i: number) => (result.ok ? result.amountsP[i] : 0);
  const myIndex = parts.findIndex((p) => p.isMe);
  const direction = payer === "me" ? "owed_to_me" : "i_owe";

  // Turn the editor state into write steps.
  const steps = useMemo((): { steps: Step[]; problem: string | null } => {
    // Someone who has already paid can't be taken off the split (checked first: it's the clearer message).
    const kept = new Set(parts.filter((p) => p.row).map((p) => p.row!.row));
    const paidAndRemoved = payer === "me" ? existing.find((r) => !kept.has(r.row) && r.settledP > 0) : undefined;
    if (paidAndRemoved) return { steps: [], problem: `${paidAndRemoved.name || "Someone"} has already paid ${formatINR(paidAndRemoved.settledP)}, so they can't be removed. Set their payment to Pending first.` };
    if (!result.ok) return { steps: [], problem: result.error };
    if (!description.trim()) return { steps: [], problem: "Give the bill a description." };
    if (payer === "other") {
      if (!payerName.trim()) return { steps: [], problem: "Who paid?" };
      if (myIndex < 0) return { steps: [], problem: "You must be in the split if someone else paid." };
      const myP = amountOf(myIndex);
      if (myP <= 0) return { steps: [], problem: "Your share is ₹0, so there's nothing you owe." };
      if (editing && first) {
        return first.shareP === myP
          ? { steps: [], problem: "Nothing changed." }
          : { steps: [{ action: "edit_split", rows: [first.row], payload: { changes: [{ row: first.row, share: myP / 100 }] }, label: `Change what you owe ${payerName} to ${formatINR(myP)}` }], problem: null };
      }
      return {
        steps: [{ action: "add_split", rows: [], payload: { date, description, direction, paidBy: payerName.trim(), txnRow: null, people: [{ name: payerName.trim(), share: myP / 100 }] }, label: `Record that you owe ${payerName} ${formatINR(myP)}` }],
        problem: null,
      };
    }
    const out: Step[] = [];
    const others = parts.map((p, i) => ({ p, amt: amountOf(i) })).filter((x) => !x.p.isMe);
    const adds = others.filter((x) => !x.p.row && x.amt > 0);
    const edits = others.filter((x) => x.p.row && x.amt > 0 && x.amt !== x.p.row.shareP);
    const keptRows = new Set(others.filter((x) => x.p.row && x.amt > 0).map((x) => x.p.row!.row));
    const removes = existing.filter((r) => !keptRows.has(r.row));
    const blocked = removes.find((r) => r.settledP > 0);
    if (blocked) return { steps: [], problem: `${blocked.name || "Someone"} has already paid ${formatINR(blocked.settledP)}, so they can't be removed. Set their payment to Pending first.` };
    const tooLow = edits.find((x) => x.amt < x.p.row!.settledP);
    if (tooLow) return { steps: [], problem: `${tooLow.p.name} has already paid ${formatINR(tooLow.p.row!.settledP)}; their share can't be less than that.` };
    if (adds.length)
      out.push({
        action: "add_split",
        rows: [],
        payload: { date, description, direction, paidBy: userName, txnRow: txn?.row ?? (first?.direction === "i_owe" ? first.linkRow : null) ?? null, people: adds.map((x) => ({ name: x.p.name, share: x.amt / 100 })) },
        label: `Add ${adds.map((x) => `${x.p.name} ${formatINR(x.amt)}`).join(", ")}`,
      });
    if (edits.length)
      out.push({ action: "edit_split", rows: edits.map((x) => x.p.row!.row), payload: { changes: edits.map((x) => ({ row: x.p.row!.row, share: x.amt / 100 })) }, label: `Change ${edits.map((x) => `${x.p.name} → ${formatINR(x.amt)}`).join(", ")}` });
    if (removes.length) out.push({ action: "remove_from_split", rows: removes.map((r) => r.row), payload: {}, label: `Remove ${removes.map((r) => r.name || "Unnamed").join(", ")} (row kept, marked removed)` });
    if (!out.length) return { steps: [], problem: others.length ? "Nothing changed." : "Add at least one other person." };
    return { steps: out, problem: null };
  }, [result, description, payer, payerName, parts, existing, txn, first, date, direction, userName, myIndex, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  function addPerson(name: string) {
    const n = name.replace(/\s+/g, " ").trim();
    if (!n) return;
    if (parts.some((p) => !p.isMe && nameKey(p.name) === nameKey(n))) {
      // Same person twice = more shares; Splitwise keeps one line per person, so bump their share instead.
      setParts((ps) => ps.map((p) => (!p.isMe && nameKey(p.name) === nameKey(n) && method === "shares" ? { ...p, value: String((Number(p.value) || 1) + 1) } : p)));
    } else setParts((ps) => [...ps, { key: `new${Date.now()}${ps.length}`, name: n, isMe: false, value: method === "shares" ? "1" : "" }]);
    setNewName("");
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      for (let i = done; i < steps.steps.length; i++) {
        const s = steps.steps[i];
        const k = `${i}:${JSON.stringify(s.payload)}`;
        if (!keys.current.has(k)) keys.current.set(k, newIdempotencyKey());
        const { status, body } = await postAction({ action: s.action, rows: s.rows, payload: s.payload, dryRun: false, idempotencyKey: keys.current.get(k) });
        if (status === 401) {
          setNeedUnlock(true);
          return;
        }
        if (!body.ok) {
          setError(`${s.label}: ${body.message ?? body.error ?? "couldn't save"}. ${i} of ${steps.steps.length} steps saved.`);
          void refresh();
          return;
        }
        setDone(i + 1);
      }
      const key = txn ? `t${txn.row}` : `${direction}|${date}|${description.trim().toLowerCase()}`;
      if (!editing && repeat && totalP > 0) {
        const item = {
          description: description.trim(),
          totalP,
          payer: payer === "me" ? "me" : payerName.trim(),
          day: Math.min(28, Number(date.slice(8, 10)) || 1),
          split: { method, members: parts.map((p) => ({ name: p.isMe ? "You" : p.name, ...(p.isMe ? { me: true } : {}), value: method === "equal" ? "" : p.value.slice(0, 12) })) },
          ...(groupId ? { groupId } : {}),
          startMonth: monthKey(addMonths(monthStart(monthKey(date as ISODate)), 1)),
        };
        const r = await fetch("/api/splits/recurring", { method: "POST", headers: H, body: JSON.stringify({ op: "create", item }) }).catch(() => null);
        const b = (await r?.json().catch(() => null)) as { message?: string } | null;
        if (!r?.ok) toast(`Split saved, but the repeat wasn't: ${b?.message ?? "try again from Repeating bills"}`, "error");
      }
      await Promise.resolve(onSaved?.({ key, date })).catch(() => {});
      toast(editing ? "Split updated. Instinct will pick it up within about 30 minutes." : repeat ? "Split saved and set to repeat monthly." : "Split saved. Instinct will pick it up within about 30 minutes.");
      void refresh();
      onClose();
    } catch {
      setError("Connection lost. Tap Confirm again; saved steps won't be repeated.");
    } finally {
      setBusy(false);
    }
  }

  const suggestion = suggestName(newName, people);
  const chips = people.filter((p) => !parts.some((x) => !x.isMe && nameKey(x.name) === p.key)).slice(0, 10);
  const valueLabel: Record<SplitMethod, string> = { equal: "", exact: "₹", percent: "%", shares: "shares", adjust: "± ₹" };

  return (
    <BottomSheet open onClose={onClose} title={editing ? "Edit split" : (prefill?.title ?? "Split a bill")}>
      {step === "edit" ? (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-t12 text-muted">
            Description
            <input value={description} maxLength={120} onChange={(e) => setDescription(e.target.value)} disabled={editing} className="h-11 rounded-[12px] border border-border bg-card px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-t12 text-muted">
              Date
              <input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} disabled={editing || !!txn} className="h-11 rounded-[12px] border border-border bg-card px-3 text-t14 text-text outline-none disabled:opacity-60" />
            </label>
            <label className="flex flex-col gap-1 text-t12 text-muted">
              Bill total (₹)
              <input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} disabled={!!txn} className="money h-11 rounded-[12px] border border-border bg-card px-3 text-t15 text-text outline-none disabled:opacity-60" />
            </label>
          </div>
          {!txn && !editing && (
            <SegmentedControl label="Who paid" value={payer} onChange={setPayer} options={[{ value: "me", label: "I paid" }, { value: "other", label: "Someone else paid" }]} />
          )}
          {payer === "other" && (
            <label className="flex flex-col gap-1 text-t12 text-muted">
              Who paid?
              <input value={payerName} onChange={(e) => setPayerName(e.target.value)} disabled={editing} list="bm-people" className="h-11 rounded-[12px] border border-border bg-card px-3 text-t15 text-text outline-none disabled:opacity-60" />
              <datalist id="bm-people">
                {people.map((p) => (
                  <option key={p.key} value={p.name} />
                ))}
              </datalist>
            </label>
          )}

          <div>
            <p className="mb-1.5 text-t12 text-muted">Split</p>
            <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
              {SPLIT_METHODS.map((m) => (
                <Chip key={m.id} active={method === m.id} onClick={() => setMethod(m.id)}>
                  {m.label}
                </Chip>
              ))}
            </div>
            <p className="mt-1 text-t12 text-muted">{SPLIT_METHODS.find((m) => m.id === method)!.hint}</p>
          </div>

          <ul className="flex flex-col gap-2" aria-label="People in this split">
            {parts.map((p, i) => (
              <li key={p.key} className="flex items-center gap-2 rounded-[12px] border border-border bg-card px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-t15">{p.isMe ? "You" : p.name}</span>
                  <span className="block text-t12 text-muted">
                    {result.ok ? formatINR(amountOf(i)) : "—"}
                    {p.row && p.row.settledP > 0 ? ` · paid ${formatINR(p.row.settledP)}` : ""}
                    {p.isMe && payer === "me" ? " · your part, not written to Splits" : ""}
                  </span>
                </span>
                {method !== "equal" && (
                  <span className="flex items-center gap-1">
                    <input
                      aria-label={`${p.isMe ? "Your" : p.name + "'s"} ${valueLabel[method]}`}
                      inputMode="decimal"
                      value={p.value}
                      onChange={(e) => setParts((ps) => ps.map((x) => (x.key === p.key ? { ...x, value: e.target.value } : x)))}
                      className="money h-10 w-20 rounded-[10px] border border-border bg-raised px-2 text-right text-t14 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                    <span className="w-10 text-t11 text-muted">{valueLabel[method]}</span>
                  </span>
                )}
                {(!p.isMe || payer === "me") && (
                  <button type="button" aria-label={`Remove ${p.isMe ? "yourself" : p.name}`} onClick={() => setParts((ps) => ps.filter((x) => x.key !== p.key))} className="h-9 w-9 shrink-0 rounded-full text-t18 text-muted hover:text-text">
                    ×
                  </button>
                )}
              </li>
            ))}
            {myIndex < 0 && (
              <li>
                <button type="button" onClick={() => setParts((ps) => [{ key: "me", name: "You", isMe: true, value: "" }, ...ps])} className="text-t13 text-accent">
                  + Include yourself
                </button>
              </li>
            )}
          </ul>

          {payer === "me" && (
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                <input
                  aria-label="Add a person"
                  placeholder="Add a person"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addPerson(newName)}
                  className="h-11 min-w-0 flex-1 rounded-[12px] border border-border bg-card px-3 text-t15 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
                <button type="button" onClick={() => addPerson(newName)} disabled={!newName.trim()} className="h-11 rounded-[12px] border border-border px-4 text-t14 disabled:opacity-40">
                  Add
                </button>
              </div>
              {suggestion && (
                <button type="button" onClick={() => addPerson(suggestion.name)} className="self-start text-t13 text-accent">
                  Did you mean {suggestion.name}? Use it
                </button>
              )}
              {chips.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {chips.map((c) => (
                    <Chip key={c.key} onClick={() => addPerson(c.name)}>
                      + {c.name}
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          )}

          {steps.problem ? (
            <p className={cx("text-t13", result.ok ? "text-muted" : "text-flag")}>{steps.problem}</p>
          ) : (
            <p className="text-t13 text-muted">
              {payer === "me" ? (
                <>
                  Others owe you <MoneyText p={parts.reduce((a, p, i) => a + (p.isMe ? 0 : amountOf(i)), 0)} className="text-accent" />
                  {myIndex >= 0 && (
                    <>
                      {" "}· your part <MoneyText p={amountOf(myIndex)} />
                    </>
                  )}
                </>
              ) : (
                <>
                  You owe {payerName} <MoneyText p={amountOf(myIndex)} className="text-bad" />
                </>
              )}
            </p>
          )}
          {!editing && !txn && !prefill?.title?.startsWith("Repeating") && (
            <label className="flex min-h-[44px] items-center gap-3 text-t14">
              <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} className="h-5 w-5 accent-[var(--accent)]" />
              <span>
                Repeat every month
                <span className="block text-t12 text-muted">On day {Math.min(28, Number(date.slice(8, 10)) || 1)}, it shows up as due; you confirm it each time.</span>
              </span>
            </label>
          )}
          <PrimaryButton onClick={() => setStep("preview")} disabled={!!steps.problem}>
            Preview
          </PrimaryButton>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-t14">This will make {steps.steps.length === 1 ? "this change" : `these ${steps.steps.length} changes`} to your Splits sheet:</p>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-t14">
            {steps.steps.map((s, i) => (
              <li key={i} className={cx(i < done && "text-muted line-through")}>
                {s.label}
              </li>
            ))}
          </ol>
          <p className="text-t12 text-muted">
            New people are added as new rows (pending). Removed people stay in the sheet with their amount set to ₹0 and status “removed”. Your own part isn&apos;t written; Instinct keeps your share in Transactions.
          </p>
          {error && (
            <p role="alert" className="rounded-[12px] border border-bad/50 bg-bad/10 p-3 text-t13">
              {error}
            </p>
          )}
          {needUnlock ? (
            <UnlockPrompt
              reason="Enter the passcode to save splits."
              onUnlocked={() => {
                setNeedUnlock(false);
                void confirm();
              }}
            />
          ) : (
            <div className="grid grid-cols-[1fr_2fr] gap-2">
              <PrimaryButton tone="neutral" onClick={() => setStep("edit")} disabled={busy || done > 0}>
                Back
              </PrimaryButton>
              <PrimaryButton onClick={confirm} disabled={busy}>
                {busy ? `Saving ${done + 1} of ${steps.steps.length}…` : "Confirm"}
              </PrimaryButton>
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
