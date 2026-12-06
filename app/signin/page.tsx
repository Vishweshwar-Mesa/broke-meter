import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";
import { SignInForm } from "@/components/account/SignInForm";

export const metadata: Metadata = { title: `${BRAND.name} · Sign in` };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="w-full max-w-sm">
        <h1 className="text-t28 font-bold tracking-[-0.02em] text-text">{BRAND.name}</h1>
        <p className="mt-1 text-t15 text-muted">Track what you spend, split bills with friends, and see what&apos;s left.</p>
        <div className="surface mt-6 rounded-[20px] p-5">
          <SignInForm initialError={error === "link" ? "That sign-in link expired or was opened on another device. Use the code instead." : error === "google" ? "Google sign-in isn't available right now. Use email instead." : null} />
        </div>
        <a href="/demo" className="mt-4 flex min-h-[48px] items-center justify-center rounded-[12px] border border-border text-t15 font-medium text-text">
          See a demo first
        </a>
      </div>
    </main>
  );
}
