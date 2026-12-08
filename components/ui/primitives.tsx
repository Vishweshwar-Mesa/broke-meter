"use client";
/** Small reusable building blocks (spec §8 component list). Tokens only, no raw hexes. */
import { useEffect, useRef, type ReactNode } from "react";
import { G, prefersReducedMotion } from "@/components/motion/gsap";
import { presets } from "@/lib/motion";
import { categoryColorKey, categoryLabel } from "@/lib/categories";
import { displayCur, formatMoney } from "@/lib/money";
import { curInfo } from "@/lib/currency";
import type { SplitStatus } from "@/lib/model";

export function cx(...c: Array<string | false | null | undefined>): string {
  return c.filter(Boolean).join(" ");
}

/** Money with tabular numerals. `hero` renders the ₹ as a smaller muted prefix. */
export function MoneyText({ p, hero, signed, className }: { p: number; hero?: boolean; signed?: boolean; className?: string }) {
  const s = formatMoney(p, { signed });
  if (!hero) return <span className={cx("money", className)}>{s}</span>;
  const sym = curInfo(displayCur()).symbol.trim();
  const i = s.indexOf(sym);
  return (
    <span className={cx("money money-hero", className)} aria-label={s}>
      <span aria-hidden="true">
        {s.slice(0, i)}
        <span className="mr-0.5 align-[0.35em] text-[0.5em] font-medium text-muted">{sym}</span>
        {s.slice(i + sym.length).trim()}
      </span>
    </span>
  );
}

export function Card({ children, className, title, action, dashed, reveal }: { children: ReactNode; className?: string; title?: string; action?: ReactNode; dashed?: boolean; reveal?: boolean }) {
  return (
    <section data-reveal-card={reveal || undefined} className={cx("rounded-[24px] p-4", dashed ? "border border-dashed border-border bg-card" : "surface", className)}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="label">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function KpiCard({ label, children, sub, tone = "default" }: { label: string; children: ReactNode; sub?: ReactNode; tone?: "default" | "accent" | "bad" | "muted" }) {
  return (
    <div data-kpi className="rounded-[22px] surface p-4">
      <p className="text-t12 text-muted">{label}</p>
      <p className={cx("money-hero mt-1 text-t22 font-semibold leading-tight", tone === "accent" && "text-accent", tone === "bad" && "text-bad", tone === "muted" && "text-muted")}>{children}</p>
      {sub && <p className="mt-1 truncate text-t12 text-muted">{sub}</p>}
    </div>
  );
}

export function CategoryDot({ category, size = 10 }: { category: string; size?: number }) {
  const key = categoryColorKey(category);
  return (
    <span
      aria-hidden="true"
      className={cx("inline-block shrink-0 rounded-full", !key && "hatch")}
      style={{ width: size, height: size, background: key ? `var(--cat-${key})` : undefined }}
    />
  );
}

/** Rounded initial tile, tinted by a colour token (a category, or a person's hashed colour). */
const PERSON_TINTS = ["food-delivery", "travel", "shopping", "entertainment", "health", "personal-care", "groceries", "dining-out"];
export function personTint(name: string): string {
  let h = 0;
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PERSON_TINTS[h % PERSON_TINTS.length]!;
}
export function Avatar({ label, tint, size = 40, round }: { label: string; tint: string | null; size?: number; round?: boolean }) {
  const letter = (label.replace(/[^\p{L}\p{N}]/gu, "")[0] ?? "•").toUpperCase();
  const c = tint ? `var(--cat-${tint})` : "var(--muted)";
  return (
    <span
      aria-hidden="true"
      className={cx("font-display inline-flex shrink-0 items-center justify-center font-bold", round ? "rounded-full" : "rounded-[14px]")}
      style={{ width: size, height: size, fontSize: size * 0.42, color: c, background: `color-mix(in srgb, ${c} 16%, transparent)` }}
    >
      {letter}
    </span>
  );
}

export function CategoryChip({ category, active, onClick }: { category: string; active?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-[12px] border px-3 text-t13",
        active ? "border-accent bg-accent/15 text-text" : "border-border bg-card text-muted",
      )}
    >
      <CategoryDot category={category} size={8} />
      {categoryLabel(category)}
    </button>
  );
}

export function Chip({ children, active, onClick }: { children: ReactNode; active?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx("inline-flex min-h-[44px] shrink-0 items-center rounded-[12px] border px-3 text-t13", active ? "border-accent bg-accent/15 text-text" : "border-border bg-card text-muted")}
    >
      {children}
    </button>
  );
}

type BadgeTone = "flag" | "muted" | "accent" | "bad";
export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: BadgeTone }) {
  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-t11 font-medium leading-4",
        tone === "flag" && "border-flag/50 text-flag",
        tone === "muted" && "border-border text-muted",
        tone === "accent" && "border-accent/50 text-accent",
        tone === "bad" && "border-bad/50 text-bad",
      )}
    >
      {children}
    </span>
  );
}

const STATUS_LABEL: Record<SplitStatus, string> = { pending: "Pending", "partially paid": "Partially paid", paid: "Paid" };

export function statusText(key: SplitStatus | null, label: string): string {
  return key ? STATUS_LABEL[key] : label || "Unknown";
}

/** Read-only status (also used by StatusPill when writes are off). */
export function StatusBadge({ status, label }: { status: SplitStatus | null; label: string }) {
  const text = statusText(status, label);
  return (
    <span aria-label={`Status: ${text.toLowerCase()}`} className={statusClasses(status)}>
      {status === "paid" && <Check />}
      {text}
    </span>
  );
}

export function statusClasses(status: SplitStatus | null): string {
  return cx(
    "inline-flex min-h-[32px] items-center gap-1 rounded-full border px-3 text-t12 font-medium whitespace-nowrap",
    status === "paid" && "border-accent/60 bg-accent/15 text-accent",
    status === "partially paid" && "border-flag/60 bg-flag/10 text-flag",
    (status === "pending" || status === null) && "border-border text-muted",
  );
}

export function Check({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className={className}>
      <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Neutral chip shown while Instinct mirrors an owed-to-me edit (rule 13). */
export function SyncChip() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!ref.current || prefersReducedMotion()) return;
    const tween = presets.syncPulse(G, ref.current) as { kill: () => void };
    return () => tween.kill();
  }, []);
  return (
    <span ref={ref} className="inline-flex items-center gap-1 rounded-full bg-raised px-2 py-0.5 text-t11 text-muted" title="Instinct will mirror this within ~30 minutes">
      <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-muted" />
      Syncing
    </span>
  );
}

/** Amount coloured by direction: owed to me = accent, I owe = coral. */
export function DirectionAmount({ p, direction, className }: { p: number; direction: "owed_to_me" | "i_owe"; className?: string }) {
  return <MoneyText p={p} className={cx(direction === "owed_to_me" ? "text-accent" : "text-bad", className)} />;
}

export function SegmentedControl<T extends string>({ options, value, onChange, label }: { options: Array<{ value: T; label: string }>; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="surface grid rounded-full p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx("min-h-[40px] rounded-full px-2 text-t13 font-semibold transition-all active:scale-[0.97]", value === o.value ? "bg-text text-canvas shadow-[0_6px_16px_-8px_rgb(0_0_0/0.5)]" : "text-muted")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx("relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50", checked ? "border-accent bg-accent" : "border-border bg-raised")}
    >
      <span className={cx("inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform", checked ? "translate-x-6" : "translate-x-1")} />
    </button>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx("skeleton rounded-[12px]", className)} />;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-t13 text-muted">{children}</p>;
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Card>
      <p role="alert" className="text-t15 text-text">
        {message}
      </p>
      <button type="button" onClick={onRetry} className="mt-3 min-h-[44px] rounded-[12px] bg-accent px-4 text-t15 font-semibold text-canvas active:scale-[0.97]">
        Retry
      </button>
    </Card>
  );
}

export function Banner({ tone, children }: { tone: "muted" | "flag"; children: ReactNode }) {
  return (
    <div role="status" className={cx("rounded-[12px] border px-3 py-2 text-t13", tone === "flag" ? "border-flag/50 bg-flag/10 text-flag" : "border-border bg-card text-muted")}>
      {children}
    </div>
  );
}

export function IconButton({ label, onClick, children, badge, dot }: { label: string; onClick: () => void; children: ReactNode; badge?: number; dot?: boolean }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="relative inline-flex h-11 w-11 items-center justify-center rounded-full text-muted hover:text-text active:scale-[0.97]">
      {children}
      {!!badge && (
        <span className="money absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-flag px-1 text-center text-t11 font-semibold leading-[18px] text-canvas">{badge > 99 ? "99+" : badge}</span>
      )}
      {dot && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-accent" />}
    </button>
  );
}

export function PrimaryButton({ children, onClick, disabled, type = "button", tone = "accent" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: "button" | "submit"; tone?: "accent" | "neutral" }) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "min-h-[48px] w-full rounded-[12px] px-4 text-t15 font-semibold transition-transform active:scale-[0.97] disabled:opacity-50",
        tone === "accent" ? "bg-accent text-canvas" : "border border-border bg-card text-text",
      )}
    >
      {children}
    </button>
  );
}
