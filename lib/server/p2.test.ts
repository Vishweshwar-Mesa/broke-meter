/** Audit P2 hardening: push allow-list, locked read-modify-write, salted hashes, headers, cookies, limits. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CSP } from "../../next.config";
import { hashKey } from "./rateLimit";
import { isPushEndpoint, MemoryKV, PushSubscriptionSchema, Store, withLock } from "./store";
import { AUTH_COOKIE_OPTIONS } from "./supabase";

describe("push endpoint allow-list (no server-side request forgery)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://web.push.apple.com/QGx",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://db5p.notify.windows.com/w/?token=x",
  ])("accepts %s", (u) => expect(isPushEndpoint(u)).toBe(true));
  it.each([
    "https://evil.example.com/push",
    "https://fcm.googleapis.com.evil.com/x",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x",
    "not a url",
  ])("refuses %s", (u) => expect(isPushEndpoint(u)).toBe(false));
  it("schema refuses a non-push endpoint", () => {
    expect(PushSubscriptionSchema.safeParse({ endpoint: "https://evil.example.com/x", keys: { p256dh: "BKey-p256dh-0123456789", auth: "auth-0123456" } }).success).toBe(false);
  });
});

describe("locked read-modify-write (Redis-safe groups and write-offs)", () => {
  it("two racing write-off changes both survive", async () => {
    const store = new Store(new MemoryKV());
    await Promise.all([store.updateWriteOffs((ids) => [...ids, "a"]), store.updateWriteOffs((ids) => [...ids, "b"])]);
    expect((await store.writeOffs()).sort()).toEqual(["a", "b"]);
  });
  it("racing group changes both survive; a refused change saves nothing", async () => {
    const store = new Store(new MemoryKV());
    const add = (id: string) => store.updateGroups((g) => ({ ok: true, groups: [...g, { id, name: id, bills: [], createdAt: "" } as never] }));
    await Promise.all([add("g1"), add("g2"), add("g3")]);
    expect((await store.groups()).map((g) => g.id).sort()).toEqual(["g1", "g2", "g3"]);
    const r = await store.updateGroups(() => ({ ok: false, error: "x" }));
    expect(r.ok).toBe(false);
    expect(await store.groups()).toHaveLength(3);
  });
  it("gives up with store_busy when the lock is held too long, and releases its own lock on error", async () => {
    const kv = new MemoryKV();
    await kv.tryLock("bm:lock:k", "someone-else", 60_000);
    await expect(withLock(kv, "k", async () => 1, { waitMs: 100, sleep: async () => {} })).rejects.toThrow("store_busy");
    const kv2 = new MemoryKV();
    await expect(withLock(kv2, "k", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await withLock(kv2, "k", async () => 2)).toBe(2); // not stuck
  });
});

describe("salted hashes", () => {
  it("never a plain SHA-256 of the key, even without a secret", async () => {
    const { createHash } = await import("node:crypto");
    const plain = createHash("sha256").update("10.0.0.1").digest("hex").slice(0, 32);
    expect(hashKey("10.0.0.1")).not.toBe(plain);
    expect(hashKey("10.0.0.1", "s1")).not.toBe(hashKey("10.0.0.1", "s2"));
    expect(hashKey("10.0.0.1", "s1")).toBe(hashKey("10.0.0.1", "s1"));
  });
});

describe("security headers and cookies", () => {
  it("CSP blocks framing, plugins, foreign scripts and foreign connections", () => {
    for (const d of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"]) expect(CSP).toContain(d);
    expect(CSP).toMatch(/connect-src 'self'(;| ws:)/);
    expect(CSP).not.toMatch(/https?:\/\//); // no third-party origins at all
  });
  it("next.config sends CSP, frame and permission headers on every path", () => {
    const src = readFileSync("next.config.ts", "utf8");
    for (const h of ["Content-Security-Policy", "X-Frame-Options", "Permissions-Policy", "Strict-Transport-Security", "Cross-Origin-Opener-Policy"]) expect(src).toContain(h);
  });
  it("Supabase auth cookies are HttpOnly in both the route client and the middleware", () => {
    expect(AUTH_COOKIE_OPTIONS.httpOnly).toBe(true);
    const mw = readFileSync("proxy.ts", "utf8");
    expect(mw).toMatch(/httpOnly: true/);
    expect(mw).toContain("cookieOptions: AUTH_COOKIE_OPTIONS");
  });
  it("auth redirects allow only the exact callback page (no wildcard)", () => {
    const src = readFileSync("scripts/configure-auth.mjs", "utf8");
    const line = src.split("\n").find((l) => l.includes("uri_allow_list:"))!;
    expect(line).not.toContain("*");
  });
  it("routes that call the Apps Script declare a maxDuration", () => {
    for (const r of ["splits/action", "splits/writeoff", "transactions", "notify/check", "sources", "expenses/import"]) {
      expect(readFileSync(`app/api/${r}/route.ts`, "utf8"), r).toMatch(/export const maxDuration = \d+/);
    }
  });
});

describe("Apps Script logging and idempotency backup", () => {
  const gs = readFileSync("apps-script/Code.gs", "utf8");
  it("the audit log line carries counts only, never the entry (names, amounts)", () => {
    expect(gs).not.toMatch(/console\.log\('AUDIT ' \+ JSON\.stringify/);
  });
  it("the read key is only logged when there is no UI to show it", () => {
    const i = gs.indexOf("console.log('Broke Meter read key: '");
    expect(i).toBeGreaterThan(gs.indexOf("} catch (e) {", gs.indexOf("function setupBrokeMeter")));
  });
  it("finished write keys are backed up outside the cache and refused on replay", () => {
    expect(gs).toContain("IDEM_DONE");
    expect(gs).toContain("'already_applied'");
  });
});

describe("atomic statement import", () => {
  const env = { kvUrl: "", kvToken: "", sessionSecret: "s" } as never;
  const req = (body: unknown) =>
    new Request("https://app.example.test/api/expenses/import", { method: "POST", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  const body = { fileName: "nov.csv", rows: [{ date: "2026-11-02", amount: "250", merchant: "Swiggy" }, { date: "2026-11-02", amount: "250", merchant: "Swiggy" }], income: [{ date: "2026-11-01", amount: "50,000", from: "Acme" }] };
  const viewerWith = (db: unknown) => async () => ({ kind: "app", userId: "u1", email: null, profile: {} as never, db }) as never;

  it("sends everything in one database call and reports what it added", async () => {
    const calls: Array<{ fn: string; args: Record<string, unknown[]> }> = [];
    const db = {
      rpc: async (fn: string, args: Record<string, unknown[]>) => (calls.push({ fn, args }), { data: { added: 2, income_added: 1, skipped: 0 }, error: null }),
      from: () => ({ insert: async () => ({ error: null }) }),
    };
    const { handleImport } = await import("./sourceHandlers");
    const res = await (await handleImport(req(body), env, viewerWith(db))).json();
    expect(res).toMatchObject({ ok: true, added: 2, incomeAdded: 1, skippedDuplicates: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.fn).toBe("import_batch");
    const keys = (calls[0]!.args.p_expenses as Array<{ import_key: string }>).map((r) => r.import_key);
    expect(new Set(keys).size).toBe(2); // same line twice in one file = two distinct keys
    expect(calls[0]!.args.p_income).toHaveLength(1);
  });
  it("a database error adds nothing and says so", async () => {
    const db = { rpc: async () => ({ data: null, error: { code: "23505", message: "x" } }), from: () => ({ insert: async () => ({ error: null }) }) };
    const { handleImport } = await import("./sourceHandlers");
    const r = await handleImport(req(body), env, viewerWith(db));
    expect(r.status).toBe(502);
    expect((await r.json()).message).toMatch(/nothing was added/);
  });
});

describe("balances: the server never stores a sheet balance as yours", () => {
  it("PUT with a sheet row and a duplicate keeps only your newest typed balance", async () => {
    const { handleAccounts } = await import("./budgetHandlers");
    const store = new Store(new MemoryKV());
    const owner = async () => ({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }) as never;
    const body = {
      accounts: [
        { id: "sheet-axis-savings", name: "Axis Savings", kind: "bank", balanceP: 6918589, asOf: "2026-11-07", source: "sheet" },
        { id: "axis-savings", name: "Axis Savings", kind: "bank", balanceP: 0, asOf: "2026-11-17", source: "manual" },
      ],
    };
    const req = new Request("https://app.example.test/api/accounts", { method: "PUT", headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
    const r = await handleAccounts(req, { kvUrl: "", kvToken: "", sessionSecret: "s" } as never, owner, store);
    expect(r.status).toBe(200);
    expect((await store.accounts())!.accounts.map((a) => [a.name, a.balanceP, a.source])).toEqual([["Axis Savings", 0, "manual"]]);
  });
});

describe("sheet changes: the signed-in owner account doesn't need the passcode again", () => {
  const env = { sessionSecret: "s", passcode: "123456" } as never;
  const req = new Request("https://app.example.test/api/splits/action", { method: "POST" });
  const as = (v: unknown) => async () => v as never;
  it("owner account linked to the sheet → allowed; passcode device → allowed", async () => {
    const { requireOwner } = await import("./viewer");
    expect(await requireOwner(req, env, as({ kind: "sheet", passcode: false, userId: "u", email: "e", profile: { id: "u", data_source: "sheet" }, db: null }))).toBeNull();
    expect(await requireOwner(req, env, as({ kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null }))).toBeNull();
  });
  it("another account, someone signed out, or a demo visitor → refused", async () => {
    const { requireOwner } = await import("./viewer");
    for (const v of [{ kind: "app", userId: "x", email: null, profile: {}, db: null }, { kind: "anon" }, { kind: "demo" }, { kind: "needs_profile", userId: "x", email: null, db: null }]) {
      expect((await requireOwner(req, env, as(v)))?.status, v.kind).toBe(401);
    }
  });
  it("proxy lets signed-in requests reach these handlers, never as an account route", () => {
    const px = readFileSync("proxy.ts", "utf8");
    expect(px).toMatch(/signedIn && OWNER_API/);
    expect(px).not.toMatch(/ACCOUNT_API = [^\n]*(splits|groups|push|writeoff)/);
  });
});
