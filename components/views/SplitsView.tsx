"use client";
/** Splits (spec §7.3): header totals, Events · People, payment and name flows, aging, recent paybacks. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { play, useIntro } from "@/components/motion/gsap";
import { SwipeRow } from "@/components/motion/SwipeRow";
import { changedKeys, presets } from "@/lib/motion";
import type { Loaded } from "@/components/data/useDashboard";
import { MergeSheet, NameSheet, PaymentSheet } from "@/components/splits/Sheets";
import { StatusPill } from "@/components/splits/StatusPill";
import { Badge, Card, DirectionAmount, MoneyText, SegmentedControl, SyncChip, cx, Avatar, personTint } from "@/components/ui/primitives";
import { BillRow, BillSheet, billProgress } from "@/components/splits/Bills";
import { SettleSheet } from "@/components/splits/SettleSheet";
import { PersonSheet } from "@/components/splits/PersonSheet";
import { SplitEditor } from "@/components/splits/SplitEditor";
import { GroupsView, groupOp } from "@/components/splits/Groups";
import { ActivityView } from "@/components/splits/Activity";
import { linkSplits } from "@/lib/rules";
import { aging, splitEvents } from "@/lib/aggregations";
import { istDate, shortDate } from "@/lib/dates";
import type { SplitRow } from "@/lib/model";
import { buildPeople, mergeRows } from "@/lib/people";
import { personBalances, possibleSamePeople, type PersonBalance, type SamePersonCandidate, type SyncState } from "@/lib/rules";
import { convert, formatCur, type Cur } from "@/lib/currency";
import { dueRecurring, reminderText, searchBills, type Recurring } from "@/lib/splitwise";
import { upiPayLink } from "@/lib/upi";
import { diffDays, monthKey, monthLabel, type ISODate } from "@/lib/dates";
import type { Group } from "@/lib/groups";
import { useToast } from "@/components/ui/Toast";

const REMINDED_KEY = "bm.reminded";
const RH = { "Content-Type": "application/json", "x-broke-meter": "1" };
function loadReminded(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(REMINDED_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

const NOT_SAME_KEY = "bm.notSamePairs";

function loadDismissed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(NOT_SAME_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

type RowWithSync = SplitRow & { sync: SyncState | null };

type SplitsTab = "events" | "people" | "groups" | "activity";

/** A voice/typed command for this screen (lib/voiceCommands.ts); `n` changes on every new command. */
export type SplitsCommand =
  | { n: number; kind: "split"; totalP: number | null; description: string; people: string[] }
  | { n: number; kind: "settle"; person: string; amountP: number | null; direction: "they_paid" | "i_paid" };

export function SplitsView({ data, refresh, initialView, initialSection, command, onCommandDone }: { data: Loaded; refresh: () => Promise<unknown>; initialView?: SplitsTab; initialSection?: "owed" | "owe"; command?: SplitsCommand | null; onCommandDone?: () => void }) {
  const { model, writes, graceMinutes, now } = data;
  const writesOn = writes.enabled;
  const toast = useToast();
  const [view, setView] = useState<SplitsTab>(initialView ?? "people");
  const [editor, setEditor] = useState<null | { bill?: string; group?: Group; recurring?: Recurring; voice?: { totalP: number | null; description: string; people: string[] } }>(null);
  const [query, setQuery] = useState("");
  const [showSettledPeople, setShowSettledPeople] = useState(false);
  const [reminded, setReminded] = useState<Record<string, string>>({});
  useEffect(() => setReminded(loadReminded()), []);
  const [section, setSection] = useState<"owed" | "owe">(initialSection ?? "owed");
  const [openBill, setOpenBill] = useState<string | null>(null);
  const [settle, setSettle] = useState<{ title: string; rows: number[]; amountP?: number; cur?: Cur } | null>(null);
  // People's currencies (saved with your balances settings; owner, 25 Nov).
  const [personCur, setPersonCur] = useState<Record<string, Cur>>(data.accounts?.people ?? {});
  useEffect(() => setPersonCur(data.accounts?.people ?? {}), [data.accounts]);
  const curOf = (key: string): Cur => personCur[key] ?? "INR";
  async function setPersonCurrency(key: string, c: Cur) {
    const next = { ...personCur };
    if (c === "INR") delete next[key];
    else next[key] = c;
    setPersonCur(next);
    const r = await fetch("/api/accounts", { method: "PUT", headers: { "Content-Type": "application/json", "x-broke-meter": "1" }, body: JSON.stringify({ accounts: (data.accounts?.accounts ?? []).filter((a) => a.source !== "sheet"), people: next }) }).catch(() => null);
    if (!r?.ok) {
      setPersonCur(personCur);
      toast("Couldn't save the currency. Try again.", "error");
    }
  }
  const [personKey, setPersonKey] = useState<string | null>(null);
  const [showSettledBills, setShowSettledBills] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [nameRow, setNameRow] = useState<number | null>(null);
  const [payRow, setPayRow] = useState<{ row: number; mode?: "paid" } | null>(null);
  const [merge, setMerge] = useState<SamePersonCandidate | null>(null);
  useEffect(() => setDismissed(loadDismissed()), []);

  const ev = useMemo(() => splitEvents(model, now, graceMinutes), [model, now, graceMinutes]);
  const { people, unnamed } = useMemo(() => personBalances(model.splits), [model]);
  const same = useMemo(() => possibleSamePeople(people, dismissed), [people, dismissed]);
  const peopleList = useMemo(() => buildPeople(model.splits, data.userName), [model, data.userName]);
  const ages = useMemo(() => aging(model, istDate(now)), [model, now]);
  const syncOf = useCallback((r: SplitRow): RowWithSync => ({ ...r, sync: ev.recovery.rowState.get(r.row) ?? null }), [ev]);

  const byRow = useMemo(() => new Map(model.splits.map((s) => [s.row, s])), [model]);
  // Voice commands open the normal editor / settle sheet pre-filled; saving still previews and confirms.
  const handled = useRef(0);
  useEffect(() => {
    if (!command || handled.current === command.n) return;
    handled.current = command.n;
    onCommandDone?.(); // handled once; coming back to Splits later doesn't replay it
    if (command.kind === "split") {
      setEditor({ voice: { totalP: command.totalP, description: command.description, people: command.people } });
      return;
    }
    const pb = people.find((x) => x.name.toLowerCase() === command.person.toLowerCase());
    if (!pb) {
      toast(`No open splits with ${command.person}.`, "error");
      return;
    }
    const want = command.direction === "they_paid" ? "owed_to_me" : "i_owe";
    const rows = pb.rows.map((r) => byRow.get(r)).filter((r): r is NonNullable<typeof r> => !!r && r.direction === want && r.outstandingP > 0 && !r.writtenOff);
    if (!rows.length) {
      setPersonKey(pb.key);
      toast(command.direction === "they_paid" ? `${pb.name} doesn't owe you anything open.` : `You don't owe ${pb.name} anything open.`, "error");
      return;
    }
    setSettle({ title: pb.name, rows: rows.map((r) => r.row), amountP: command.amountP ?? undefined, cur: curOf(pb.key) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command?.n]);
  const eventOf = useCallback((row: number) => [...ev.owedToMe, ...ev.iOwe].find((e) => e.rows.some((r) => r.row === row)), [ev]);
  const t = ev.totals;
  const today = istDate(now);
  const netAll = t.owedToMeP - t.iOweP;
  const activePeople = people.filter((p) => p.netP !== 0);
  const settledPeople = people.filter((p) => p.netP === 0);
  const allEvents = useMemo(() => [...ev.owedToMe, ...ev.iOwe], [ev]);
  const found = useMemo(() => (query.trim() ? searchBills(allEvents, query) : []), [allEvents, query]);
  const due = useMemo(() => (writesOn ? dueRecurring(data.recurring, today) : []), [data.recurring, today, writesOn]);

  async function recurringOp(body: Record<string, unknown>, done?: string) {
    const r = await fetch("/api/splits/recurring", { method: "POST", headers: RH, body: JSON.stringify(body) }).catch(() => null);
    const b = (await r?.json().catch(() => null)) as { message?: string } | null;
    if (!r?.ok) {
      toast(r?.status === 401 ? "Unlock with your passcode first." : (b?.message ?? "Couldn't save. Try again."), "error");
      return false;
    }
    if (done) toast(done);
    await refresh();
    return true;
  }

  async function remind(p: PersonBalance) {
    const open = model.splits.filter((r) => r.personKey === p.key && r.direction === "owed_to_me" && !r.writtenOff && r.outstandingP > 0);
    const bills = new Map<string, { title: string; date: string | null; outstandingP: number }>();
    for (const r of open) {
      const e = eventOf(r.row);
      const k = e?.key ?? String(r.row);
      const cur = bills.get(k) ?? { title: e?.title ?? r.description ?? "Bill", date: e?.date ?? r.date ?? null, outstandingP: 0 };
      cur.outstandingP += r.outstandingP;
      bills.set(k, cur);
    }
    const me = data.account && data.account.mode !== "unlinked" ? { name: data.account.name || data.userName, upi: data.account.upi ?? null } : { name: data.userName, upi: null };
    const payLink = me.upi ? upiPayLink({ vpa: me.upi, name: me.name, amountP: p.netP, note: "Broke Meter settle up" }) : null;
    const pc = curOf(p.key);
    const altMinor = pc !== "INR" ? convert(p.netP, "INR", pc, data.fx, data.fx?.latest ?? null) : null;
    const text = reminderText({ name: p.name, amountP: p.netP, ...(altMinor !== null ? { alt: formatCur(altMinor / 100, pc) } : {}), offsetP: p.iOweThemP, bills: [...bills.values()] as Array<{ title: string; date: ISODate | null; outstandingP: number }>, me, payLink });
    try {
      if (navigator.share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        toast("Reminder copied. Paste it in WhatsApp.");
      }
    } catch {
      return; // share sheet dismissed
    }
    const next = { ...reminded, [p.key]: today };
    setReminded(next);
    try {
      localStorage.setItem(REMINDED_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }

  const notSame = (c: SamePersonCandidate) => {
    const next = new Set(dismissed).add(c.pairKey);
    setDismissed(next);
    try {
      localStorage.setItem(NOT_SAME_KEY, JSON.stringify([...next]));
    } catch {
      /* browser storage unavailable: dismissal lasts this visit only */
    }
  };

  const rowProps: RowProps = {
    writesOn,
    onName: (r: SplitRow) => setNameRow(r.row),
    onPay: (r: SplitRow) => setPayRow({ row: r.row }),
    onSwipePaid: (r: SplitRow) => setPayRow({ row: r.row, mode: "paid" }),
  };

  // Motion: cards stagger in once; after a confirmed write the changed row's pill pops.
  const root = useRef<HTMLDivElement>(null);
  useIntro(root, true, [], (g, el) => presets.riseIn(g, g.utils.toArray("[data-event-card], [data-person-card]", el).slice(0, 12)));
  const prevRows = useRef<Record<string, string> | null>(null);
  useEffect(() => {
    const next = Object.fromEntries(model.splits.map((s) => [String(s.row), `${s.statusKey}|${s.settledP}|${s.name}`]));
    const changed = changedKeys(prevRows.current, next);
    prevRows.current = next;
    for (const r of changed) {
      void play(["DrawSVGPlugin"], (g) => {
        const pill = document.querySelector(`[data-split-row="${r}"] [data-status-pill]`);
        if (pill) presets.pillChanged(g, pill);
      });
    }
  }, [model]);
  const events = section === "owed" ? ev.owedToMe : ev.iOwe;
  const openBills = events.filter((e) => !billProgress(e).settled);
  const settledBills = events.filter((e) => billProgress(e).settled);
  const bill = [...ev.owedToMe, ...ev.iOwe].find((e) => e.key === openBill) ?? null;
  const links = useMemo(() => linkSplits(model), [model]);
  const billTxn = bill?.txnRow ? model.txns.find((t) => t.row === bill.txnRow) ?? null : bill ? links.get(bill.rows[0]?.row) ?? null : null;

  return (
    <div ref={root} className="flex flex-col gap-3" data-view="splits">
      <section className="hero-glow rounded-[24px] p-5">
        <p className="label">{netAll > 0 ? "Overall, you're owed" : netAll < 0 ? "Overall, you owe" : "Overall"}</p>
        {netAll !== 0 ? (
          <MoneyText p={Math.abs(netAll)} className={cx("money-hero mt-1 block text-t40 leading-[44px]", netAll > 0 ? "text-accent" : "text-bad")} />
        ) : (
          <p className="money-hero mt-1 text-t28">All settled up</p>
        )}
        <p className="mt-1 text-t12 text-muted">
          Others owe you <MoneyText p={t.owedToMeP} className="text-accent" /> ({t.owedToMeCount} open) · you owe <MoneyText p={t.iOweP} className="text-bad" /> ({t.iOweCount} open)
        </p>
      </section>
      {due.map((r) => (
        <section key={r.id} className="flex items-center gap-3 rounded-[22px] border border-accent/40 bg-accent/10 p-3">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-t14 font-medium">{r.description} is due</span>
            <span className="block text-t12 text-muted">
              Repeating bill · {monthLabel(monthKey(today))} · <MoneyText p={r.totalP} />
            </span>
          </span>
          <button type="button" onClick={() => setEditor({ recurring: r, group: data.groups.find((g) => g.id === r.groupId) })} className="min-h-[40px] rounded-[10px] bg-accent px-3 text-t13 font-semibold text-canvas">
            Add
          </button>
          <button type="button" onClick={() => void recurringOp({ op: "done", id: r.id, month: monthKey(today) }, `Skipped ${r.description} this month`)} className="min-h-[40px] px-2 text-t13 text-muted">
            Skip
          </button>
        </section>
      ))}
      {t.unnamedCount > 0 && (
        <div>
          <Badge tone="flag">
            {t.unnamedCount} need{t.unnamedCount === 1 ? "s" : ""} a name
          </Badge>
        </div>
      )}

      <SegmentedControl
        label="Splits view"
        value={view}
        onChange={setView}
        options={[
          { value: "people", label: "People" },
          { value: "events", label: "Bills" },
          { value: "groups", label: "Groups" },
          { value: "activity", label: "Activity" },
        ]}
      />

      {view === "events" ? (
        <>
          <input
            type="search"
            aria-label="Search bills"
            placeholder="Search bills, people or an amount"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-11 rounded-[12px] border border-border bg-card px-3 text-t15 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
          {query.trim() ? (
            <section className="rounded-[22px] surface px-4">
              <p className="pt-3 text-t12 text-muted">
                {found.length} {found.length === 1 ? "bill" : "bills"} found (open and settled)
              </p>
              <ul>
                {found.map((e) => (
                  <BillRow key={e.key} bill={e} onOpen={() => setOpenBill(e.key)} />
                ))}
              </ul>
              {found.length === 0 && <p className="py-4 text-center text-t13 text-muted">Nothing matches “{query.trim()}”.</p>}
            </section>
          ) : (
          <>
          {writesOn && (
            <button type="button" onClick={() => setEditor({})} className="min-h-[48px] rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
              + Add a bill
            </button>
          )}
          <SegmentedControl
            label="Direction"
            value={section}
            onChange={setSection}
            options={[
              { value: "owed", label: `Owed to me` },
              { value: "owe", label: `I owe` },
            ]}
          />
          <p className="px-1 text-t13 text-muted">
            {section === "owed" ? "Owed to me" : "I owe"}: <DirectionAmount p={section === "owed" ? t.owedToMeP : t.iOweP} direction={section === "owed" ? "owed_to_me" : "i_owe"} /> · {openBills.length} open{" "}
            {openBills.length === 1 ? "bill" : "bills"}
          </p>
          <section className="rounded-[22px] surface px-4">
            {openBills.length === 0 ? (
              <p className="py-6 text-center text-t13 text-muted">{section === "owed" ? "Nobody owes you anything right now." : "You don't owe anyone right now."}</p>
            ) : (
              <ul>
                {openBills.map((e) => (
                  <BillRow key={e.key} bill={e} onOpen={() => setOpenBill(e.key)} />
                ))}
              </ul>
            )}
          </section>
          {settledBills.length > 0 && (
            <section className="rounded-[22px] surface px-4">
              <button type="button" aria-expanded={showSettledBills} onClick={() => setShowSettledBills((v) => !v)} className="flex min-h-[48px] w-full items-center justify-between text-t13 text-muted">
                Settled bills ({settledBills.length})<span aria-hidden="true">{showSettledBills ? "▴" : "▾"}</span>
              </button>
              {showSettledBills && (
                <ul className="opacity-70">
                  {settledBills.map((e) => (
                    <BillRow key={e.key} bill={e} onOpen={() => setOpenBill(e.key)} />
                  ))}
                </ul>
              )}
            </section>
          )}
          {data.recurring.length > 0 && (
            <Card title="Repeating bills">
              <ul>
                {data.recurring.map((r) => (
                  <li key={r.id} className="flex min-h-[48px] items-center justify-between gap-3 border-t border-border py-1.5 first:border-t-0">
                    <span className="min-w-0">
                      <span className="block truncate text-t14">{r.description}</span>
                      <span className="block text-t12 text-muted">
                        <MoneyText p={r.totalP} /> · every month on day {r.day}
                        {r.lastMonth ? ` · done for ${monthLabel(r.lastMonth)}` : ""}
                      </span>
                    </span>
                    {writesOn && (
                      <button type="button" onClick={() => window.confirm(`Stop repeating “${r.description}”? Bills already added stay.`) && void recurringOp({ op: "delete", id: r.id }, "Stopped repeating")} className="min-h-[40px] shrink-0 px-2 text-t13 text-bad">
                        Stop
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          </>
          )}
        </>
      ) : view === "people" ? (
        <>
          {same.map((c) => (
            <Card key={c.pairKey} className="border-flag/50">
              <p className="text-t14">
                Possible same person: <strong>{c.a.name}</strong> and <strong>{c.b.name}</strong>. Merged, net{" "}
                <MoneyText p={Math.abs(c.mergedNetP)} className={c.mergedNetP >= 0 ? "text-accent" : "text-bad"} /> {c.mergedNetP > 0 ? "owed to you" : c.mergedNetP < 0 ? "you owe" : "(square)"}.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {writesOn && (
                  <button type="button" onClick={() => setMerge(c)} className="min-h-[44px] rounded-[12px] bg-accent px-4 text-t14 font-semibold text-canvas active:scale-[0.97]">
                    Merge into {c.canonical}
                  </button>
                )}
                <button type="button" onClick={() => notSame(c)} className="min-h-[44px] rounded-[12px] border border-border px-4 text-t14 active:scale-[0.97]">
                  Not the same
                </button>
              </div>
            </Card>
          ))}
          {people.length === 0 && unnamed.rows.length === 0 && (
            <Card>
              <p className="text-t13 text-muted">No splits yet.</p>
            </Card>
          )}
          {activePeople.map((p) => (
            <PersonBalanceCard key={p.key} person={p} onOpen={() => setPersonKey(p.key)} onRemind={p.netP > 0 ? () => void remind(p) : undefined} remindedDays={reminded[p.key] ? diffDays(reminded[p.key] as ISODate, today) : null} />
          ))}
          {unnamed.rows.length > 0 && (
            <PersonBalanceCard
              person={{ key: "__unnamed", name: "Not named yet", theyOweMeP: unnamed.theyOweMeP, iOweThemP: unnamed.iOweThemP, netP: unnamed.theyOweMeP - unnamed.iOweThemP, rows: unnamed.rows }}
              onOpen={() => setPersonKey("__unnamed")}
            />
          )}
          {settledPeople.length > 0 && (
            <section className="rounded-[22px] surface px-4">
              <button type="button" aria-expanded={showSettledPeople} onClick={() => setShowSettledPeople((v) => !v)} className="flex min-h-[48px] w-full items-center justify-between text-t13 text-muted">
                Settled up ({settledPeople.length})<span aria-hidden="true">{showSettledPeople ? "▴" : "▾"}</span>
              </button>
              {showSettledPeople && (
                <ul className="pb-2">
                  {settledPeople.map((p) => (
                    <li key={p.key}>
                      <button type="button" onClick={() => setPersonKey(p.key)} className="flex min-h-[44px] w-full items-center justify-between border-t border-border text-left text-t14">
                        <span className="truncate">{p.name}</span>
                        <span className="text-t12 text-muted">settled ›</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      ) : view === "groups" ? (
        <GroupsView
          groups={data.groups}
          events={[...ev.owedToMe, ...ev.iOwe]}
          writesOn={writesOn}
          refresh={refresh}
          onOpenBill={(k) => setOpenBill(k)}
          onRecord={(title, rows, amountP) => setSettle({ title, rows: rows.map((r) => r.row), amountP })}
          onAddBill={(g) => setEditor({ group: g })}
        />
      ) : (
        <ActivityView rows={model.splits} />
      )}

      {(view === "events" || view === "people") && (
      <>
      <Card title="Aging · owed to me">
        <ul className="grid grid-cols-4 gap-2">
          {ages.buckets.map((b, i) => (
            <li key={b.id} className="rounded-[12px] bg-raised p-2 text-center">
              <p className="text-t11 text-muted">{b.id} d</p>
              <MoneyText p={b.p} className={cx("block text-t14 font-semibold", b.p === 0 ? "text-muted" : i === 0 ? "text-text" : i === 1 ? "text-flag" : "text-bad")} />
              <p className="text-t11 text-muted">{b.count} {b.count === 1 ? "share" : "shares"}</p>
            </li>
          ))}
        </ul>
        {ages.undated > 0 && <p className="mt-2 text-t12 text-muted">{ages.undated} {ages.undated === 1 ? "share" : "shares"} without a date not shown.</p>}
      </Card>

      <Card title="Recent paybacks">
        {model.paybacks.length === 0 ? (
          <p className="text-t13 text-muted">{model.incomeLayout ? "No paybacks recorded yet." : "Paybacks appear once the Income layout is recognised."}</p>
        ) : (
          <ul className="flex flex-col">
            {model.paybacks.slice(0, 8).map((p) => (
              <li key={p.row} className="flex items-center justify-between gap-3 border-t border-border py-2.5 first:border-t-0">
                <div className="min-w-0">
                  <p className="truncate text-t14">{p.from || p.note || "Payback"}</p>
                  <p className="truncate text-t12 text-muted">
                    {p.date ? shortDate(p.date) : "No date"}
                    {p.note && p.from ? ` · ${p.note}` : ""}
                  </p>
                </div>
                <MoneyText p={p.amountP} className="text-t14 text-good" />
              </li>
            ))}
          </ul>
        )}
      </Card>
      </>
      )}

      {bill && (
        <BillSheet
          bill={{ ...bill, rows: bill.rows.map((r) => syncOf(byRow.get(r.row) ?? r)) }}
          txn={billTxn}
          writesOn={writesOn}
          onClose={() => setOpenBill(null)}
          renderRow={(r) => <SplitRowItem key={r.row} row={r} {...rowProps} />}
          refresh={refresh}
          onSettle={(title, rows) => setSettle({ title, rows: rows.map((r) => r.row) })}
          onEdit={() => setEditor({ bill: bill.key })}
          splitGroups={data.groups}
          onGroup={async (groupId) => {
            const r = await groupOp(groupId ? { op: "assign", id: groupId, bill: bill.key } : { op: "unassign", bill: bill.key });
            if (r === "unlock") return "unlock";
            if (r.ok) await refresh();
            return r.ok ? "ok" : r.message;
          }}
        />
      )}
      {editor && (() => {
        const eb = editor.bill ? [...ev.owedToMe, ...ev.iOwe].find((e) => e.key === editor.bill) : undefined;
        const etxn = eb?.txnRow ? model.txns.find((t) => t.row === eb.txnRow) ?? null : null;
        return (
          <SplitEditor
            txn={etxn}
            existing={eb ? eb.rows.filter((r) => !r.writtenOff).map((r) => byRow.get(r.row) ?? r) : []}
            people={peopleList}
            userName={data.userName}
            today={istDate(now)}
            refresh={refresh}
            onClose={() => setEditor(null)}
            groupId={editor.group?.id}
            prefill={
              editor.recurring
                ? { title: `Repeating: ${editor.recurring.description}`, description: editor.recurring.description, totalP: editor.recurring.totalP, payer: editor.recurring.payer, split: editor.recurring.split }
                : editor.group && !eb
                  ? { title: `New bill in ${editor.group.name}`, split: editor.group.defaultSplit }
                  : editor.voice
                    ? {
                        title: "New split",
                        description: editor.voice.description,
                        totalP: editor.voice.totalP ?? undefined,
                        split: { method: "equal", members: [{ name: data.userName, me: true, value: "" }, ...editor.voice.people.map((name) => ({ name, value: "" }))] },
                      }
                    : undefined
            }
            onSaved={async ({ key }) => {
              const gid = editor.recurring?.groupId ?? (eb ? undefined : editor.group?.id);
              if (gid) await groupOp({ op: "assign", id: gid, bill: key });
              if (editor.recurring) await recurringOp({ op: "done", id: editor.recurring.id, month: monthKey(today) });
            }}
          />
        );
      })()}
      {personKey !== null && (() => {
        const pb =
          personKey === "__unnamed"
            ? { key: "__unnamed", name: "Not named yet", theyOweMeP: unnamed.theyOweMeP, iOweThemP: unnamed.iOweThemP, netP: unnamed.theyOweMeP - unnamed.iOweThemP, rows: unnamed.rows }
            : people.find((x) => x.key === personKey);
        if (!pb) return null;
        return (
          <PersonSheet
            person={pb}
            rows={pb.rows.map((r) => syncOf(byRow.get(r)!))}
            events={[...ev.owedToMe, ...ev.iOwe]}
            writesOn={writesOn && personKey !== "__unnamed"}
            onClose={() => setPersonKey(null)}
            onRecord={(title, rows) => setSettle({ title, rows: rows.map((r) => r.row), cur: curOf(personKey!) })}
            cur={curOf(personKey!)}
            fx={data.fx}
            onCurrency={writesOn && personKey !== "__unnamed" ? (c) => void setPersonCurrency(personKey!, c) : undefined}
            renderRow={(r) => <SplitRowItem key={r.row} row={r} {...rowProps} />}
            me={data.account && data.account.mode !== "unlinked" ? { name: data.account.name, upi: data.account.upi ?? null } : null}
            onSaved={refresh}
          />
        );
      })()}
      {settle && (
        <SettleSheet
          title={settle.title}
          rows={settle.rows.map((r) => byRow.get(r)).filter((r): r is SplitRow => !!r)}
          allRows={model.splits}
          refresh={refresh}
          onClose={() => setSettle(null)}
          initialAmountP={settle.amountP}
          cur={settle.cur}
          fx={data.fx}
        />
      )}
      {nameRow !== null && byRow.get(nameRow) && (
        <NameSheet
          row={byRow.get(nameRow)!}
          eventRows={eventOf(nameRow)?.rows ?? []}
          people={peopleList}
          allRows={model.splits}
          refresh={refresh}
          onClose={() => setNameRow(null)}
        />
      )}
      {payRow !== null && byRow.get(payRow.row) && (
        <PaymentSheet row={byRow.get(payRow.row)!} initialMode={payRow.mode} allRows={model.splits} refresh={refresh} onClose={() => setPayRow(null)} />
      )}
      {merge && (
        <MergeSheet
          from={merge.a.name}
          into={merge.canonical}
          rows={mergeRows(model.splits, merge.a.key)}
          allRows={model.splits}
          refresh={refresh}
          onClose={() => setMerge(null)}
        />
      )}
    </div>
  );
}

type RowProps = { writesOn: boolean; onName: (r: SplitRow) => void; onPay: (r: SplitRow) => void; onSwipePaid: (r: SplitRow) => void };

export function SplitRowItem({ row, writesOn, onName, onPay, onSwipePaid, showDirection }: { row: RowWithSync; showDirection?: boolean } & RowProps) {
  const settled = row.statusKey === "paid";
  return (
    <SwipeRow row={row.row} enabled={writesOn} onPay={() => onSwipePaid(row)} onName={() => onName(row)} className="border-t border-border">
    <div className={cx("flex items-center gap-3 py-3", settled && "opacity-70")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {row.unnamed ? (
            writesOn ? (
              <button type="button" onClick={() => onName(row)} className="min-h-[36px] rounded-[10px] border border-dashed border-flag px-3 text-t13 font-medium text-flag active:scale-[0.97]">
                + Add name
              </button>
            ) : (
              <Badge tone="flag">Needs a name</Badge>
            )
          ) : writesOn ? (
            <button type="button" onClick={() => onName(row)} className="min-h-[36px] truncate text-left text-t15 underline decoration-border decoration-dotted underline-offset-4">
              {row.name}
            </button>
          ) : (
            <span className="truncate text-t15">{row.name}</span>
          )}
          {row.writtenOff && <Badge>Written off</Badge>}
          {row.sync === "syncing" && <SyncChip />}
          {row.sync === "out_of_sync" && <Badge tone="flag">Out of sync</Badge>}
          {showDirection && <Badge tone={row.direction === "owed_to_me" ? "accent" : "bad"}>{row.direction === "owed_to_me" ? "Owes you" : "You owe"}</Badge>}
        </div>
        <p className="money mt-0.5 truncate text-t12 text-muted">
          {showDirection && row.description ? `${row.description} · ` : ""}Share <MoneyText p={row.shareP} /> · {row.direction === "owed_to_me" ? "received" : "paid"} <MoneyText p={row.settledP} />
        </p>
        {row.note && <p className="mt-0.5 truncate text-t12 text-muted">{row.note}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <DirectionAmount p={row.outstandingP} direction={row.direction} className="text-t15 font-semibold" />
        <StatusPill row={row} writesOn={writesOn} onPay={onPay} />
      </div>
    </div>
    </SwipeRow>
  );
}

function PersonBalanceCard({ person, onOpen, onRemind, remindedDays = null }: { person: PersonBalance; onOpen: () => void; onRemind?: () => void; remindedDays?: number | null }) {
  const label = person.netP > 0 ? "owes you" : person.netP < 0 ? "you owe" : "settled up";
  const both = person.theyOweMeP > 0 && person.iOweThemP > 0;
  return (
    <section data-person-card className="flex items-center rounded-[22px] surface">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center justify-between gap-3 p-4 text-left active:scale-[0.99]">
        <Avatar label={person.name} tint={person.key === "__unnamed" ? null : personTint(person.name)} round />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-t15 font-medium">{person.name}</span>
          <span className="mt-0.5 block text-t12 text-muted">
            {both ? (
              <>
                they owe <MoneyText p={person.theyOweMeP} /> · you owe <MoneyText p={person.iOweThemP} />
              </>
            ) : (
              `${person.rows.length} ${person.rows.length === 1 ? "share" : "shares"}`
            )}
            {remindedDays !== null && ` · reminded ${remindedDays === 0 ? "today" : remindedDays === 1 ? "yesterday" : `${remindedDays} days ago`}`}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <MoneyText p={Math.abs(person.netP)} className={cx("money-hero block text-t20", person.netP > 0 ? "text-accent" : person.netP < 0 ? "text-bad" : "text-muted")} />
          <span className="text-t12 text-muted">{label}</span>
        </span>
      </button>
      {onRemind && (
        <button type="button" onClick={onRemind} aria-label={`Remind ${person.name}`} className="mr-3 min-h-[40px] shrink-0 rounded-[10px] border border-accent/60 px-3 text-t13 font-medium text-accent active:scale-[0.97]">
          Remind
        </button>
      )}
    </section>
  );
}
