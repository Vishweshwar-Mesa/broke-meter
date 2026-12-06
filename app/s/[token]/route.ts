/** Opening a view-only share link: check it, remember it on this device (HttpOnly cookie), go to the dashboard. */
import { getEnv } from "@/lib/server/env";
import { NO_STORE } from "@/lib/server/http";
import { shareCookie, verifyShare } from "@/lib/server/share";
import { getStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const env = getEnv();
  const { token } = await ctx.params;
  const revokedAt = await getStore(env).shareRevokedAt().catch(() => Number.MAX_SAFE_INTEGER);
  const until = await verifyShare(token, env.sessionSecret, revokedAt);
  const origin = new URL(req.url).origin;
  if (!until) {
    return new Response("This view-only link has expired or was switched off. Ask for a new one.", { status: 410, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8", "Referrer-Policy": "no-referrer" } });
  }
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: `${origin}/`, "Set-Cookie": shareCookie(token, until, env.production), "Referrer-Policy": "no-referrer" } });
}
