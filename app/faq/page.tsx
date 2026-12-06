import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { FaqList } from "@/components/help/FaqList";

export const metadata: Metadata = { title: `${BRAND.name} · FAQs` };

export default function FaqPage() {
  return (
    <main className="mx-auto max-w-xl bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+32px)] text-t15 leading-relaxed" style={{ paddingTop: "calc(env(safe-area-inset-top) + 20px)" }}>
      <Link href="/" className="flex min-h-[44px] items-center text-t14 text-accent">
        ‹ Back
      </Link>
      <h1 className="mt-1 text-t28 font-bold tracking-[-0.02em]">FAQs</h1>
      <p className="mt-1 text-t14 text-muted">
        Quick answers. Also see <Link href="/features" className="text-accent">what {BRAND.name} can do</Link> and <Link href="/privacy" className="text-accent">Privacy</Link>.
      </p>
      <FaqList />
    </main>
  );
}
