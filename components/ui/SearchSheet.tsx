"use client";
/** Header search: type what you're looking for (a feature, a merchant, a person) and jump straight there. */
import { useEffect, useMemo, useRef, useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { searchFeatures, FEATURES, type Audience, type FeatureAction } from "@/lib/featureSearch";
import type { Model } from "@/lib/model";

const SUGGEST = ["splits", "budget", "balances", "add", "upload", "request"];

export function SearchSheet({ open, onClose, audience, model, onAction }: { open: boolean; onClose: () => void; audience: Audience; model: Model | null; onAction: (a: FeatureAction) => void }) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setQ("");
    const t = setTimeout(() => input.current?.focus(), 250); // after the sheet slides in
    return () => clearTimeout(t);
  }, [open]);
  const hits = useMemo(() => searchFeatures(q, audience, model), [q, audience, model]);
  const suggestions = useMemo(() => FEATURES.filter((f) => SUGGEST.includes(f.id) && (!f.only || f.only.includes(audience))), [audience]);
  const list = q.trim() ? hits : suggestions.map((f) => ({ id: f.id, title: f.title, where: f.where, action: f.action }));
  const pick = (a: FeatureAction) => {
    onClose();
    onAction(a);
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="Search">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (list[0]) pick(list[0].action);
        }}
      >
        <input
          ref={input}
          type="search"
          enterKeyHint="go"
          aria-label="Search features, merchants or people"
          placeholder="Try “split a bill”, “dark mode” or “Swiggy”"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-12 w-full rounded-[12px] border border-border bg-card px-4 text-t16 outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-accent"
        />
      </form>
      {!q.trim() && <p className="mt-3 text-t12 text-muted">Popular</p>}
      <ul className="mt-1 flex flex-col" role="list">
        {list.map((h) => (
          <li key={h.id}>
            <button type="button" onClick={() => pick(h.action)} className="flex min-h-[52px] w-full items-center justify-between gap-3 border-b border-border py-2 text-left active:bg-raised">
              <span className="min-w-0">
                <span className="block truncate text-t15">{h.title}</span>
                <span className="block text-t12 text-muted">{h.where}</span>
              </span>
              <span aria-hidden="true" className="text-muted">
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
      {q.trim() && list.length === 0 && (
        <div className="mt-3 text-t14 text-muted">
          <p>Nothing found for “{q.trim()}”.</p>
          {audience !== "demo" && (
            <button type="button" onClick={() => pick({ kind: "feedback", type: "request" })} className="mt-2 min-h-[44px] text-accent">
              Can&apos;t find it? Request it as a feature ›
            </button>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
