import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = { title: `${BRAND.name} · Sign in` };

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6">
        <h1 className="text-xl font-semibold text-text">{BRAND.name}</h1>
        <p className="mt-1 text-t13 text-muted">{BRAND.tagline}</p>
        <LoginForm />
      </div>
    </main>
  );
}
