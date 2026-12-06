import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { CAPABILITIES } from "@/lib/help";

export const metadata: Metadata = { title: `${BRAND.name} · What it can do` };

export default function FeaturesPage() {
  return (
    <main className="mx-auto max-w-xl bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+32px)] text-t15 leading-relaxed" style={{ paddingTop: "calc(env(safe-area-inset-top) + 20px)" }}>
      <Link href="/" className="flex min-h-[44px] items-center text-t14 text-accent">
        ‹ Back
      </Link>
      <h1 className="mt-1 text-t28 font-bold tracking-[-0.02em]">What {BRAND.name} can do</h1>
      <p className="mt-1 text-t14 text-muted">Everything in one place. Tip: the search button at the top of the app finds any of these by name.</p>
      <div className="mt-4 flex flex-col gap-3">
        {CAPABILITIES.map((c) => (
          <section key={c.title} className="surface rounded-[20px] p-4">
            <h2 className="text-t17 font-semibold">{c.title}</h2>
            <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-t14 text-muted marker:text-accent">
              {c.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-5 text-t14 text-muted">
        Missing something? <Link href="/?menu=request" className="text-accent">Request a feature</Link>. Questions? See the <Link href="/faq" className="text-accent">FAQs</Link>.
      </p>
    </main>
  );
}
