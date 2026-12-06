// View-only share links (owner, 18 Nov 2026): anyone with the link can view, nobody can change anything.
import { describe, expect, it } from "vitest";
import { signShare, verifyShare, shareCookie } from "./share";
import { MemoryKV, Store } from "./store";

const SECRET = "secret\u0000123456";
const NOW = 1_800_000_000_000;

describe("share tokens", () => {
  it("a fresh link works until it expires", async () => {
    const { token, until } = await signShare(SECRET, 24, NOW);
    expect(until).toBe(NOW + 24 * 3600_000);
    expect(await verifyShare(token, SECRET, 0, NOW + 1000)).toBe(until);
    expect(await verifyShare(token, SECRET, 0, until)).toBeNull();
  });
  it("tampered, wrong-secret, garbage or passcode-session tokens are refused", async () => {
    const { token } = await signShare(SECRET, 24, NOW);
    const longer = token.replace(/^s1\.(\d+)\.(\d+)\./, (_, a, b) => `s1.${a}.${Number(b) + 999_999_999}.`);
    expect(await verifyShare(longer, SECRET, 0, NOW)).toBeNull();
    expect(await verifyShare(token, "other\u0000123456", 0, NOW)).toBeNull(); // passcode changed → links end
    for (const bad of ["", "s1.1.2.abc", "v1.1800000000000." + "a".repeat(64), null]) expect(await verifyShare(bad, SECRET, 0, NOW)).toBeNull();
  });
  it("'Stop sharing' ends every link issued before it", async () => {
    const { token } = await signShare(SECRET, 168, NOW);
    expect(await verifyShare(token, SECRET, NOW, NOW + 1)).toBeNull();
    expect(await verifyShare(token, SECRET, NOW - 1, NOW + 1)).not.toBeNull();
  });
  it("cookie is HttpOnly and lasts only as long as the link", () => {
    expect(shareCookie("t", NOW + 3600_000, true, NOW)).toBe("bm_share=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure");
  });
});

describe("guests are read-only", () => {
  const guest = { kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null, shared: { until: NOW } } as const;
  it("a share-link viewer can see the sheet but is never the owner", async () => {
    const { canViewSheet, isSheetOwner, requireOwner } = await import("./viewer");
    expect(canViewSheet(guest, { supabaseUrl: "x", supabaseAnonKey: "y" } as never)).toBe(true);
    expect(isSheetOwner(guest)).toBe(false);
    const req = new Request("https://app.example.test/api/splits/action", { method: "POST" });
    expect((await requireOwner(req, { sessionSecret: "s", passcode: "1" } as never, async () => guest))?.status).toBe(401);
  });
  it("a guest can't save balances", async () => {
    const { handleAccounts } = await import("./budgetHandlers");
    const store = new Store(new MemoryKV());
    const req = new Request("https://app.example.test/api/accounts", { method: "PUT", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify({ accounts: [] }) });
    const r = await handleAccounts(req, { kvUrl: "", kvToken: "", sessionSecret: "s" } as never, async () => guest, store);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await store.accounts()).toBeNull();
  });
});

describe("/api/share", () => {
  const env = { sessionSecret: SECRET, passcode: "123456", kvUrl: "", kvToken: "", production: false } as never;
  const req = (method: string, body?: unknown) =>
    new Request("https://app.example.test/api/share", { method, headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const owner = async () => ({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }) as never;
  it("owner gets a working link; 'stop' kills it", async () => {
    const { handleShare } = await import("./handlers");
    const store = new Store(new MemoryKV());
    const r = await handleShare(req("POST", { hours: 72 }), { env, store, viewer: owner, now: () => NOW, backend: {} as never });
    const b = (await r.json()) as { url: string; until: number };
    expect(r.status).toBe(200);
    expect(b.url).toMatch(/^https:\/\/app\.example\.test\/s\/s1\.\d+\.\d+\.[0-9a-f]{64}$/);
    const token = b.url.split("/s/")[1]!;
    expect(await verifyShare(token, SECRET, await store.shareRevokedAt(), NOW + 1)).toBe(NOW + 72 * 3600_000);
    expect((await handleShare(req("DELETE"), { env, store, viewer: owner, now: () => NOW + 5, backend: {} as never })).status).toBe(200);
    expect(await verifyShare(token, SECRET, await store.shareRevokedAt(), NOW + 6)).toBeNull();
  });
  it("guests and strangers can't make or stop links; odd durations refused", async () => {
    const { handleShare } = await import("./handlers");
    const store = new Store(new MemoryKV());
    for (const v of [{ kind: "anon" }, { kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null, shared: { until: NOW } }]) {
      expect((await handleShare(req("POST", { hours: 24 }), { env, store, viewer: async () => v as never, backend: {} as never })).status).toBe(401);
    }
    expect((await handleShare(req("POST", { hours: 9999 }), { env, store, viewer: owner, backend: {} as never })).status).toBe(400);
  });
});
