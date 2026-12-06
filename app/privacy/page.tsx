import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `${BRAND.name} · Privacy` };

/** Privacy notice (DPDP Act 2023 / Rules 2025): what we collect, why, where, for how long, your rights. Version 2026-11-17. */
export default function PrivacyPage() {
  const h = "mt-6 text-t17 font-semibold";
  return (
    <main className="mx-auto max-w-xl bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+32px)] text-t15 leading-relaxed" style={{ paddingTop: "calc(env(safe-area-inset-top) + 20px)" }}>
      <Link href="/" className="text-t14 text-accent">
        ‹ Back
      </Link>
      <h1 className="mt-3 text-t28 font-bold tracking-[-0.02em]">Privacy</h1>
      <p className="mt-1 text-t13 text-muted">Version 17 Nov 2026</p>
      <p className="mt-4">Broke Meter helps you see what you spend and who owes whom. This page says what we keep, why, and how to get it back or delete it.</p>

      <h2 className={h}>What we keep</h2>
      <ul className="mt-2 list-disc pl-5 text-muted">
        <li>Your email address (to sign you in) and the name and optional username you choose.</li>
        <li>The expenses, income, splits and budgets you add or import, and your category rules.</li>
        <li>If you connect a Google Sheet: its link and read key. The key is encrypted and never shown again.</li>
        <li>A log of changes you make in the app (time, what changed, device type such as &quot;iPhone · Safari&quot;). No IP addresses are stored with it.</li>
        <li>Feedback you send us.</li>
      </ul>

      <h2 className={h}>What we don&apos;t do</h2>
      <ul className="mt-2 list-disc pl-5 text-muted">
        <li>We never ask for bank passwords or connect to your bank.</li>
        <li>Statement files (PDF, CSV, Excel) and their passwords are read on your device. Only the expense lines you approve are sent.</li>
        <li>We don&apos;t sell or share your data, and there are no ads or trackers.</li>
      </ul>

      <h2 className={h}>Why</h2>
      <p className="mt-2 text-muted">Only to show you your spending, splits, budgets and reminders, and to keep the service secure (for example, limits on sign-in attempts).</p>

      <h2 className={h}>Where</h2>
      <p className="mt-2 text-muted">Your data is stored with Supabase in Mumbai, India. The app runs on Vercel. Sign-in emails are sent through Gmail.</p>

      <h2 className={h}>How long</h2>
      <p className="mt-2 text-muted">Until you delete your account. Deleting removes your sign-in and every row you own straight away.</p>

      <h2 className={h}>Your choices</h2>
      <ul className="mt-2 list-disc pl-5 text-muted">
        <li>Download everything: Settings → Account → Export my data.</li>
        <li>Delete your account and data: Settings → Account → Delete my account. This also withdraws your consent.</li>
        <li>Questions or complaints: Settings → Send feedback. We reply within 7 days.</li>
      </ul>
    </main>
  );
}
