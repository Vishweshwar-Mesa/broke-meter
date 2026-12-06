"use client";
/**
 * Splitwise-style groups: list with balances, create, and a group page (bills, members, record payment, rename,
 * delete), plus a default split for new bills and "simplest way to settle" (fewest payments).
 */
import { useMemo, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Card, DirectionAmount, MoneyText, PrimaryButton, cx } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { UnlockPrompt } from "@/components/ui/Unlock";
import type { SplitEvent } from "@/lib/aggregations";
import type { Group } from "@/lib/groups";
import type { SplitRow } from "@/lib/model";
import { personBalances } from "@/lib/rules";
import { BillRow } from "./Bills";
import { Chip } from "@/components/ui/primitives";
import { ME, describeTemplate, settlePlan, type SplitTemplate } from "@/lib/splitwise";
import { splitBill } from "@/lib/splitMethods";
import { nameKey } from "@/lib/text";

type OnRecord = (title: string, rows: SplitRow[], amountP?: number) => void;

/** POST /api/groups; returns "unlock" when the passcode is needed. */
export async function groupOp(body: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string } | "unlock"> {
  const r = await fetch("/api/groups", { method: "POST", headers: { "Content-Type": "application/json", "x-broke-meter": "1" }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) return { ok: false, message: "You seem to be offline." };
  if (r.status === 401) return "unlock";
  const b = (await r.json().catch(() => ({}))) as { message?: string };
  return r.ok ? { ok: true } : { ok: false, message: b.message ?? "Couldn't change the group." };
}

function groupTotals(rows: SplitRow[]) {
  let owed = 0, owe = 0;
  for (const r of rows) {
    if (r.direction === "owed_to_me") owed += r.outstandingP;
    else owe += r.outstandingP;
  }
  return { owed, owe };
}

export function GroupsView({
  groups,
  events,
  writesOn,
  refresh,
  onOpenBill,
  onRecord,
  onAddBill,
}: {
  groups: Group[];
  events: SplitEvent[];
  writesOn: boolean;
  refresh: () => Promise<unknown>;
  onOpenBill: (key: string) => void;
  onRecord: OnRecord;
  onAddBill: (g: Group) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [needUnlock, setNeedUnlock] = useState<null | (() => void)>(null);
  const byKey = useMemo(() => new Map(events.map((e) => [e.key, e])), [events]);
  const grouped = new Set(groups.flatMap((g) => g.bills));
  const ungrouped = events.filter((e) => !grouped.has(e.key));

  async function run(body: Record<string, unknown>, done: string) {
    const r = await groupOp(body);
    if (r === "unlock") {
      setNeedUnlock(() => () => void run(body, done));
      return;
    }
    if (!r.ok) return toast(r.message, "error");
    toast(done);
    await refresh();
  }

  const g = groups.find((x) => x.id === open) ?? null;
  return (
    <div className="flex flex-col gap-3">
      {needUnlock && (
        <UnlockPrompt
          reason="Enter the passcode to change groups."
          onUnlocked={() => {
            const f = needUnlock;
            setNeedUnlock(null);
            f();
          }}
        />
      )}
      {groups.length === 0 && <Card><p className="text-t13 text-muted">No groups yet. Make one for a flat, a trip or a team, then add bills to it.</p></Card>}
      {groups.map((x) => {
        const rows = x.bills.flatMap((k) => byKey.get(k)?.rows ?? []);
        const t = groupTotals(rows);
        return (
          <button key={x.id} type="button" onClick={() => setOpen(x.id)} className="flex items-center justify-between gap-3 rounded-[22px] surface p-4 text-left active:scale-[0.99]">
            <span className="min-w-0">
              <span className="block truncate text-t15 font-medium">{x.name}</span>
              <span className="block text-t12 text-muted">{x.bills.length} {x.bills.length === 1 ? "bill" : "bills"}</span>
            </span>
            <span className="shrink-0 text-right text-t13">
              {t.owed > 0 && <span className="block">you&apos;re owed <MoneyText p={t.owed} className="font-semibold text-accent" /></span>}
              {t.owe > 0 && <span className="block">you owe <MoneyText p={t.owe} className="font-semibold text-bad" /></span>}
              {t.owed === 0 && t.owe === 0 && <span className="text-muted">settled up</span>}
            </span>
          </button>
        );
      })}
      {writesOn && (
        <div className="flex gap-2">
          <input aria-label="New group name" placeholder="New group, e.g. Flat or Goa trip" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className="h-11 min-w-0 flex-1 rounded-[12px] border border-border bg-card px-3 text-t15 outline-none focus-visible:ring-2 focus-visible:ring-accent" />
          <button
            type="button"
            disabled={!name.trim()}
            onClick={() => {
              void run({ op: "create", name }, `Created "${name.trim()}"`);
              setName("");
            }}
            className="h-11 rounded-[12px] bg-accent px-4 text-t14 font-semibold text-canvas disabled:opacity-40"
          >
            Create
          </button>
        </div>
      )}
      <p className="px-1 text-t12 text-muted">{ungrouped.length} {ungrouped.length === 1 ? "bill isn't" : "bills aren't"} in a group (non-group expenses).</p>

      {g && (
        <GroupSheet
          group={g}
          byKey={byKey}
          ungrouped={ungrouped}
          writesOn={writesOn}
          onClose={() => setOpen(null)}
          onOpenBill={onOpenBill}
          onRecord={onRecord}
          onAddBill={() => onAddBill(g)}
          run={run}
        />
      )}
    </div>
  );
}

function GroupSheet({
  group,
  byKey,
  ungrouped,
  writesOn,
  onClose,
  onOpenBill,
  onRecord,
  onAddBill,
  run,
}: {
  group: Group;
  byKey: Map<string, SplitEvent>;
  ungrouped: SplitEvent[];
  writesOn: boolean;
  onClose: () => void;
  onOpenBill: (key: string) => void;
  onRecord: OnRecord;
  onAddBill: () => void;
  run: (body: Record<string, unknown>, done: string) => Promise<void>;
}) {
  const [editDefault, setEditDefault] = useState(false);
  const [adding, setAdding] = useState(false);
  const [rename, setRename] = useState(group.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const bills = group.bills.map((k) => byKey.get(k)).filter((e): e is SplitEvent => !!e);
  const rows = bills.flatMap((b) => b.rows);
  const { people } = personBalances(rows);
  const t = groupTotals(rows);
  const { transfers: plan, saved } = settlePlan(people);
  const rowsOf = (key: string, dir: SplitRow["direction"]) => rows.filter((r) => r.personKey === key && r.direction === dir && !r.writtenOff && r.outstandingP > 0);
  return (
    <BottomSheet open onClose={onClose} title={group.name}>
      <div className="rounded-[12px] border border-border bg-card p-3 text-t14">
        {t.owed > 0 && <p>You&apos;re owed <MoneyText p={t.owed} className="font-semibold text-accent" /> in this group</p>}
        {t.owe > 0 && <p>You owe <MoneyText p={t.owe} className="font-semibold text-bad" /> in this group</p>}
        {t.owed === 0 && t.owe === 0 && <p className="text-muted">Everyone is settled up.</p>}
      </div>

      <h3 className="mb-2 mt-4 label">Balances</h3>
      <ul className="flex flex-col gap-2">
        {people.map((p) => (
          <li key={p.key} className="flex items-center justify-between gap-3 rounded-[12px] border border-border bg-card px-3 py-2">
            <span className="min-w-0">
              <span className="block truncate text-t15">{p.name}</span>
              <span className="block text-t12 text-muted">{p.netP > 0 ? "owes you" : p.netP < 0 ? "you owe" : "settled up"}</span>
            </span>
            <span className="flex items-center gap-2">
              <MoneyText p={Math.abs(p.netP)} className={cx("text-t15 font-semibold", p.netP > 0 ? "text-accent" : p.netP < 0 ? "text-bad" : "text-muted")} />
              {writesOn && p.netP !== 0 && (
                <button type="button" onClick={() => onRecord(`${p.name} · ${group.name}`, rows.filter((r) => r.personKey === p.key && r.direction === (p.netP > 0 ? "owed_to_me" : "i_owe")))} className="min-h-[36px] rounded-[10px] border border-accent/60 px-2 text-t12 text-accent">
                  Settle up
                </button>
              )}
            </span>
          </li>
        ))}
        {people.length === 0 && <li className="text-t13 text-muted">No named people in this group&apos;s bills yet.</li>}
      </ul>

      {plan.length > 0 && saved === 0 && <p className="mt-2 text-t12 text-muted">Simplest way to settle: everyone settles with you directly (no shorter way).</p>}
      {plan.length > 0 && saved > 0 && (
        <>
          <h3 className="mb-1 mt-4 label">Simplest way to settle</h3>
          <p className="mb-2 text-t12 text-muted">
            {saved > 0
              ? `${plan.length} ${plan.length === 1 ? "payment" : "payments"} instead of ${plan.length + saved}: some people can pay each other directly, so the money doesn't go through you.`
              : "Everyone settles with you; there's no shorter way."}
          </p>
          <ul className="flex flex-col gap-2">
            {plan.map((x, i) => (
              <li key={i} className="rounded-[12px] border border-border bg-card px-3 py-2">
                <div className="flex items-center justify-between gap-3 text-t14">
                  <span className="min-w-0 truncate">
                    {x.fromName} → {x.toName}
                  </span>
                  <MoneyText p={x.amountP} className="shrink-0 font-semibold" />
                </div>
                {writesOn && (
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {x.to === ME && (
                      <button type="button" onClick={() => onRecord(`${x.fromName} · ${group.name}`, rowsOf(x.from, "owed_to_me"), x.amountP)} className="min-h-[36px] rounded-[10px] border border-accent/60 px-2 text-t12 text-accent">
                        Record payment from {x.fromName}
                      </button>
                    )}
                    {x.from === ME && (
                      <button type="button" onClick={() => onRecord(`${x.toName} · ${group.name}`, rowsOf(x.to, "i_owe"), x.amountP)} className="min-h-[36px] rounded-[10px] border border-bad/60 px-2 text-t12 text-bad">
                        Record payment to {x.toName}
                      </button>
                    )}
                    {x.from !== ME && x.to !== ME && (
                      <>
                        <span className="w-full text-t12 text-muted">When {x.fromName} has paid {x.toName}, record both sides:</span>
                        <button type="button" onClick={() => onRecord(`${x.fromName} · ${group.name}`, rowsOf(x.from, "owed_to_me"), x.amountP)} className="min-h-[36px] rounded-[10px] border border-accent/60 px-2 text-t12 text-accent">
                          1. From {x.fromName}
                        </button>
                        <button type="button" onClick={() => onRecord(`${x.toName} · ${group.name}`, rowsOf(x.to, "i_owe"), x.amountP)} className="min-h-[36px] rounded-[10px] border border-bad/60 px-2 text-t12 text-bad">
                          2. To {x.toName}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="mb-1 mt-4 label">Default split for new bills</h3>
      {editDefault ? (
        <DefaultSplitEditor
          initial={group.defaultSplit}
          names={people.map((p) => p.name)}
          onCancel={() => setEditDefault(false)}
          onSave={async (split) => {
            await run({ op: "set_default", id: group.id, split }, split ? "Default split saved" : "Default split cleared");
            setEditDefault(false);
          }}
        />
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-[12px] border border-border bg-card px-3 py-2">
          <span className="min-w-0 text-t14">{group.defaultSplit ? describeTemplate(group.defaultSplit) : <span className="text-muted">None: new bills start split equally.</span>}</span>
          {writesOn && (
            <button type="button" onClick={() => setEditDefault(true)} className="min-h-[36px] shrink-0 rounded-[10px] border border-border px-2 text-t12">
              {group.defaultSplit ? "Change" : "Set"}
            </button>
          )}
        </div>
      )}

      <h3 className="mb-1 mt-4 label">Bills</h3>
      <ul className="rounded-[12px] border border-border bg-card px-3">
        {bills.map((b) => (
          <BillRow key={b.key} bill={b} onOpen={() => onOpenBill(b.key)} />
        ))}
        {bills.length === 0 && <li className="py-4 text-center text-t13 text-muted">No bills in this group yet.</li>}
      </ul>

      {writesOn && (
        <div className="mt-3 flex flex-col gap-2">
          <button type="button" onClick={onAddBill} className="min-h-[48px] rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
            + New bill in {group.name}
          </button>
          {adding ? (
            <div className="rounded-[12px] border border-border bg-card p-3">
              <p className="mb-2 text-t13 text-muted">Tap a bill to add it to {group.name}:</p>
              <ul className="flex max-h-64 flex-col overflow-y-auto">
                {ungrouped.map((b) => (
                  <li key={b.key}>
                    <button type="button" onClick={() => void run({ op: "assign", id: group.id, bill: b.key }, `Added "${b.title}" to ${group.name}`)} className="flex min-h-[44px] w-full items-center justify-between gap-2 border-t border-border text-left text-t14 first:border-t-0">
                      <span className="truncate">{b.title}</span>
                      <DirectionAmount p={b.outstandingP} direction={b.direction} className="shrink-0 text-t13" />
                    </button>
                  </li>
                ))}
                {ungrouped.length === 0 && <li className="text-t13 text-muted">Every bill is already in a group.</li>}
              </ul>
              <button type="button" onClick={() => setAdding(false)} className="mt-2 text-t13 text-muted">
                Done
              </button>
            </div>
          ) : (
            <PrimaryButton tone="neutral" onClick={() => setAdding(true)}>
              + Move existing bills here
            </PrimaryButton>
          )}
          <div className="flex gap-2">
            <input aria-label="Group name" value={rename} maxLength={40} onChange={(e) => setRename(e.target.value)} className="h-11 min-w-0 flex-1 rounded-[12px] border border-border bg-card px-3 text-t15 outline-none" />
            <button type="button" disabled={!rename.trim() || rename.trim() === group.name} onClick={() => void run({ op: "rename", id: group.id, name: rename }, "Group renamed")} className="h-11 rounded-[12px] border border-border px-3 text-t14 disabled:opacity-40">
              Rename
            </button>
          </div>
          {confirmDelete ? (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-[44px] rounded-[12px] border border-border text-t14">
                Keep
              </button>
              <button
                type="button"
                onClick={() => {
                  void run({ op: "delete", id: group.id }, `Deleted "${group.name}"`);
                  onClose();
                }}
                className="min-h-[44px] rounded-[12px] bg-bad text-t14 font-semibold text-canvas"
              >
                Delete group
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="min-h-[44px] text-t13 text-bad">
              Delete this group (bills stay, ungrouped)
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

/** Default split: Equally, % or shares, for You + the group's people (and anyone you add). */
function DefaultSplitEditor({ initial, names, onSave, onCancel }: { initial?: SplitTemplate; names: string[]; onSave: (s: SplitTemplate | null) => Promise<void>; onCancel: () => void }) {
  const [method, setMethod] = useState<"equal" | "percent" | "shares">(initial && (initial.method === "percent" || initial.method === "shares") ? initial.method : "equal");
  const [members, setMembers] = useState<SplitTemplate["members"]>(() => initial?.members ?? [{ name: "You", me: true, value: "" }, ...names.map((n) => ({ name: n, value: "" }))]);
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const check = method === "equal" ? { ok: members.length > 1 } : splitBill(10000, method, members.map((m) => m.value));
  const problem = members.length < 2 ? "Add at least one other person." : !check.ok ? ("error" in check ? check.error : "Check the values.") : null;
  return (
    <div className="flex flex-col gap-2 rounded-[12px] border border-border bg-card p-3">
      <div className="flex gap-1">
        {(["equal", "percent", "shares"] as const).map((m) => (
          <Chip key={m} active={method === m} onClick={() => setMethod(m)}>
            {m === "equal" ? "Equally" : m === "percent" ? "%" : "Shares"}
          </Chip>
        ))}
      </div>
      <ul className="flex flex-col gap-1.5">
        {members.map((m, i) => (
          <li key={`${m.name}${i}`} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-t14">{m.name}</span>
            {method !== "equal" && (
              <input
                aria-label={`${m.name} ${method === "percent" ? "%" : "shares"}`}
                inputMode="decimal"
                value={m.value}
                onChange={(e) => setMembers((ms) => ms.map((x, j) => (j === i ? { ...x, value: e.target.value.slice(0, 12) } : x)))}
                className="money h-10 w-20 rounded-[10px] border border-border bg-raised px-2 text-right text-t14 outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            )}
            {!m.me && (
              <button type="button" aria-label={`Remove ${m.name}`} onClick={() => setMembers((ms) => ms.filter((_, j) => j !== i))} className="h-9 w-9 text-t18 text-muted">
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input aria-label="Add a person" placeholder="Add a person" value={add} onChange={(e) => setAdd(e.target.value)} className="h-10 min-w-0 flex-1 rounded-[10px] border border-border bg-raised px-3 text-t14 outline-none" />
        <button
          type="button"
          disabled={!add.trim() || members.some((m) => nameKey(m.name) === nameKey(add))}
          onClick={() => {
            setMembers((ms) => [...ms, { name: add.trim().slice(0, 60), value: "" }]);
            setAdd("");
          }}
          className="h-10 rounded-[10px] border border-border px-3 text-t13 disabled:opacity-40"
        >
          Add
        </button>
      </div>
      {problem && <p className="text-t12 text-flag">{problem}</p>}
      <div className="grid grid-cols-3 gap-2">
        <button type="button" onClick={onCancel} className="min-h-[40px] rounded-[10px] border border-border text-t13">
          Cancel
        </button>
        <button type="button" disabled={busy || !initial} onClick={async () => { setBusy(true); await onSave(null); setBusy(false); }} className="min-h-[40px] rounded-[10px] border border-border text-t13 text-bad disabled:opacity-40">
          Clear
        </button>
        <button
          type="button"
          disabled={busy || !!problem}
          onClick={async () => {
            setBusy(true);
            await onSave({ method, members: members.map((m) => ({ name: m.name, ...(m.me ? { me: true } : {}), value: method === "equal" ? "" : m.value })) });
            setBusy(false);
          }}
          className="min-h-[40px] rounded-[10px] bg-accent text-t13 font-semibold text-canvas disabled:opacity-40"
        >
          Save
        </button>
      </div>
    </div>
  );
}
