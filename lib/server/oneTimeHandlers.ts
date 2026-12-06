/**
 * POST /api/onetime {ids: string[], undo: boolean} — flag transactions as one-time (or remove the flag).
 * App only: the sheet is never written. Owner (signed-in account linked to the sheet) → KV `bm:onetime`;
 * an app account → its own user_state row (key "writeoffs", which app accounts don't otherwise use, so no new
 * database migration is needed), protected by RLS.
 */
import { z } from "zod";
import { ONE_TIME_ID, updateOneTime } from "../oneTime";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { sharedRateLimit } from "./rateLimit";
import { getStore, type Store } from "./store";
import { isSheetOwner, resolveViewer, type Viewer, type ViewerResolver } from "./viewer";

const Body = z.strictObject({ ids: z.array(z.string().max(200).regex(ONE_TIME_ID)).min(1).max(50), undo: z.boolean().default(false) });
const AppValue = z.object({ oneTime: z.array(z.string().max(200)).max(2000) });

export async function readOneTime(v: Viewer, store: Store): Promise<string[]> {
  if (v.kind === "sheet") return store.oneTime().catch(() => []);
  if (v.kind === "app") {
    const { data } = await v.db.from("user_state").select("value").eq("key", "writeoffs").maybeSingle();
    const p = AppValue.safeParse(data?.value);
    return p.success ? p.data.oneTime : [];
  }
  return [];
}

export async function handleOneTime(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer, store: Store = getStore(env)): Promise<Response> {
  const v = await resolve(req, env).catch(() => ({ kind: "anon" }) as const);
  const owner = v.kind === "sheet" && isSheetOwner(v) && !v.shared;
  if (!owner && v.kind !== "app") return errorJson(401, "unauthorized", "Sign in to mark one-time spends.");
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = await sharedRateLimit(`onetime:${v.kind === "app" ? v.userId : "owner"}`, 60, 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Slow down a little.");
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return errorJson(400, "invalid", "That transaction couldn't be marked.");
  if (v.kind === "app") {
    const next = updateOneTime(await readOneTime(v, store), p.data.ids, p.data.undo);
    const { error } = await v.db.from("user_state").upsert({ owner_id: v.userId, key: "writeoffs", value: { oneTime: next }, updated_at: new Date().toISOString() });
    if (error) return errorJson(502, "save_failed", "Couldn't save. Try again.");
    await v.db.from("action_log").insert({ owner_id: v.userId, action: p.data.undo ? "one_time_off" : "one_time_on", ok: true, summary: `${p.data.undo ? "Unmarked" : "Marked"} ${p.data.ids.length} as one-time`, device: deviceOf(req) });
    return json({ ok: true, oneTime: next });
  }
  let next: string[];
  try {
    next = await store.updateOneTime((cur) => updateOneTime(cur, p.data.ids, p.data.undo));
  } catch {
    return errorJson(503, "busy", "Another change is saving. Try again in a moment.");
  }
  await store.logAction({ action: p.data.undo ? "one_time_off" : "one_time_on", ok: true, summary: `${p.data.undo ? "Unmarked" : "Marked"} ${p.data.ids.length} as one-time (app only; sheet unchanged)`, device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, oneTime: next });
}
