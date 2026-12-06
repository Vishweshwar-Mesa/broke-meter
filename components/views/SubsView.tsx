"use client";
import { useMemo } from "react";
import { Badge, Card, MoneyText } from "@/components/ui/primitives";
import { dateLabel, type ISODate } from "@/lib/dates";
import type { Model } from "@/lib/model";
import { detectRecurring, knownSubscriptions, subscriptionTotals, type Subscription } from "@/lib/subscriptions";

export function SubsView({ model, today }: { model: Model; today: ISODate }) {
  const known = useMemo(() => knownSubscriptions(model.txns, today), [model, today]);
  const detected = useMemo(() => detectRecurring(model.txns, today), [model, today]);
  const totals = subscriptionTotals(known);
  return (
    <div className="flex flex-col gap-3" data-view="subs">
      <section className="grid grid-cols-2 gap-3">
        <div className="rounded-[22px] surface p-4">
          <p className="text-t12 text-muted">Per month</p>
          <MoneyText p={totals.monthlyP} className="mt-1 block text-t24 font-semibold" />
        </div>
        <div className="rounded-[22px] surface p-4">
          <p className="text-t12 text-muted">Per year</p>
          <MoneyText p={totals.annualP} className="mt-1 block text-t24 font-semibold" />
        </div>
      </section>
      {known.some((s) => s.family) && <p className="-mt-1 text-t12 text-muted">Family plans are listed but not included in these totals.</p>}
      <Card title="Subscriptions">
        {known.length === 0 ? <p className="text-t13 text-muted">No known subscriptions found yet.</p> : <SubList subs={known} today={today} />}
      </Card>
      <Card title="Detected, unconfirmed" dashed>
        {detected.length === 0 ? (
          <p className="text-t13 text-muted">No other recurring charges spotted.</p>
        ) : (
          <>
            <p className="mb-2 text-t12 text-muted">Same merchant, regular gaps, similar amounts. Informational only.</p>
            <SubList subs={detected} today={today} />
          </>
        )}
      </Card>
    </div>
  );
}

function SubList({ subs, today }: { subs: Subscription[]; today: ISODate }) {
  return (
    <ul className="flex flex-col">
      {subs.map((s) => (
        <li key={s.id} className="flex items-center justify-between gap-3 border-t border-border py-3 first:border-t-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-t15">{s.name}</span>
              {s.status === "due_soon" && <Badge tone="flag">Due soon</Badge>}
              {s.status === "overdue" && <Badge tone="bad">Overdue / missing</Badge>}
              {s.status === "active" && <Badge>Active</Badge>}
              {s.family && <Badge tone="accent">Family</Badge>}
            </div>
            <p className="mt-0.5 text-t12 text-muted">
              {s.cadence === "monthly" ? "Monthly" : "Yearly"} · last {dateLabel(s.lastDate, today)} <MoneyText p={s.lastP} />{s.feeP ? <> (incl. <MoneyText p={s.feeP} /> bank fee)</> : null} · next {dateLabel(s.nextDate, today)}{" "}
              {s.daysUntil === 0 ? "(today)" : s.daysUntil > 0 ? `(in ${s.daysUntil} day${s.daysUntil === 1 ? "" : "s"})` : `(${-s.daysUntil} day${s.daysUntil === -1 ? "" : "s"} ago)`}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <MoneyText p={s.monthlyP} className="text-t15 font-semibold" />
            <p className="text-t11 text-muted">/ month</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
