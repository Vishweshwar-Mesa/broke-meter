import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { BRAND } from "@/lib/brand";
import { SetupView } from "@/components/account/SetupView";
import { getEnv } from "@/lib/server/env";
import { resolveViewer } from "@/lib/server/viewer";

export const metadata: Metadata = { title: `${BRAND.name} · Your data` };
export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const h = await headers();
  const v = await resolveViewer(new Request("https://local/", { headers: { cookie: h.get("cookie") ?? "" } }), getEnv()).catch(() => ({ kind: "anon" }) as const);
  if (v.kind === "anon" || v.kind === "demo") redirect("/signin");
  if (v.kind === "needs_profile") redirect("/welcome");
  if (v.kind === "sheet") redirect("/"); // the owner's sheet is fed by Instinct
  return <SetupView name={v.profile.display_name} />;
}
