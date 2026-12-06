import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { BRAND } from "@/lib/brand";
import { WelcomeForm } from "@/components/account/WelcomeForm";
import { getEnv } from "@/lib/server/env";
import { resolveViewer } from "@/lib/server/viewer";

export const metadata: Metadata = { title: `${BRAND.name} · Welcome` };
export const dynamic = "force-dynamic";

export default async function WelcomePage() {
  const h = await headers();
  const v = await resolveViewer(new Request("https://local/", { headers: { cookie: h.get("cookie") ?? "" } }), getEnv()).catch(() => ({ kind: "anon" }) as const);
  if (v.kind === "anon") redirect("/signin");
  if (v.kind !== "needs_profile") redirect("/");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas px-4 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      <div className="w-full max-w-sm">
        <h1 className="text-t28 font-bold tracking-[-0.02em] text-text">Welcome</h1>
        <p className="mt-1 text-t15 text-muted">Set up your profile. Friends will see this name on bills you share.</p>
        <div className="surface mt-6 rounded-[20px] p-5">
          <WelcomeForm email={v.email} />
        </div>
      </div>
    </main>
  );
}
