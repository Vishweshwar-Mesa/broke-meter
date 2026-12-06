"use client";
/** Name sheet (W1), payment sheet (W2) and merge sheet (W1 merge). Nothing is written until Confirm. */
import { useEffect, useMemo, useState } from "react";
import type { ActionResponse } from "@/components/data/useDashboard";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Chip, MoneyText, PrimaryButton, SegmentedControl, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { formatMoney, toPaise } from "@/lib/money";
import type { SplitRow } from "@/lib/model";
import { contactsPickerSupported, suggestName, type Person } from "@/lib/people";
import { directionLine } from "@/lib/planner";
import { DiffPreview } from "./DiffPreview";
import { UnlockPrompt } from "@/components/ui/Unlock";
import { play } from "@/components/motion/gsap";
import { presets } from "@/lib/motion";
import { useActionFlow, type ActionBody } from "./useActionFlow";

type Common = { refresh: () => Promise<unknown>; allRows: SplitRow[]; onClose: () => void };

function FlowFooter({ flow, onPreview, previewDisabled, confirmLabel = "Confirm" }: { flow: ReturnType<typeof useActionFlow>; onPreview: () => void; previewDisabled: boolean; confirmLabel?: string }) {
  if (flow.phase === "preview" || flow.phase === "applying") {
    return (
      <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
        <PrimaryButton tone="neutral" onClick={flow.back} disabled={flow.phase === "applying"}>
          Back
        </PrimaryButton>
        <PrimaryButton onClick={flow.confirm} disabled={flow.phase === "applying"}>
          {flow.phase === "applying" ? "Saving and checking…" : confirmLabel}
        </PrimaryButton>
      </div>
    );
  }
  return (
    <div className="mt-4">
      <PrimaryButton onClick={onPreview} disabled={previewDisabled || flow.phase === "previewing"}>
        {flow.phase === "previewing" ? "Preparing preview…" : "Preview changes"}
      </PrimaryButton>
    </div>
  );
}

/** 409: shake the affected row(s) once behind the sheet. */
function useConflictShake(conflict: boolean, rows: number[]) {
  const key = rows.join(",");
  useEffect(() => {
    if (!conflict) return;
    void play([], (g) => {
      for (const r of key.split(",")) {
        const el = document.querySelector(`[data-split-row="${r}"]`);
        if (el) presets.shake(g, el);
      }
    });
  }, [conflict, key]);
}

function FlowError({ flow }: { flow: ReturnType<typeof useActionFlow> }) {
  if (flow.needsUnlock) {
    return (
      <div className="mt-3">
        <UnlockPrompt onUnlocked={flow.unlocked} reason="Enter the passcode to make changes, then preview again." />
      </div>
    );
  }
  if (!flow.error) return null;
  return (
    <p role="alert" data-conflict={flow.conflict || undefined} className="mt-3 rounded-[12px] border border-bad/50 bg-bad/10 p-3 text-t13 text-text">
      {flow.error}
    </p>
  );
}

/* ------------------------------------------------------------------ Name */

type ContactsNav = { contacts: { select: (props: string[], opts: { multiple: boolean }) => Promise<Array<{ name?: string[] }>> } };

export function NameSheet({ row, eventRows, people, ...c }: Common & { row: SplitRow | null; eventRows: SplitRow[]; people: Person[] }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [shares, setShares] = useState(1);
  const [contacts, setContacts] = useState(false);
  const flow = useActionFlow({
    refresh: c.refresh,
    onApplied: (_res: ActionResponse, body: ActionBody) => {
      toast(`Saved name for ${body.rows.length} row${body.rows.length === 1 ? "" : "s"}. Instinct will pick this up within about 30 minutes.`);
      c.onClose();
    },
  });
  const { reset } = flow;
  const rowNum = row?.row;
  const initialName = row && !row.unnamed ? row.name : "";
  // Re-initialise only when a different row opens (a refresh re-parses rows but must keep the form and errors).
  useEffect(() => {
    setText(initialName);
    setShares(1);
    reset();
    setContacts(contactsPickerSupported(typeof navigator === "undefined" ? undefined : navigator, typeof window === "undefined" ? undefined : window));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowNum, reset]);
  useConflictShake(flow.conflict, row ? [row.row] : []);
  if (!row) return null;

  const otherUnnamed = row.unnamed ? eventRows.filter((r) => r.unnamed && r.row !== row.row) : [];
  const suggestion = suggestName(text, people);
  // Shares: give this name to `shares` unnamed rows of the same bill (one row = one share; amounts unchanged).
  const chosen = [row, ...otherUnnamed.slice(0, Math.max(0, shares - 1))];
  const rows = chosen.map((r) => r.row);
  const chosenP = chosen.reduce((a, r) => a + r.shareP, 0);
  const locked = flow.phase !== "edit";

  async function pickContact() {
    try {
      const res = await (navigator as unknown as ContactsNav).contacts.select(["name"], { multiple: false });
      const name = res?.[0]?.name?.[0];
      if (name) setText(name); // name only; nothing else is read or kept
    } catch {
      /* user cancelled */
    }
  }

  return (
    <BottomSheet open onClose={c.onClose} title={row.unnamed ? "Add a name" : "Edit name"}>
      <p className="text-t13 text-muted">
        {row.description || "Split"} · share <MoneyText p={row.shareP} /> · {row.direction === "owed_to_me" ? "owes you" : "you owe"}
      </p>
      {flow.phase === "preview" || flow.phase === "applying" ? (
        <div className="mt-4">
          <DiffPreview plan={flow.plan!} rows={c.allRows} footer="Only Splits column B changes. Instinct will pick it up within about 30 minutes." />
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {contacts && (
            <PrimaryButton tone="neutral" onClick={pickContact} disabled={locked}>
              Choose from contacts
            </PrimaryButton>
          )}
          <label className="label" htmlFor="person-name">
            Name
          </label>
          <input
            id="person-name"
            value={text}
            maxLength={60}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            disabled={locked}
            className="h-12 rounded-[12px] border border-border bg-card px-4 text-t15 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
          {suggestion && (
            <div className="flex items-center justify-between gap-2 rounded-[12px] border border-border bg-card p-3">
              <span className="text-t14">
                Did you mean <strong>{suggestion.name}</strong>?
              </span>
              <button type="button" onClick={() => setText(suggestion.name)} className="min-h-[40px] rounded-[10px] bg-accent px-3 text-t14 font-semibold text-canvas active:scale-[0.97]">
                Use it
              </button>
            </div>
          )}
          {people.length > 0 && (
            <div>
              <p className="mb-2 text-t12 text-muted">People you&apos;ve used</p>
              <div className="flex flex-wrap gap-2">
                {people.slice(0, 12).map((p) => (
                  <Chip key={p.key} active={p.name === text.trim()} onClick={() => setText(p.name)}>
                    {p.name}
                  </Chip>
                ))}
              </div>
            </div>
          )}
          {otherUnnamed.length > 0 && (
            <div className="flex items-center justify-between gap-3 rounded-[12px] border border-border bg-card p-3">
              <div>
                <p className="text-t14">Shares</p>
                <p className="text-t12 text-muted">
                  {shares} {shares === 1 ? "share" : "shares"} = <MoneyText p={chosenP} /> · {otherUnnamed.length + 1} unnamed in this bill
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" aria-label="Fewer shares" disabled={shares <= 1} onClick={() => setShares((n) => n - 1)} className="h-10 w-10 rounded-full border border-border text-t18 disabled:opacity-30">
                  −
                </button>
                <span className="money w-6 text-center text-t17 font-semibold" aria-live="polite">
                  {shares}
                </span>
                <button type="button" aria-label="More shares" disabled={shares >= otherUnnamed.length + 1} onClick={() => setShares((n) => n + 1)} className="h-10 w-10 rounded-full border border-border text-t18 disabled:opacity-30">
                  +
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <FlowError flow={flow} />
      <FlowFooter flow={flow} previewDisabled={!text.trim()} onPreview={() => flow.preview({ action: "set_name", rows, payload: { name: text } })} />
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ Payment */

type Mode = "pending" | "part" | "paid";

export function PaymentSheet({ row, initialMode, ...c }: Common & { row: SplitRow | null; initialMode?: Mode }) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("paid");
  const [amount, setAmount] = useState("");
  const flow = useActionFlow({
    refresh: c.refresh,
    onApplied: (_res, body) => {
      const fP = toPaise(body.payload.paid);
      const bal = row ? row.shareP - fP : 0;
      toast(`Saved ${formatMoney(fP)} paid. Balance ${formatMoney(bal)}. Instinct will pick this up within about 30 minutes.`);
      c.onClose();
    },
  });
  const { reset } = flow;
  const rowNum = row?.row;
  useEffect(() => {
    if (!row) return;
    setMode(initialMode ?? (row.statusKey === "paid" ? "paid" : row.settledP > 0 ? "part" : "paid"));
    setAmount(row.settledP > 0 ? String(row.settledP / 100) : "");
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowNum, initialMode, reset]);
  const paidP = useMemo(() => (mode === "paid" ? row?.shareP ?? 0 : mode === "pending" ? 0 : toPaise(amount)), [mode, amount, row]);
  useConflictShake(flow.conflict, row ? [row.row] : []);
  if (!row) return null;

  const owed = row.direction === "owed_to_me";
  const who = row.personName || row.name || "Unnamed";
  const partInvalid = mode === "part" && (Number.isNaN(paidP) || paidP <= 0 || paidP >= row.shareP);
  const noChange = !Number.isNaN(paidP) && paidP === row.settledP;

  return (
    <BottomSheet open onClose={c.onClose} title={owed ? "Payment received" : "Payment I made"}>
      <p className="text-t14">
        {owed ? (
          <>
            <strong>{who}</strong> owes you <MoneyText p={row.shareP} /> · received <MoneyText p={row.settledP} />
          </>
        ) : (
          <>
            You owe <strong>{who}</strong> <MoneyText p={row.shareP} /> · you&apos;ve paid <MoneyText p={row.settledP} />
          </>
        )}
      </p>
      <p className="mt-1 text-t12 text-muted">{row.description}</p>
      {flow.phase === "preview" || flow.phase === "applying" ? (
        <div className="mt-4">
          <DiffPreview plan={flow.plan!} rows={c.allRows} footer={directionLine(row.direction)} />
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <SegmentedControl
            label="Payment status"
            value={mode}
            onChange={setMode}
            options={[
              { value: "pending", label: "Pending" },
              { value: "part", label: "Part payment" },
              { value: "paid", label: "Paid" },
            ]}
          />
          {mode === "part" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor="paid-so-far" className="text-t13 text-muted">
                Paid so far (total, not this payment)
              </label>
              <div className="flex h-12 items-center rounded-[12px] border border-border bg-card px-4 focus-within:ring-2 focus-within:ring-accent">
                <span className="mr-1 text-muted">₹</span>
                <input id="paid-so-far" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="money h-full flex-1 bg-transparent text-t17 outline-none focus-visible:outline-none" />
              </div>
              <p className={cx("text-t12", partInvalid && amount ? "text-flag" : "text-muted")}>
                Between ₹0 and {formatMoney(row.shareP)} (use Paid for the full share).
              </p>
            </div>
          )}
          {mode === "paid" && <p className="text-t13 text-muted">Marks the full share of {formatMoney(row.shareP)} as {owed ? "received" : "paid"}.</p>}
          {mode === "pending" && <p className="text-t13 text-muted">Sets settled back to ₹0.</p>}
          {noChange && <p className="text-t13 text-muted">That&apos;s already the saved amount.</p>}
        </div>
      )}
      <FlowError flow={flow} />
      <FlowFooter
        flow={flow}
        previewDisabled={partInvalid || noChange || Number.isNaN(paidP)}
        onPreview={() => flow.preview({ action: "set_paid", rows: [row.row], payload: { paid: mode === "part" ? amount : paidP / 100 } })}
      />
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ Merge */

export function MergeSheet({ from, into, rows, ...c }: Common & { from: string; into: string; rows: SplitRow[] }) {
  const toast = useToast();
  const flow = useActionFlow({
    refresh: c.refresh,
    onApplied: (_r, body) => {
      toast(`Merged ${body.rows.length} row${body.rows.length === 1 ? "" : "s"} into ${into}.`);
      c.onClose();
    },
  });
  useConflictShake(flow.conflict, rows.map((r) => r.row));
  const jRows = c.allRows.filter((r) => r.direction === "i_owe" && r.personKey === rows[0]?.personKey && !rows.includes(r));
  return (
    <BottomSheet open onClose={c.onClose} title={`Merge into ${into}`}>
      <p className="text-t14">
        Rename {rows.length} row{rows.length === 1 ? "" : "s"} named “{from}” to “{into}”. All or nothing.
      </p>
      {jRows.length > 0 && <p className="mt-2 text-t13 text-flag">Paid-by (J) also says “{from}” on {jRows.length} “I owe” row(s). The app never edits J: fix J in the sheet or tell Instinct.</p>}
      {flow.phase === "preview" || flow.phase === "applying" ? (
        <div className="mt-4">
          <DiffPreview plan={flow.plan!} rows={c.allRows} />
        </div>
      ) : (
        <ul className="mt-3 flex flex-col gap-1 text-t13 text-muted">
          {rows.map((r) => (
            <li key={r.row}>
              Row {r.row} · {r.description} · {r.name} → {into}
            </li>
          ))}
        </ul>
      )}
      <FlowError flow={flow} />
      <FlowFooter flow={flow} previewDisabled={rows.length === 0} onPreview={() => flow.preview({ action: "merge_names", rows: rows.map((r) => r.row), payload: { name: into } })} />
    </BottomSheet>
  );
}
