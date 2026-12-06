/**
 * POST /api/onetime — app-only spend flags (the sheet is never written):
 *  - {ids: string[], undo: boolean}: flag transactions as one-time (or remove the flag), see lib/oneTime.ts;
 *  - {merchant: string, kind: "regular" | "family" | null}: tag every payment from a merchant (lib/spendTags.ts).
 * Owner (signed-in account linked to the sheet) → KV `bm:onetime` / `bm:merchanttags`; an app account → its own
 * user_state row (key "writeoffs" as {oneTime, merchants}; app accounts don't otherwise use it, so no migration),
 * protected by RLS.
 */
import { z } from "zod";
import { ONE_TIME_ID, updateOneTime } from "../oneTime";
import { MERCHANT_KINDS, updateMerchantTags, type MerchantTags } from "../spendTags";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { sharedRateLimit } from "./rateLimit";
import { getStore, type Store } from "./store";
import { isSheetOwner, resolveViewer, type Viewer, type ViewerResolver } from "./viewer";

const RowsBody = z.strictObject({ ids: z.array(z.string().max(200).regex(ONE_TIME_ID)).min(1).max(50), undo: z.boolean().default(false) });
const MerchantBody = z.strictObject({ merchant: z.string().trim().min(1).max(120).regex(/^[^\n\r]+$/), kind: z.enum(MERCHANT_KINDS).nullable() });
const Body = z.union([RowsBody, MerchantBody]);
const Tags = z.record(z.string().max(80), z.enum(MERCHANT_KINDS));
const AppValue = z.object({ oneTime: z.array(z.string().max(200)).max(2000).default([]), merchants: Tags.default({}) });
type AppFlags = z.infer<typeof AppValue>;

async function readApp(v: Extract<Viewer, { kind: "app" }>): Promise<AppFlags> {
  const { data } = await v.db.from("user_state").select("value").eq("key", "writeoffs").maybeSingle();
  const p = AppValue.safeParse(data?.value ?? {});
  return p.success ? p.data : { oneTime: [], merchants: {} };
}

export async function readOneTime(v: Viewer, store: Store): Promise<string[]> {
  if (v.kind === "sheet") return store.oneTime().catch(() => []);
  if (v.kind === "app") return (await readApp(v)).oneTime;
  return [];
}

export async function readMerchantTags(v: Viewer, store: Store): Promise<MerchantTags> {
  if (v.kind === "sheet") return store.merchantTags().then((t) => (Tags.safeParse(t).success ? t : {})).catch(() => ({}));
  if (v.kind === "app") return (await readApp(v)).merchants;
  return {};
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
  const body = p.data;
  const summary =
    "ids" in body
      ? `${body.undo ? "Unmarked" : "Marked"} ${body.ids.length} as one-time`
      : body.kind
        ? `Tagged a merchant as ${body.kind}`
        : "Cleared a merchant tag";
  const action = "ids" in body ? (body.undo ? "one_time_off" : "one_time_on") : body.kind ? "merchant_tag_on" : "merchant_tag_off";

  if (v.kind === "app") {
    const cur = await readApp(v);
    const next: AppFlags = "ids" in body ? { ...cur, oneTime: updateOneTime(cur.oneTime, body.ids, body.undo) } : { ...cur, merchants: updateMerchantTags(cur.merchants, body.merchant, body.kind) };
    const { error } = await v.db.from("user_state").upsert({ owner_id: v.userId, key: "writeoffs", value: next, updated_at: new Date().toISOString() });
    if (error) return errorJson(502, "save_failed", "Couldn't save. Try again.");
    await v.db.from("action_log").insert({ owner_id: v.userId, action, ok: true, summary, device: deviceOf(req) });
    return json({ ok: true, oneTime: next.oneTime, merchantTags: next.merchants });
  }
  let oneTime: string[] | undefined;
  let merchantTags: MerchantTags | undefined;
  try {
    if ("ids" in body) oneTime = await store.updateOneTime((cur) => updateOneTime(cur, body.ids, body.undo));
    else merchantTags = await store.updateMerchantTags((cur) => updateMerchantTags(cur, body.merchant, body.kind));
  } catch {
    return errorJson(503, "busy", "Another change is saving. Try again in a moment.");
  }
  await store.logAction({ action, ok: true, summary: `${summary} (app only; sheet unchanged)`, device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, ...(oneTime ? { oneTime } : {}), ...(merchantTags ? { merchantTags } : {}) });
}
