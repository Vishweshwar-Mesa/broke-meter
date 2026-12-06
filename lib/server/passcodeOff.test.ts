import { describe, expect, it, vi } from "vitest";

// One account holds the sheet: the profiles query finds it.
vi.mock("./supabase", async (orig) => {
  const real = await orig<typeof import("./supabase")>();
  const q = { select: () => q, eq: () => q, limit: async () => ({ data: [{ id: "owner" }], error: null }) };
  return { ...real, accountsEnabled: () => true, adminClient: () => ({ from: () => q }) };
});

describe("passcode is off once the sheet is linked to an account", () => {
  it("the right passcode is refused and no session cookie is set", async () => {
    const { handleLogin } = await import("./handlers");
    const { MemoryKV, Store } = await import("./store");
    const env = { sessionSecret: "s".repeat(32), passcode: "1234", kvUrl: "", kvToken: "", supabaseUrl: "https://x.supabase.co", supabaseServiceKey: "k", production: false } as never;
    const req = new Request("https://app.example.test/api/session", { method: "POST", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify({ passcode: "1234" }) });
    const r = await handleLogin(req, { env, store: new Store(new MemoryKV()) } as never);
    expect(r.status).toBe(403);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect((await r.json()).error).toBe("passcode_off");
  });
  it("sheetClaimed fails closed when the lookup errors", async () => {
    vi.resetModules();
    vi.doMock("./supabase", async (orig) => {
      const real = await orig<typeof import("./supabase")>();
      const q = { select: () => q, eq: () => q, limit: async () => ({ data: null, error: { message: "down" } }) };
      return { ...real, adminClient: () => ({ from: () => q }) };
    });
    const { sheetClaimed } = await import("./viewer");
    expect(await sheetClaimed({ supabaseServiceKey: "k", supabaseUrl: "u" } as never)).toBe(true);
  });
});

describe("push config for a visitor who can't view the sheet", () => {
  it("returns defaults, never the owner's saved quiet hours or history", async () => {
    vi.resetModules();
    const { handlePushConfig } = await import("./pushHandlers");
    const { MemoryKV, Store } = await import("./store");
    const store = new Store(new MemoryKV());
    await store.savePrefs({ enabled: { 1: true }, hideDetails: true, quietStart: "01:23", quietEnd: "04:56" } as never);
    expect((await store.prefs()).quietStart).toBe("01:23"); // the owner really has saved prefs
    const env = { sessionSecret: "s".repeat(32), passcode: "1", kvUrl: "", kvToken: "", supabaseUrl: "https://x", supabaseAnonKey: "a" } as never;
    const r = await handlePushConfig(new Request("https://app.example.test/api/push/config"), { env, store, viewer: async () => ({ kind: "anon" }) } as never);
    const b = await r.json();
    expect(b.authenticated).toBe(false);
    expect(b.recent).toEqual([]);
    expect(b.prefs.quietStart).not.toBe("01:23");
    expect(JSON.stringify(b)).not.toContain("04:56");
  });
});
