/** Push + notify routes end to end: fake sheet, in-memory KV, fake push sender. All synthetic. */
import { beforeEach, describe, expect, it } from "vitest";
import { BRAND } from "../brand";
import { FIXTURE_NOW } from "../fixtures/sheet";
import { FakeSheetBackend, type Backend } from "./backend";
import { getEnv, type ServerEnv } from "./env";
import { handleSplitsAction } from "./handlers";
import type { PushPayload, PushSender, SendResult } from "./push";
import { handleNotifyCheck, handlePrefs, handlePushConfig, handlePushTest, handleSubscribe, handleUnsubscribe } from "./pushHandlers";
import { resetRateLimits } from "./rateLimit";
import { SESSION_COOKIE, signSession } from "./session";
import { MemoryKV, Store } from "./store";

const SECRET = "test-session-secret-0123456789abcdef";
const env = (over: Partial<ServerEnv> = {}): ServerEnv => ({
  ...getEnv({}),
  passcode: "1234-test",
  sessionSecret: SECRET,
  notifySecret: "notify-SECRET-xyz",
  writesEnabled: false,
  vapidPublicKey: "BPublicKeyForTests",
  vapidPrivateKey: "private-SECRET-key",
  vapidSubject: "mailto:test@example.test",
  ...over,
});
const ORIGIN = "https://app.example.test";
let cookie = "";

class FakeSender implements PushSender {
  sent: Array<{ endpoint: string; payload: PushPayload }> = [];
  gone = new Set<string>();
  async send(sub: { endpoint: string }, payload: PushPayload): Promise<SendResult> {
    if (this.gone.has(sub.endpoint)) return { ok: false, gone: true, status: 410 };
    this.sent.push({ endpoint: sub.endpoint, payload });
    return { ok: true };
  }
}

const sub = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/sub/${n}`, keys: { p256dh: "BKey-p256dh-0123456789", auth: "auth-0123456" } });

function req(path: string, init: { body?: unknown; auth?: boolean; csrf?: boolean; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { host: "app.example.test", origin: ORIGIN, "content-type": "application/json", ...(init.headers ?? {}) };
  if (init.auth !== false) h.cookie = cookie;
  if (init.csrf !== false) h["x-broke-meter"] = "1";
  return new Request(`${ORIGIN}${path}`, { method: init.body === undefined ? "GET" : "POST", headers: h, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
const check = (headers: Record<string, string> = { "x-notify-secret": "notify-SECRET-xyz" }) =>
  new Request(`${ORIGIN}/api/notify/check`, { method: "POST", headers, body: "{}" });

let store: Store, sender: FakeSender, backend: FakeSheetBackend, readOnly: Backend, now: Date;
beforeEach(async () => {
  resetRateLimits();
  cookie = `${SESSION_COOKIE}=${await signSession(SECRET)}`;
  store = new Store(new MemoryKV(() => now.getTime()));
  sender = new FakeSender();
  now = FIXTURE_NOW;
  backend = new FakeSheetBackend({ writesEnabled: false, now: () => now });
  // The notifier must never write: any write call fails the test.
  readOnly = { source: "fixture", read: () => backend.read(), write: async () => { throw new Error("notify check tried to write"); } };
});
const d = (over: Partial<ServerEnv> = {}) => ({ env: env(over), backend: readOnly, store, sender, now: () => now });

describe("/api/notify/check", () => {
  it("rejects a missing or wrong secret; 500 when unset", async () => {
    expect((await handleNotifyCheck(check({}), d())).status).toBe(401);
    expect((await handleNotifyCheck(check({ "x-notify-secret": "nope" }), d())).status).toBe(401);
    expect((await handleNotifyCheck(check(), d({ notifySecret: "" }))).status).toBe(500);
  });
  it("sends each event once, with app-name titles, hidden details, and never writes the sheet", async () => {
    await store.addSubscription(sub(1));
    const r = await (await handleNotifyCheck(check(), d())).json();
    expect(r).toMatchObject({ ok: true, messages: 5, sent: 5, held: false }); // incl. sheet-format drift in the fixture
    for (const s of sender.sent) {
      expect(s.payload.title.startsWith(`${BRAND.name}: `)).toBe(true);
      expect(JSON.stringify(s.payload)).not.toMatch(/₹|Team lunch|Decathlon|iCloud|SECRET/);
    }
    expect(backend.writeCount).toBe(0);
    const again = await (await handleNotifyCheck(check(), d())).json();
    expect(again).toMatchObject({ events: 0, sent: 0 });
    expect(sender.sent).toHaveLength(5);
    expect((await store.recent()).length).toBe(5);
  });
  it("quiet hours hold events (nothing marked sent), then they go out in the morning", async () => {
    await store.addSubscription(sub(1));
    now = new Date("2026-11-14T17:00:00Z"); // 22:30 IST
    expect(await (await handleNotifyCheck(check(), d())).json()).toMatchObject({ held: true, sent: 0 });
    now = new Date("2026-11-15T02:40:00Z"); // 08:10 IST
    const r = await (await handleNotifyCheck(check(), d())).json();
    expect(r.sent).toBeGreaterThan(0);
  });
  it("drops dead subscriptions (404/410) and keeps sending to live ones", async () => {
    await store.addSubscription(sub(1));
    await store.addSubscription(sub(2));
    sender.gone.add(sub(1).endpoint);
    const r = await (await handleNotifyCheck(check(), d())).json();
    expect(r.dropped).toBe(1);
    expect(r.sent).toBe(5);
    expect((await store.subscriptions()).map((s) => s.endpoint)).toEqual([sub(2).endpoint]);
  });
  it("records nothing as sent when there is no subscription or no VAPID keys", async () => {
    expect(await (await handleNotifyCheck(check(), d())).json()).toMatchObject({ reason: "no_subscriptions" });
    await store.addSubscription(sub(1));
    expect(await (await handleNotifyCheck(check(), d({ vapidPrivateKey: "" }))).json()).toMatchObject({ reason: "push_not_configured" });
    expect((await (await handleNotifyCheck(check(), d())).json()).sent).toBe(5);
  });
  it("writes paused (env on, script off) is a data-health notification", async () => {
    await store.addSubscription(sub(1));
    await handleNotifyCheck(check(), d({ writesEnabled: true }));
    expect(sender.sent.map((s) => s.payload.title)).toContain(`${BRAND.name}: Writes paused, check the log`);
  });
  it("respects saved prefs (disabled type, hide off)", async () => {
    await store.addSubscription(sub(1));
    const prefs = await store.prefs();
    await store.savePrefs({ ...prefs, hideDetails: false, enabled: { ...prefs.enabled, 5: false } });
    const r = await (await handleNotifyCheck(check(), d())).json();
    expect(r.messages).toBe(4);
    expect(sender.sent.some((s) => s.payload.body.includes("₹"))).toBe(true);
  });
  it("app edits are remembered as own edits", async () => {
    const wb = new FakeSheetBackend({ writesEnabled: true, now: () => now });
    const res = await handleSplitsAction(req("/api/splits/action", { body: { action: "set_name", rows: [5], payload: { name: "Neha" }, dryRun: false, idempotencyKey: "00000000-0000-4000-8000-000000000001" } }), { env: env({ writesEnabled: true }), backend: wb, store, now: () => now.getTime() });
    expect(res.status).toBe(200);
    expect([...(await store.ownEditRows(now.getTime()))]).toEqual([5]);
  });
});

describe("push routes", () => {
  it("need a session; mutations need CSRF", async () => {
    const pub = await handlePushConfig(req("/api/push/config", { auth: false }), d()); // view-only read
    expect(pub.status).toBe(200);
    expect((await pub.json()).authenticated).toBe(false);
    expect((await handlePrefs(req("/api/push/prefs", { body: { prefs: {} }, auth: false }), d())).status).toBe(401);
    expect((await handlePushTest(req("/api/push/test", { body: {}, auth: false }), d())).status).toBe(401);
    expect((await handleUnsubscribe(req("/api/push/unsubscribe", { body: { endpoint: sub(1).endpoint }, auth: false }), d())).status).toBe(401);
    expect((await handleSubscribe(req("/api/push/subscribe", { body: { subscription: sub(1) }, csrf: false }), d())).status).toBe(403);
    expect((await handleSubscribe(req("/api/push/subscribe", { body: { subscription: sub(1) }, auth: false }), d())).status).toBe(401);
  });
  it("subscribe validates and stores; unsubscribe removes", async () => {
    expect((await handleSubscribe(req("/api/push/subscribe", { body: { subscription: { ...sub(1), endpoint: "http://insecure.test/x" } } }), d())).status).toBe(400);
    expect((await handleSubscribe(req("/api/push/subscribe", { body: { subscription: sub(1), extra: 1 } }), d())).status).toBe(400);
    expect(await (await handleSubscribe(req("/api/push/subscribe", { body: { subscription: sub(1) } }), d())).json()).toEqual({ ok: true, subscriptions: 1 });
    expect(await (await handleSubscribe(req("/api/push/subscribe", { body: { subscription: sub(1) } }), d())).json()).toEqual({ ok: true, subscriptions: 1 });
    await handleUnsubscribe(req("/api/push/unsubscribe", { body: { endpoint: sub(1).endpoint } }), d());
    expect(await store.subscriptions()).toEqual([]);
  });
  it("config exposes the public key only, plus prefs and recent", async () => {
    const r = await handlePushConfig(req("/api/push/config"), d());
    const text = await r.text();
    expect(text).not.toContain("private-SECRET");
    expect(text).not.toContain("notify-SECRET");
    expect(JSON.parse(text)).toMatchObject({ vapidPublicKey: "BPublicKeyForTests", configured: { vapid: true, storage: "memory" }, prefs: { hideDetails: true, quietStart: "22:00", quietEnd: "08:00" } });
  });
  it("prefs: strict validation and round trip", async () => {
    const prefs = await store.prefs();
    expect((await handlePrefs(req("/api/push/prefs", { body: { prefs: { ...prefs, quietStart: "25:00" } } }), d())).status).toBe(400);
    expect((await handlePrefs(req("/api/push/prefs", { body: { prefs: { ...prefs, extra: true } } }), d())).status).toBe(400);
    const next = { ...prefs, hideDetails: false, enabled: { ...prefs.enabled, 7: true } };
    expect((await handlePrefs(req("/api/push/prefs", { body: { prefs: next } }), d())).status).toBe(200);
    const saved = await store.prefs();
    expect(saved.hideDetails).toBe(false);
    expect(saved.enabled[7]).toBe(true);
  });
  it("test notification: needs VAPID and a subscription; sends with the app-name title", async () => {
    expect((await handlePushTest(req("/api/push/test", { body: {} }), d({ vapidPublicKey: "" }))).status).toBe(503);
    expect((await handlePushTest(req("/api/push/test", { body: {} }), d())).status).toBe(409);
    await store.addSubscription(sub(1));
    const r = await (await handlePushTest(req("/api/push/test", { body: {} }), d())).json();
    expect(r).toMatchObject({ ok: true, sent: 1 });
    expect(sender.sent[0].payload.title).toBe(`${BRAND.name}: Test notification`);
  });
});

describe("KV expiry", () => {
  it("sent keys expire after 60 days", async () => {
    let t = 0;
    const s = new Store(new MemoryKV(() => t));
    await s.markSent(["k1"]);
    expect([...(await s.sentAmong(["k1", "k2"]))]).toEqual(["k1"]);
    t = 61 * 86400 * 1000;
    expect([...(await s.sentAmong(["k1"]))]).toEqual([]);
  });
});
