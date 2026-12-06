/**
 * End-to-end API tests: route handlers + passcode gate + in-memory fake sheet (no Google involved),
 * plus the live Apps Script client against a mocked fetch. All data is synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_SHEET } from "../fixtures/sheet";
import { AppsScriptBackend, FakeSheetBackend, UpstreamError, type Backend } from "./backend";
import { getEnv, type ServerEnv } from "./env";
import { handleLogin, handleLogout, handleSessionStatus, handleSplitsAction, handleTransactions, handleWriteOff } from "./handlers";
import { MemoryKV, Store } from "./store";
import { sameOrigin } from "./http";
import { resetRateLimits } from "./rateLimit";
import { SESSION_COOKIE, signSession, verifySession } from "./session";

const SECRET = "test-session-secret-0123456789abcdef";
const env = (over: Partial<ServerEnv> = {}): ServerEnv => ({
  ...getEnv({}),
  passcode: "1234-test",
  sessionSecret: SECRET,
  writesEnabled: true,
  useFixture: true,
  appsScriptUrl: "https://script.example.test/exec",
  apiToken: "read-token-SECRET-aaa",
  writeToken: "write-token-SECRET-bbb",
  ...over,
});
const ORIGIN = "https://app.example.test";
let cookie = "";
let uuidN = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++uuidN).padStart(12, "0")}`;

beforeEach(async () => {
  resetRateLimits();
  cookie = `${SESSION_COOKIE}=${await signSession(SECRET)}`;
});

function req(path: string, init: { method?: string; body?: unknown; auth?: boolean; csrf?: boolean; origin?: string; ip?: string } = {}) {
  const h: Record<string, string> = { host: "app.example.test", "content-type": "application/json", "x-forwarded-for": init.ip ?? "10.0.0.1" };
  if (init.auth !== false) h.cookie = cookie;
  if (init.csrf !== false) h["x-broke-meter"] = "1";
  h.origin = init.origin ?? ORIGIN;
  return new Request(`${ORIGIN}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: h,
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  });
}
const fake = (writesEnabled = true) => new FakeSheetBackend({ writesEnabled, now: () => new Date("2026-11-14T10:20:00Z") });
const action = (backend: Backend, body: unknown, e = env(), extra: Parameters<typeof req>[1] = {}) =>
  handleSplitsAction(req("/api/splits/action", { body, ...extra }), { env: e, backend });

describe("session", () => {
  it("signs and verifies; rejects tampering, expiry and wrong secret", async () => {
    const t = await signSession(SECRET, 1_000_000);
    expect(await verifySession(t, SECRET, 1_000_001)).toBe(true);
    expect(await verifySession(t, SECRET, 1_000_000 + 91 * 86400000)).toBe(false);
    expect(await verifySession(t.replace(/.$/, (c) => (c === "0" ? "1" : "0")), SECRET, 1_000_001)).toBe(false);
    expect(await verifySession(t.replace(/^v1\.(\d+)/, (_, e) => `v1.${Number(e) + 1}`), SECRET, 1_000_001)).toBe(false);
    expect(await verifySession(t, "other-secret", 1_000_001)).toBe(false);
    expect(await verifySession("", SECRET)).toBe(false);
  });
  it("login: right passcode sets an HTTP-only cookie (Secure in production); wrong one is 401", async () => {
    const bad = await handleLogin(req("/api/session", { body: { passcode: "nope" }, auth: false }), { env: env() });
    expect(bad.status).toBe(401);
    const good = await handleLogin(req("/api/session", { body: { passcode: "1234-test" }, auth: false }), { env: env({ production: true }) });
    expect(good.status).toBe(200);
    const sc = good.headers.get("set-cookie")!;
    expect(sc).toMatch(/^bm_session=v1\.\d+\.[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/);
  });
  it("login attempts are rate limited", async () => {
    for (let i = 0; i < 5; i++) await handleLogin(req("/api/session", { body: { passcode: "x" }, auth: false }), { env: env() });
    const r = await handleLogin(req("/api/session", { body: { passcode: "1234-test" }, auth: false }), { env: env() });
    expect(r.status).toBe(429);
  });
  it("fails closed when not configured; logout clears; status reports", async () => {
    expect((await handleLogin(req("/api/session", { body: { passcode: "" }, auth: false }), { env: env({ passcode: "" }) })).status).toBe(500);
    expect((await handleLogout(req("/api/session", { method: "DELETE" }), { env: env() })).headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await (await handleSessionStatus(req("/api/session"), { env: env() })).json()).toEqual({ ok: true, authenticated: true });
    expect(await (await handleSessionStatus(req("/api/session", { auth: false }), { env: env() })).json()).toEqual({ ok: true, authenticated: false });
  });
});

describe("GET /api/transactions", () => {
  it("viewing is public (no passcode); the response says whether this device can make changes", async () => {
    const anon = await handleTransactions(req("/api/transactions", { auth: false }), { env: env(), backend: fake() });
    expect(anon.status).toBe(200);
    expect(await anon.json()).toMatchObject({ ok: true, authenticated: false });
    const signedIn = await (await handleTransactions(req("/api/transactions"), { env: env(), backend: fake() })).json();
    expect(signedIn.authenticated).toBe(true);
  });
  it("public reads are rate limited", async () => {
    for (let i = 0; i < 30; i++) await handleTransactions(req("/api/transactions", { auth: false }), { env: env(), backend: fake() });
    expect((await handleTransactions(req("/api/transactions", { auth: false }), { env: env(), backend: fake() })).status).toBe(429);
  });
  it("returns validated data, fetchedAt, writes state and no-store", async () => {
    const r = await handleTransactions(req("/api/transactions"), { env: env(), backend: fake() });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    const b = await r.json();
    expect(b).toMatchObject({ ok: true, source: "fixture", writes: { env: true, script: true, enabled: true, paused: false }, config: { userName: "Vishu", mirrorGraceMinutes: 45 } });
    expect(b.data.transactions).toHaveLength(FIXTURE_SHEET.transactions.length);
  });
  it("writes paused = env on but script off (W11)", async () => {
    const b = await (await handleTransactions(req("/api/transactions"), { env: env(), backend: fake(false) })).json();
    expect(b.writes).toEqual({ env: true, script: false, enabled: false, paused: true });
    const off = await (await handleTransactions(req("/api/transactions"), { env: env({ writesEnabled: false }), backend: fake(false) })).json();
    expect(off.writes).toEqual({ env: false, script: false, enabled: false, paused: false });
  });
  it("friendly 502 on upstream failure", async () => {
    const broken: Backend = { source: "live", read: async () => { throw new UpstreamError("upstream_timeout"); }, write: async () => ({ ok: false }) };
    const r = await handleTransactions(req("/api/transactions"), { env: env(), backend: broken });
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ ok: false, error: "upstream_timeout", message: expect.stringMatching(/too long/) });
  });
});

describe("POST /api/splits/action", () => {
  it("needs a session, the CSRF header and a same-origin request", async () => {
    const b = fake();
    const body = { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true };
    expect((await action(b, body, env(), { auth: false })).status).toBe(401);
    expect((await action(b, body, env(), { csrf: false })).status).toBe(403);
    expect((await action(b, body, env(), { origin: "https://evil.example" })).status).toBe(403);
  });
  it("strict schema: unknown fields (incl. client amounts/expected), bad rows, missing key → 400", async () => {
    const b = fake();
    const bad = [
      { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true, expected: [{ row: 3, E: 1 }] },
      { action: "set_paid", rows: [3], payload: { paid: 600, E: 1 }, dryRun: true },
      { action: "set_paid", rows: [3, 4], payload: { paid: 600 }, dryRun: true },
      { action: "set_name", rows: Array.from({ length: 51 }, (_, i) => i + 2), payload: { name: "X" }, dryRun: true },
      { action: "set_name", rows: [1], payload: { name: "X" }, dryRun: true },
      { action: "set_name", rows: [3, 3], payload: { name: "X" }, dryRun: true },
      { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: false },
      { action: "delete_row", rows: [3], payload: {}, dryRun: true },
    ];
    for (const body of bad) expect((await action(b, body)).status, JSON.stringify(body)).toBe(400);
    expect((await action(b, "{not json")).status).toBe(400);
    expect(b.writeCount).toBe(0);
  });
  it("writes off (W0): env flag or script flag", async () => {
    const body = { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true };
    const r1 = await action(fake(), body, env({ writesEnabled: false }));
    expect(r1.status).toBe(403);
    expect(await r1.json()).toMatchObject({ error: "writes_disabled", message: "Writes are off" });
    const r2 = await action(fake(false), body);
    expect(r2.status).toBe(403);
    expect(await r2.json()).toMatchObject({ error: "writes_paused" });
  });
  it("preview (dry run) returns the cell plan and writes nothing (W7)", async () => {
    const b = fake();
    const r = await action(b, { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ ok: true, dryRun: true, applied: false });
    expect(j.plan.cells).toEqual([
      { row: 3, col: "F", before: 0, after: 600 },
      { row: 3, col: "G", before: 600, after: 0 },
      { row: 3, col: "K", before: "pending", after: "paid" },
    ]);
    expect(b.writeCount).toBe(0);
  });
  it("confirm applies only B/F/G/K of that row, records pendingMirror, replays idempotently (W6)", async () => {
    const b = fake();
    const before = structuredClone(b.state);
    const key = uuid();
    const body = { action: "set_paid", rows: [3], payload: { paid: "250" }, dryRun: false, idempotencyKey: key };
    const r = await action(b, body);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, applied: true, rows: [{ row: 3, v: expect.any(Array) }] });
    // Diff every cell of every tab: only Splits row 3 F/G/K changed.
    const changed: string[] = [];
    for (const tab of ["transactions", "splits"] as const) {
      b.state[tab].forEach((r, i) => r.v.forEach((x, j) => { if (x !== before[tab][i].v[j]) changed.push(`${tab}!${r.row}:${"ABCDEFGHIJKLMNO"[j]}`); }));
    }
    expect(changed).toEqual(["splits!3:F", "splits!3:G", "splits!3:K"]);
    expect(b.state.income).toEqual(before.income);
    expect(b.state.splits[1].v.slice(5, 7)).toEqual([250, 350]);
    expect(b.state.splits[1].v[10]).toBe("partially paid");
    expect(b.state.pendingMirror.map((m) => m.row)).toEqual([8, 3]);
    const writes = b.writeCount;
    const again = await (await action(b, body)).json();
    expect(again).toMatchObject({ ok: true, replayed: true });
    expect(b.writeCount).toBe(writes);
  });
  it("'i owe' payment does not record pendingMirror", async () => {
    const b = fake();
    const r = await action(b, { action: "set_paid", rows: [10], payload: { paid: 4000 }, dryRun: false, idempotencyKey: uuid() });
    expect(r.status).toBe(200);
    expect(b.state.pendingMirror.map((m) => m.row)).toEqual([8]);
  });
  it("rule errors map to 422 with a friendly message; nothing written", async () => {
    const b = fake();
    const r = await action(b, { action: "set_paid", rows: [3], payload: { paid: 601 }, dryRun: true });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ error: "paid_exceeds_share", message: expect.any(String) });
    const n = await action(b, { action: "set_name", rows: [5], payload: { name: "=CMD()" }, dryRun: false, idempotencyKey: uuid() });
    expect(n.status).toBe(200);
    expect(b.state.splits[3].v[1]).toBe("=CMD()"); // stored as text (apostrophe stripped by the sheet)
  });
  it("row missing or changed between read and write → 409 (W4), nothing written", async () => {
    const b = fake();
    expect((await action(b, { action: "set_paid", rows: [999], payload: { paid: 1 }, dryRun: true })).status).toBe(409);
    // Instinct edits row 3's share after the server's read but before doPost runs.
    const racy: Backend = {
      source: "fixture",
      read: () => b.read(),
      write: async (w) => {
        b.state.splits[1].v[4] = 700;
        return b.write(w);
      },
    };
    const r = await action(racy, { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: false, idempotencyKey: uuid() });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "conflict", message: expect.stringMatching(/changed/) });
    expect(b.writeCount).toBe(0);
  });
  it("read-back mismatch rolls back and pauses writes (W9 + W11)", async () => {
    const b = fake();
    b.tamper = (_r, col, v) => (col === "G" ? 1 : v);
    const before = structuredClone(b.state.splits);
    const r = await action(b, { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: false, idempotencyKey: uuid() });
    expect(r.status).toBe(500);
    expect(await r.json()).toMatchObject({ writesPaused: true, rolledBack: true, message: "Writes paused, check the log" });
    expect(b.state.splits).toEqual(before);
    const t = await (await handleTransactions(req("/api/transactions"), { env: env(), backend: b })).json();
    expect(t.writes.paused).toBe(true);
  });
  it("formula G is never written, only verified", async () => {
    const b = fake();
    const r = await (await action(b, { action: "set_paid", rows: [12], payload: { paid: 300 }, dryRun: false, idempotencyKey: uuid() })).json();
    expect(r.plan.cells.map((c: { col: string }) => c.col)).toEqual(["F", "K"]);
    expect(r.plan.verify).toEqual([{ row: 12, col: "G", expect: 0 }]);
    expect(b.state.splits[10].v[6]).toBe(0); // recomputed by the "sheet"
  });
  it("rate limit: 40 actions a minute (Settle up sends one per share)", async () => {
    const b = fake();
    const body = { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true };
    for (let i = 0; i < 40; i++) expect((await action(b, body)).status).toBe(200);
    expect((await action(b, body)).status).toBe(429);
  });
});

describe("live Apps Script client (mocked fetch)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => vi.stubGlobal("fetch", fetchMock));
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });
  const respond = (body: string) => fetchMock.mockResolvedValueOnce(new Response(body));

  it("reads with API_TOKEN, no-store, follows redirects; tokens never reach the response", async () => {
    respond(JSON.stringify(FIXTURE_SHEET));
    const backend = new AppsScriptBackend(env());
    const r = await handleTransactions(req("/api/transactions"), { env: env({ useFixture: false }), backend });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://script.example.test/exec?token=read-token-SECRET-aaa");
    expect(init).toMatchObject({ cache: "no-store", redirect: "follow" });
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("script.example.test");
  });
  it("maps HTML, unauthorized and bad shapes to clear errors", async () => {
    const b = new AppsScriptBackend(env());
    respond("<html>Sign in</html>");
    await expect(b.read()).rejects.toMatchObject({ code: "upstream_not_json" });
    respond(JSON.stringify({ error: "unauthorized" }));
    await expect(b.read()).rejects.toMatchObject({ code: "upstream_unauthorized" });
    respond(JSON.stringify({ ok: true, fetchedAt: "x" }));
    await expect(b.read()).rejects.toMatchObject({ code: "bad_shape" });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("t"), { name: "TimeoutError" }));
    await expect(b.read()).rejects.toMatchObject({ code: "upstream_timeout" });
  });
  it("writes with WRITE_TOKEN (never API_TOKEN) and maps a script 401 to 502", async () => {
    const b = new AppsScriptBackend(env());
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...FIXTURE_SHEET, writesEnabled: true })));
    respond(JSON.stringify({ ok: false, code: 401, error: "unauthorized" }));
    const r = await action(b, { action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true });
    const sent = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(sent.token).toBe("write-token-SECRET-bbb");
    expect(JSON.stringify(sent)).not.toContain("read-token");
    expect(sent.expected[0]).toMatchObject({ row: 3, B: "Priya", E: 600, F: 0, G: 600, K: "pending" });
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain("SECRET");
  });
});

describe("sameOrigin", () => {
  const r = (h: Record<string, string>) => new Request("https://a.test/x", { method: "POST", headers: h });
  it("needs the custom header plus a matching Origin or Sec-Fetch-Site", () => {
    expect(sameOrigin(r({ "x-broke-meter": "1", origin: "https://a.test", host: "a.test" }))).toBe(true);
    expect(sameOrigin(r({ "x-broke-meter": "1", "sec-fetch-site": "same-origin", host: "a.test" }))).toBe(true);
    expect(sameOrigin(r({ origin: "https://a.test", host: "a.test" }))).toBe(false);
    expect(sameOrigin(r({ "x-broke-meter": "1", origin: "https://b.test", host: "a.test" }))).toBe(false);
    expect(sameOrigin(r({ "x-broke-meter": "1", host: "a.test" }))).toBe(false);
  });
});

describe("POST /api/splits/writeoff (app-only)", () => {
  it("needs a session + CSRF, never writes the sheet, and is returned by /api/transactions", async () => {
    const b = fake();
    const store = new Store(new MemoryKV());
    const w = (body: unknown, extra: Parameters<typeof req>[1] = {}) => handleWriteOff(req("/api/splits/writeoff", { body, ...extra }), { env: env(), backend: b, store });
    expect((await w({ rows: [3], undo: false }, { auth: false })).status).toBe(401);
    expect((await w({ rows: [3], undo: false }, { csrf: false })).status).toBe(403);
    expect((await w({ rows: [999], undo: false })).status).toBe(409);
    expect((await w({ rows: [3], undo: false, extra: 1 })).status).toBe(400);
    const ok = await (await w({ rows: [2, 3], undo: false })).json();
    expect(ok.writeOffs).toHaveLength(2);
    expect(b.writeCount).toBe(0);
    const t = await (await handleTransactions(req("/api/transactions"), { env: env(), backend: b, store })).json();
    expect(t.writeOffs).toEqual(ok.writeOffs);
    expect((await (await w({ rows: [2, 3], undo: true })).json()).writeOffs).toEqual([]);
  });
});

describe("action log (server-side time log of every change)", () => {
  it("logs applied and refused changes with time, rows, before→after and device; never previews", async () => {
    const b = fake();
    const store = new Store(new MemoryKV());
    const post = (body: unknown) =>
      handleSplitsAction(
        new Request(`${ORIGIN}/api/splits/action`, { method: "POST", headers: { host: "app.example.test", origin: ORIGIN, "x-broke-meter": "1", "content-type": "application/json", cookie, "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Version/18.0 Mobile Safari/604.1" }, body: JSON.stringify(body) }),
        { env: env(), backend: b, store },
      );
    await post({ action: "set_paid", rows: [3], payload: { paid: 600 }, dryRun: true });
    expect(await store.actions()).toEqual([]);
    await post({ action: "set_paid", rows: [3], payload: { paid: 250 }, dryRun: false, idempotencyKey: uuid() });
    await post({ action: "set_paid", rows: [3], payload: { paid: 99999 }, dryRun: false, idempotencyKey: uuid() });
    const log = await store.actions();
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ action: "set_paid", ok: false, error: "paid_exceeds_share", device: "iPhone · Safari" });
    expect(log[1]).toMatchObject({ action: "set_paid", ok: true, rows: [3], summary: "Payment on row 3: paid so far ₹250 (partially paid)" });
    expect(log[1].changes).toEqual([[3, "F", 0, 250], [3, "G", 600, 350], [3, "K", "pending", "partially paid"]]);
    expect(Date.parse(log[1].at)).toBeGreaterThan(0);
  });
  it("logs add_split with the rows it added, and wrong-passcode unlocks", async () => {
    const b = fake();
    const store = new Store(new MemoryKV());
    const r = await handleSplitsAction(req("/api/splits/action", { body: { action: "add_split", rows: [], dryRun: false, idempotencyKey: uuid(), payload: { date: "2026-11-16", description: "Photo booth", direction: "owed_to_me", paidBy: "Vishu", people: [{ name: "Asha", share: 100 }, { name: "Ben", share: 200 }] } } }), { env: env(), backend: b, store });
    expect(r.status, await r.clone().text()).toBe(200);
    const [entry] = await store.actions();
    expect(entry).toMatchObject({ action: "add_split", ok: true, summary: 'Added split "Photo booth" (2 people)', added: [["Asha", "Photo booth", 100], ["Ben", "Photo booth", 200]] });
    expect(entry.rows).toHaveLength(2);
    await handleLogin(req("/api/session", { body: { passcode: "nope" }, auth: false }), { env: env(), store });
    expect((await store.actions())[0]).toMatchObject({ action: "unlock", ok: false, error: "wrong_passcode" });
  });
});
