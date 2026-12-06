"use client";
/**
 * "To review" (was Flags, spec §7.6), shown in the bell's inbox next to Alerts: big spends worth a look,
 * items that need a decision, and data that looks wrong. Syncing is informational, not an item.
 */
import { MoneyText } from "@/components/ui/primitives";
import type { flags as flagsFn } from "@/lib/aggregations";
import { shortDate } from "@/lib/dates";

type Flags = ReturnType<typeof flagsFn>;

export function FlagsList({ flags, sheetMode = true, onOpen }: { flags: Flags; sheetMode?: boolean; onOpen?: (tab: "Transactions" | "Splits", row: number) => void }) {
  // Owner (sheet): row numbers point into the sheet. Other accounts: no row numbers, just open the item.
  const where = (tab: string, row?: number) => (sheetMode ? `${tab}${row ? ` row ${row}` : ""}` : tab === "Splits" ? "Splits" : "Transaction");
  const go = (tab: string, row?: number) => (onOpen && row && (tab === "Transactions" || tab === "Splits") ? () => onOpen(tab, row) : undefined);
  return (
    <div>
      <p className="mb-3 text-t13 text-muted">Things in your data worth a look. Tap one to open it. Nothing here changes your totals until you fix it.</p>
      <Section title={`Needs a decision (${flags.needsReview.length})`}>
        {flags.needsReview.map((r) => (
          <Item key={`${r.kind}-${r.tab}-${r.row}`} onClick={go(r.tab, r.row)} left={r.label} sub={where(r.tab, r.row)} right={<MoneyText p={r.atStakeP} />} />
        ))}
      </Section>
      <Section title={`Looks wrong in the data (${flags.dataQuality.length})`}>
        {flags.dataQuality.map((d, i) => (
          <Item key={i} onClick={go(d.tab, d.row)} left={d.message} sub={where(d.tab, d.row)} right={d.amountP ? <MoneyText p={d.amountP} /> : null} amber />
        ))}
      </Section>
      <Section title={`Big spends over ₹2,000 (${flags.notable.length})`}>
        {flags.notable.map((n) => (
          <Item key={n.row} onClick={go("Transactions", n.row)} left={`${n.merchant || "Transaction"} · ${n.date ? shortDate(n.date) : "no date"}`} right={<><MoneyText p={n.amountP} />{n.isSplit && <span className="block text-t11 text-muted">mine <MoneyText p={n.mineP} /></span>}</>} />
        ))}
      </Section>
      {flags.syncing.length > 0 && (
        <p className="mt-4 text-t13 text-muted">
          {flags.syncing.length} recovery update{flags.syncing.length === 1 ? " is" : "s are"} syncing. Instinct will mirror {flags.syncing.length === 1 ? "it" : "them"} within ~30 minutes.
        </p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const empty = Array.isArray(children) && children.length === 0;
  return (
    <section className="mt-4 first:mt-0">
      <h3 className="mb-1 label">{title}</h3>
      {empty ? <p className="py-2 text-t13 text-muted">Nothing here.</p> : <ul>{children}</ul>}
    </section>
  );
}

function Item({ left, sub, right, amber, onClick }: { left: string; sub?: string; right: React.ReactNode; amber?: boolean; onClick?: () => void }) {
  const Inner = onClick ? "button" : "div";
  return (
    <li className="border-t border-border first:border-t-0">
      <Inner {...(onClick ? { type: "button" as const, onClick } : {})} className="flex min-h-[48px] w-full items-start justify-between gap-3 py-2.5 text-left">
      <div className="min-w-0">
        <p className="text-t14">
          {amber && <span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 rounded-full bg-flag" />}
          {left}
        </p>
        {sub && <p className="text-t12 text-muted">{sub}</p>}
      </div>
      <div className="money flex shrink-0 items-start gap-1.5 text-right text-t14">
        <div>{right}</div>
        {onClick && <span aria-hidden="true" className="text-muted">›</span>}
      </div>
      </Inner>
    </li>
  );
}
