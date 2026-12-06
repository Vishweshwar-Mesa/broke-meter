import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { getEnv } from "@/lib/server/env";
import { accountsEnabled } from "@/lib/server/supabase";
import { resolveViewer } from "@/lib/server/viewer";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";

export default async function Home() {
  const env = getEnv();
  if (accountsEnabled(env)) {
    const h = await headers();
    const req = new Request("https://local/", { headers: { cookie: h.get("cookie") ?? "" } });
    const v = await resolveViewer(req, env).catch(() => ({ kind: "anon" }) as const);
    if (v.kind === "anon") redirect("/signin");
    if (v.kind === "needs_profile") redirect("/welcome");
  }
  return <AppShell />;
}
