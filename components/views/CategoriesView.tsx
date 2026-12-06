"use client";
/** Categories (owner: "food page should be categories with a dropdown"): pick a category; see total, like-for-like change, subcategories, brands, platforms and weekly trend. */
import { useEffect, useMemo, useRef, useState } from "react";
import { BarList } from "@/components/charts/BarList";
import { WeeklyChart } from "@/components/charts/LazyCharts";
import { HeroMoney } from "@/components/motion/CountUp";
import { useIntro } from "@/components/motion/gsap";
import { Card, CategoryDot, KpiCard, MoneyText, cx } from "@/components/ui/primitives";
import { ALL_FOOD, categoryOptions, categoryView, type Period } from "@/lib/aggregations";
import type { ISODate } from "@/lib/dates";
import type { Model } from "@/lib/model";
import { formatMoney } from "@/lib/money";
import { categoryColorKey } from "@/lib/categories";
import { presets } from "@/lib/motion";

const KEY = "bm.category";

export function CategoriesView({ model, period, today }: { model: Model; period: Period; today: ISODate }) {
  const options = useMemo(() => categoryOptions(model, period), [model, period]);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    try {
      setPicked(localStorage.getItem(KEY));
    } catch {
      /* storage unavailable */
    }
  }, []);
  const category = options.find((o) => o.id === picked)?.id ?? options.find((o) => o.id === ALL_FOOD)?.id ?? options[0]?.id ?? null;
  const v = useMemo(() => (category ? categoryView(model, category, period, today) : null), [model, category, period, today]);
  const root = useRef<HTMLDivElement>(null);
  useIntro(root, !!v, ["ScrollTrigger"], (g, el) => {
    presets.barsGrow(g, el);
    presets.revealOnScroll(g, el);
  });

  const choose = (id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* storage unavailable */
    }
  };

  if (!category || !v) {
    return (
      <Card title="Categories">
        <p className="text-t13 text-muted">No spending in {period.label}.</p>
      </Card>
    );
  }
  const up = v.deltaPct !== null && v.deltaPct > 0;
  return (
    <div ref={root} className="flex flex-col gap-3" data-view="food">
      {/* Categories as a swipeable row of chips (owner, 7 Dec: no dropdowns), the chosen one in its colour. */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]" data-no-pull role="tablist" aria-label="Category">
        {options.map((o) => {
          const key = categoryColorKey(o.id === ALL_FOOD ? "food & delivery" : o.id);
          const on = o.id === category;
          return (
            <button
              key={o.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => choose(o.id)}
              className={cx("flex min-h-[44px] shrink-0 items-center gap-2 rounded-full border px-3.5 text-t13 font-semibold transition-colors", on ? "border-transparent text-[#0b0b10]" : "border-border text-muted")}
              style={on && key ? { background: `var(--cat-${key})` } : undefined}
            >
              {!on && <CategoryDot category={o.id === ALL_FOOD ? "food & delivery" : o.id} />}
              <span className="first-letter:uppercase">{o.label}</span>
              <span className={cx("money font-medium", on ? "opacity-70" : "opacity-60")}>{formatMoney(o.p)}</span>
            </button>
          );
        })}
      </div>
      <section className="hero-glow rounded-[24px] p-5">
        <p className="label">
          {v.label} · {period.label}
        </p>
        <HeroMoney p={v.totalP} className="mt-1 block text-t40 font-semibold leading-[44px]" />
        {v.prevP > 0 && v.deltaPct !== null && (
          <p className="mt-2 flex items-center gap-2 text-t13 text-muted">
            <span className={cx("money inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium", up ? "bg-bad/15 text-bad" : "bg-good/15 text-good")}>
              <span aria-hidden="true">{up ? "↑" : "↓"}</span>
              {Math.abs(v.deltaPct).toFixed(0)}%<span className="sr-only">{up ? "more" : "less"} than</span>
            </span>
            vs {v.previous.label} · <MoneyText p={v.prevP} />
          </p>
        )}
      </section>

      <div className="grid grid-cols-3 gap-3">
        <KpiCard label="Transactions">
          <span className="money">{v.count}</span>
        </KpiCard>
        <KpiCard label="Per week">
          <span className="money">{v.perWeek.toFixed(1)}</span>
        </KpiCard>
        <KpiCard label="Average">
          <MoneyText p={v.avgP} />
        </KpiCard>
      </div>

      {v.subcategories.length > 0 && (
        <Card title={category === ALL_FOOD ? "Delivery vs dining out" : "Subcategories"}>
          <BarList ariaLabel="Subcategories" items={v.subcategories.map((s) => ({ key: s.name, label: `${s.name} · ${s.count}`, value: s.p, display: formatMoney(s.p) }))} />
        </Card>
      )}

      <Card title="Brands">
        {v.brands.length === 0 ? (
          <p className="text-t13 text-muted">Nothing in this period.</p>
        ) : (
          <BarList
            ariaLabel="Brands"
            items={v.brands.slice(0, 15).map((b) => ({ key: b.name, label: `${b.name} · ${b.count}`, value: b.p, display: formatMoney(b.p), muted: b.name.includes("not recorded") }))}
          />
        )}
        {v.brands.length > 15 && <p className="mt-3 text-t12 text-muted">+{v.brands.length - 15} more brands</p>}
      </Card>

      {v.platforms.length > 0 && (
        <Card title="Delivery platforms">
          <BarList ariaLabel="Delivery platforms" items={v.platforms.map((p) => ({ key: p.name, label: `${p.name} · ${p.count}`, value: p.p, display: formatMoney(p.p) }))} />
        </Card>
      )}

      <Card title="Weekly trend" reveal>
        <WeeklyChart weeks={v.weekly} />
      </Card>
    </div>
  );
}
