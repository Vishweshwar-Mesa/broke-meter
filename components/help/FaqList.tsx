"use client";
/** FAQ list with its own search; opens the question named in the URL hash (from the header search). */
import { useEffect, useMemo, useState } from "react";
import { FAQS } from "@/lib/help";

export function FaqList() {
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id && FAQS.some((f) => f.id === id)) {
      setOpenId(id);
      setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 50);
    }
  }, []);
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? FAQS.filter((f) => words.every((w) => `${f.q} ${f.a.join(" ")} ${f.tags}`.toLowerCase().includes(w))) : FAQS;
  }, [q]);
  return (
    <>
      <input
        type="search"
        aria-label="Search the FAQs"
        placeholder="Search questions"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="mt-4 h-12 w-full rounded-[12px] border border-border bg-card px-4 text-t15 outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-accent"
      />
      <div className="mt-3 flex flex-col gap-2">
        {list.map((f) => (
          <details key={f.id} id={f.id} open={openId === f.id || undefined} className="surface scroll-mt-4 rounded-[16px] px-4 py-1">
            <summary className="flex min-h-[48px] cursor-pointer items-center text-t15 font-semibold">{f.q}</summary>
            <div className="pb-3 text-t14 text-muted">
              {f.a.map((p, i) => (
                <p key={i} className={i ? "mt-2" : ""}>
                  {p}
                </p>
              ))}
            </div>
          </details>
        ))}
        {list.length === 0 && <p className="text-t14 text-muted">No question matches “{q}”. Use Report a problem or Request a feature in the menu to ask us.</p>}
      </div>
    </>
  );
}
