"use client";
/** Insights: Categories, Trends and Subscriptions in one tab, switched with a segmented control. */
import { SegmentedControl } from "@/components/ui/primitives";
import type { Period } from "@/lib/aggregations";
import type { ISODate } from "@/lib/dates";
import type { Model } from "@/lib/model";
import { CategoriesView } from "./CategoriesView";
import { SubsView } from "./SubsView";
import { TrendsView } from "./TrendsView";

export type InsightsSub = "categories" | "trends" | "subs";

export function InsightsView({ model, period, today, sub, onSub }: { model: Model; period: Period; today: ISODate; sub: InsightsSub; onSub: (s: InsightsSub) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label="Insights"
        value={sub}
        onChange={onSub}
        options={[
          { value: "categories", label: "Categories" },
          { value: "trends", label: "Trends" },
          { value: "subs", label: "Subscriptions" },
        ]}
      />
      {sub === "categories" && <CategoriesView model={model} period={period} today={today} />}
      {sub === "trends" && <TrendsView model={model} period={period} today={today} />}
      {sub === "subs" && <SubsView model={model} today={today} />}
    </div>
  );
}
