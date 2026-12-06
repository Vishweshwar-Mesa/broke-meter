/**
 * Push routes (session + CSRF) and the notify check (NOTIFY_SECRET). The notify check only READS the
 * sheet: it never calls backend.write.
 */
import { z } from "zod";
import { pushTitle } from "../brand";
import { parseSheet } from "../model";
import { applyWriteOffs } from "../writeoffs";
import { applyOneTime } from "../oneTime";
import { applyMerchantTags } from "../spendTags";
import { evaluate, type NotifyPrefs } from "../notify";
import { getBackend, type Backend } from "./backend";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { broadcast, vapidConfigured, WebPushSender, type PushSender } from "./push";
import { clientKey, rateLimit } from "./rateLimit";
import { safeEqual } from "./session";
import { canViewSheet, isSheetOwner, requireOwner, resolveViewer, type ViewerResolver } from "./viewer";
import { getStore, PrefsSchema, PushSubscriptionSchema, type RecentItem, type Store } from "./store";

export type PushDeps = { env?: ServerEnv; backend?: Backend; store?: Store; sender?: PushSender; now?: () => Date; viewer?: ViewerResolver };

const deps = (d: PushDeps = {}) => {
  const env = d.env ?? getEnv();
  return {
    env,
    backend: d.backend ?? getBackend(env),
    store: d.store ?? getStore(env),
    sender: d.sender ?? new WebPushSender(env),
    now: d.now ?? (() => new Date()),
  };
};

const prefDefaults = (env: ServerEnv) => ({ quietStart: env.quietStart, quietEnd: env.quietEnd });

async function guard(req: Request, env: ServerEnv, mutating: boolean, resolve?: ViewerResolver): Promise<Response | null> {
  const denied = await requireOwner(req, env, resolve);
  if (denied) return denied;
  if (mutating && !sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  return null;
}

/** GET /api/push/config — public (view-only); changing anything below needs the passcode. */
export async function handlePushConfig(req: Request, d?: PushDeps): Promise<Response> {
  const { env, store } = deps(d);
  // Push and its history belong to the sheet owner; other accounts get push later (per-account subscriptions).
  const viewer = await (d?.viewer ?? resolveViewer)(req, env).catch(() => ({ kind: "anon" }) as const);
  if (!canViewSheet(viewer, env)) {
    return json({ ok: true, vapidPublicKey: null, configured: { vapid: false, storage: store.kv.kind }, prefs: { ...prefDefaults(env), enabled: {} }, recent: [], subscriptions: 0, authenticated: false, available: false });
  }
  const authenticated = !!env.sessionSecret && isSheetOwner(viewer); // passcode on this device, or the signed-in owner
  const [prefs, recent, subs] = await Promise.all([store.prefs(prefDefaults(env)), store.recent(), store.subscriptions()]);
  return json({
    ok: true,
    vapidPublicKey: env.vapidPublicKey || null, // public by design; private key never leaves the server
    configured: { vapid: vapidConfigured(env), storage: store.kv.kind },
    prefs,
    recent,
    subscriptions: subs.length,
    authenticated,
  });
}

/** POST /api/push/subscribe {subscription} */
export async function handleSubscribe(req: Request, d?: PushDeps): Promise<Response> {
  const { env, store, now } = deps(d);
  const g = await guard(req, env, true, d?.viewer);
  if (g) return g;
  const body = await req.json().catch(() => null);
  const parsed = z.strictObject({ subscription: PushSubscriptionSchema }).safeParse(body);
  if (!parsed.success) return errorJson(400, "invalid_subscription");
  const count = await store.addSubscription(parsed.data.subscription, now());
  await store.logAction({ action: "push_subscribe", ok: true, summary: "Turned on push notifications on a device", device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, subscriptions: count });
}

/** POST /api/push/unsubscribe {endpoint} */
export async function handleUnsubscribe(req: Request, d?: PushDeps): Promise<Response> {
  const { env, store } = deps(d);
  const g = await guard(req, env, true, d?.viewer);
  if (g) return g;
  const body = await req.json().catch(() => null);
  const parsed = z.strictObject({ endpoint: z.string().url().max(1000) }).safeParse(body);
  if (!parsed.success) return errorJson(400, "invalid_request");
  await store.removeSubscription(parsed.data.endpoint);
  await store.logAction({ action: "push_unsubscribe", ok: true, summary: "Turned off push notifications on a device", device: deviceOf(req) }).catch(() => {});
  return json({ ok: true });
}

/** POST /api/push/prefs {prefs} */
export async function handlePrefs(req: Request, d?: PushDeps): Promise<Response> {
  const { env, store } = deps(d);
  const g = await guard(req, env, true, d?.viewer);
  if (g) return g;
  const body = await req.json().catch(() => null);
  const parsed = z.strictObject({ prefs: PrefsSchema }).safeParse(body);
  if (!parsed.success) return errorJson(400, "invalid_prefs");
  const before = await store.prefs(prefDefaults(env));
  await store.savePrefs(parsed.data.prefs as unknown as NotifyPrefs);
  const after = parsed.data.prefs as unknown as NotifyPrefs;
  const diff = [
    ...Object.keys(after.enabled).filter((k) => (before.enabled as Record<string, boolean>)[k] !== (after.enabled as Record<string, boolean>)[k]).map((k) => `type ${k} ${(after.enabled as Record<string, boolean>)[k] ? "on" : "off"}`),
    ...(before.hideDetails !== after.hideDetails ? [`hide amounts ${after.hideDetails ? "on" : "off"}`] : []),
    ...(before.quietStart !== after.quietStart || before.quietEnd !== after.quietEnd ? [`quiet hours ${after.quietStart}–${after.quietEnd}`] : []),
  ];
  await store.logAction({ action: "notification_prefs", ok: true, summary: `Notification settings: ${diff.join(", ") || "saved (no change)"}`, device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, prefs: parsed.data.prefs });
}

/** POST /api/push/test — sends a test notification to every subscribed device. */
export async function handlePushTest(req: Request, d?: PushDeps): Promise<Response> {
  const { env, store, sender, now } = deps(d);
  const g = await guard(req, env, true, d?.viewer);
  if (g) return g;
  const rl = rateLimit(`push-test:${clientKey(req)}`, 5, 60_000, now().getTime());
  if (!rl.ok) return errorJson(429, "rate_limited", "Wait a moment before sending another test.");
  if (!vapidConfigured(env)) return errorJson(503, "push_not_configured", "Push keys (VAPID) aren't set on the server.");
  const subs = await store.subscriptions();
  if (!subs.length) return errorJson(409, "no_subscriptions", "Turn on push on this device first.");
  const payload = { title: pushTitle("Test notification"), body: "Push is working on this device.", url: "/", tag: "test" };
  const r = await broadcast(sender, subs, payload, (e) => store.removeSubscription(e));
  await store.addRecent([{ at: now().toISOString(), type: 0, title: payload.title, body: payload.body, url: payload.url }]);
  await store.logAction({ action: "push_test", ok: r.sent > 0, summary: `Sent a test notification (${r.sent} delivered)`, device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, ...r });
}

/**
 * POST /api/notify/check — called by the Apps Script trigger every 15 minutes with x-notify-secret.
 * Reads the sheet (read-only), evaluates events, sends new ones, records sent keys (60-day TTL).
 */
export async function handleNotifyCheck(req: Request, d?: PushDeps): Promise<Response> {
  const { env, backend, store, sender, now } = deps(d);
  if (!env.notifySecret) return errorJson(500, "not_configured");
  if (!safeEqual(req.headers.get("x-notify-secret") ?? "", env.notifySecret)) return errorJson(401, "unauthorized");
  const rl = rateLimit("notify-check", 20, 60_000, now().getTime());
  if (!rl.ok) return errorJson(429, "rate_limited");

  let data;
  try {
    data = await backend.read();
  } catch (e) {
    console.error(`notify check: read failed (${(e as { code?: string }).code ?? "error"})`);
    return errorJson(502, "upstream_read_failed");
  }
  // Same app-only flags as the dashboard, so budget alerts match what the Budget screen shows.
  const [oneTimeIds, merchantTags] = await Promise.all([store.oneTime().catch(() => [] as string[]), store.merchantTags().catch(() => ({}))]);
  const model = applyMerchantTags(applyOneTime(applyWriteOffs(parseSheet(data, { userName: env.userName }), new Set(await store.writeOffs())), new Set(oneTimeIds)), merchantTags);
  const at = now();
  const [prefs, ownEditRows] = await Promise.all([store.prefs(prefDefaults(env)), store.ownEditRows(at.getTime())]);
  // Ask the store only about the keys this run would produce.
  const budget = await store.budget().catch(() => null);
  const probe = evaluate({ model, now: at, prefs, sentKeys: new Set(), envWritesEnabled: env.writesEnabled, graceMinutes: env.mirrorGraceMinutes, ownEditRows, budget });
  const sentKeys = await store.sentAmong(probe.events.map((e) => e.key));
  const result = evaluate({ model, now: at, prefs, sentKeys, envWritesEnabled: env.writesEnabled, graceMinutes: env.mirrorGraceMinutes, ownEditRows, budget });

  if (result.held) return json({ ok: true, events: result.events.length, sent: 0, held: true });
  if (!result.messages.length) return json({ ok: true, events: 0, sent: 0, held: false });
  if (!vapidConfigured(env)) return json({ ok: true, events: result.events.length, sent: 0, reason: "push_not_configured" });
  const subs = await store.subscriptions();
  if (!subs.length) return json({ ok: true, events: result.events.length, sent: 0, reason: "no_subscriptions" });

  let sent = 0, dropped = 0;
  let live = subs;
  const recent: RecentItem[] = [];
  for (const m of result.messages) {
    const r = await broadcast(sender, live, { title: m.title, body: m.body, url: m.url, tag: m.tag }, async (endpoint) => {
      await store.removeSubscription(endpoint);
      live = live.filter((s) => s.endpoint !== endpoint);
    });
    sent += r.sent;
    dropped += r.dropped;
    recent.push({ at: at.toISOString(), type: m.type, title: m.title, body: m.body, url: m.url });
  }
  await store.markSent(result.markSent);
  await store.addRecent(recent);
  return json({ ok: true, events: result.events.length, messages: result.messages.length, sent, dropped, held: false });
}
