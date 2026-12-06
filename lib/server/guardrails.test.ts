/**
 * Guardrail audit (spec §9) as tests: route gate, sheet ownership in Code.gs, no secrets in client code.
 */
import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { resetRateLimits } from "./rateLimit";

const ROOT = path.join(__dirname, "..", "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe("passcode gate: viewing is public, every change needs the passcode", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      SESSION_SECRET: "audit-secret-0123456789abcdef0123",
      DASHBOARD_PASSCODE: "audit-pass",
      NOTIFY_SECRET: "audit-notify",
      USE_FIXTURE: "true",
      WRITES_ENABLED: "true",
    });
  });
  const routes = walk("app/api").filter((f) => f.endsWith("route.ts"));
  it("found the routes", () => expect(routes.length).toBeGreaterThanOrEqual(9));
  const PUBLIC_ROUTES = ["app/api/version/route.ts"]; // build id only, no data
  for (const file of routes) {
    it(`${file}: no session → changes refused, reads public`, async () => {
      resetRateLimits();
      const mod = (await import(path.join(ROOT, file))) as Record<string, (r: Request) => Promise<Response>>;
      // Exchange rates (public, no user data): never call the real rate service from tests.
      const realFetch = globalThis.fetch;
      if (file.includes("api/fx")) globalThis.fetch = (async () => new Response(JSON.stringify({ rates: { "2026-11-24": { INR: 101.8, USD: 1.09 } } }), { status: 200 })) as typeof fetch;
      const url = "https://app.example.test/" + file.replace(/^app\//, "").replace(/\/route\.ts$/, "");
      for (const method of ["GET", "POST", "DELETE"]) {
        if (typeof mod[method] !== "function") continue;
        const res = await mod[method](
          new Request(url, { method, headers: { host: "app.example.test", origin: "https://app.example.test", "x-broke-meter": "1", "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" }),
        );
        const body = await res.text();
        if (PUBLIC_ROUTES.includes(file)) {
          expect(JSON.parse(body)).toHaveProperty("build");
          continue;
        }
        if (file.includes("api/fx")) {
          // Public exchange rates: only rates come back, no secret or user data; no write methods exist.
          expect(method).toBe("GET");
          expect(Object.keys(JSON.parse(body)).sort()).toEqual(["fx", "ok"]);
          expect(body).not.toMatch(/audit-(secret|pass|notify)/);
          globalThis.fetch = realFetch;
          continue;
        }
        if (method === "GET" && /api\/(transactions|push\/config|activity)\//.test(file + "/")) {
          // View-only reads are public by the owner's choice; they must never echo a secret.
          expect([200, 502], `${method} ${file}`).toContain(res.status);
          expect(body).not.toMatch(/audit-(secret|pass|notify)/);
          continue;
        }
        if (/api\/(auth|profile|account|expenses|sources|feedback|budget|income)\//.test(file + "/")) {
          // Account routes: never succeed without a signed-in account (accounts off → 404; CSRF/empty body → 4xx).
          // Sign-out is the exception: it only clears this device's session, so it may answer ok.
          if (file.includes("auth/signout")) {
            expect(JSON.parse(body)).toEqual({ ok: true });
            continue;
          }
          expect(res.status, `${method} ${file}`).toBeGreaterThanOrEqual(400);
          expect(res.status, `${method} ${file}`).toBeLessThan(500);
          expect(body).not.toMatch(/audit-(secret|pass|notify)/);
          continue;
        }
        if (file.includes("api/session")) {
          // Public by design: login (wrong passcode → 401 / bad body → 400), status, logout.
          if (method === "GET") expect(JSON.parse(body)).toEqual({ ok: true, authenticated: false });
          if (method === "POST") expect([400, 401]).toContain(res.status);
          continue;
        }
        expect(res.status, `${method} ${file}`).toBe(401); // notify/check: 401 without x-notify-secret
        expect(body).not.toMatch(/audit-(secret|pass|notify)/);
      }
    });
  }
});

describe("sheet ownership (Code.gs)", () => {
  const gs = read("apps-script/Code.gs");
  const code = gs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // comments stripped
  it("setupBrokeMeter only adds MISSING tabs with a header row (run by hand in a new sheet)", () => {
    const setup = code.slice(code.indexOf("function setupBrokeMeter"));
    expect(setup).toMatch(/if \(ss\.getSheetByName\(name\)\) return;\s*var sh = ss\.insertSheet\(name\);/);
    expect(setup.match(/insertSheet\(|setValues\(/g)).toEqual(["insertSheet(", "setValues("]);
    expect(setup).toMatch(/sh\.getRange\(1, 1, 1,/); // header row only
  });
  it("never inserts, clears, sorts or creates sheets; appendRow/deleteRow only inside applyPlan_", () => {
    const codeNoSetup = code.slice(0, code.indexOf("function setupBrokeMeter"));
    expect(code.indexOf("function setupBrokeMeter")).toBeGreaterThan(code.indexOf("function applyPlan_"));
    expect(codeNoSetup).not.toMatch(/\b(insertRows?\w*|deleteRows\w*|insertSheet|deleteSheet|clear\w*|sort|moveRows|setValues|setFormula\w*|copyTo)\s*\(/);
    const fn = code.slice(code.indexOf("function applyPlan_"), code.indexOf("/* ====", code.indexOf("function applyPlan_")));
    const outside = code.replace(fn, "");
    expect(outside).not.toMatch(/\b(appendRow|deleteRow)\s*\(/);
    expect(fn.match(/\bappendRow\s*\(/g)?.length).toBe(1); // add_split
    expect(fn.match(/\bdeleteRow\s*\(/g)?.length).toBe(1); // rollback of this request's own appends only
    expect(fn.indexOf("validateAppends(")).toBeLessThan(fn.indexOf("appendRow("));
    expect(fn).toMatch(/if \(isOurAppend\(appended\[k\]\.row, appended\[k\]\.a\.values\)\) sheet\.deleteRow/);
  });
  it("setValue only happens inside applyPlan_ (which re-runs the W3 gate first)", () => {
    const fn = code.slice(code.indexOf("function applyPlan_"), code.indexOf("/* ====", code.indexOf("function applyPlan_")));
    const outside = code.replace(fn, "");
    expect(outside).not.toMatch(/\.setValue\(/);
    expect(fn).toMatch(/validatePlanCells\(/);
    expect(fn.indexOf("validatePlanCells(")).toBeLessThan(fn.indexOf(".setValue("));
    expect(fn).toMatch(/getFormula\(\)/);
  });
  it("Transactions and Income are only read, Splits is the only write target", () => {
    expect(code).not.toMatch(/getSheetByName\('(Transactions|Income)'\)[\s\S]{0,80}\.set/);
    expect(code.match(/getSheetByName\('Splits'\)/g)?.length).toBe(2); // one read (doGet), one write path (doPost)
  });
  it("editable columns on existing rows are exactly B, E, F, G, I, K (never A, C, D, H, J)", () => {
    expect(gs).toMatch(/var EDITABLE_COLS = \{ B: true, E: true, F: true, G: true, I: true, K: true \};/);
  });
});

describe("secrets stay server-side", () => {
  const client = [...walk("components"), ...walk("app").filter((f) => !f.startsWith(path.join("app", "api")))].filter((f) => /\.(tsx?|css)$/.test(f));
  it("client code never reads server env or names a secret", () => {
    for (const f of client) {
      const s = read(f);
      // Server components under app/ (no "use client", not under components/) may use lib/server to check the
      // session; they still never read env directly or name a secret.
      const serverComponent = f.startsWith("app") && !/^\s*["']use client["']/.test(s);
      expect(s, f).not.toMatch(/process\.env\.(?!NODE_ENV|BM_BUILD_ID)/); // BM_BUILD_ID: public build id
      expect(s, f).not.toMatch(/API_TOKEN|WRITE_TOKEN|SESSION_SECRET|DASHBOARD_PASSCODE|NOTIFY_SECRET|VAPID_PRIVATE|KV_REST_API|APPS_SCRIPT_URL|SERVICE_ROLE|SUPABASE_SECRET/);
      if (!serverComponent) expect(s, f).not.toMatch(/@\/lib\/server\//);
    }
  });
  it("no NEXT_PUBLIC_ variables and no dangerouslySetInnerHTML anywhere", () => {
    for (const f of [...client, ...walk("lib").filter((x) => x.endsWith(".ts") && !x.endsWith(".test.ts"))]) {
      const s = read(f);
      expect(s, f).not.toMatch(/NEXT_PUBLIC_/);
      expect(s, f).not.toMatch(/dangerouslySetInnerHTML/);
    }
  });
  it("the service worker never caches data or pages: only /_next/static code and the offline page", () => {
    const sw = read("public/sw.js");
    expect(sw).toMatch(/url\.pathname\.startsWith\("\/api\/"\)\) return;/); // API (data) is never touched
    expect(sw).toMatch(/req\.mode === "navigate"[\s\S]{0,200}fetch\(req\)\.catch\(\(\) => caches\.match\(OFFLINE_URL\)\)/); // pages: network only, offline page on failure
    const puts = sw.match(/\.put\(/g) ?? [];
    expect(puts).toHaveLength(1);
    expect(sw.slice(0, sw.indexOf(".put(")).lastIndexOf('url.pathname.startsWith("/_next/static/")')).toBeGreaterThan(-1); // the only cache write is for hashed static files
    expect(sw).toMatch(/addAll\(\[OFFLINE_URL, "\/icons\/icon-192-v2\.png"\]\)/); // icon renamed v2 (7 Dec) so phones fetch the new logo
  });
  it(".env files are ignored except the example", () => {
    const gi = read(".gitignore");
    expect(gi).toMatch(/^\.env\*/m);
    expect(gi).toMatch(/^!\.env\.example/m);
    for (const line of read(".env.example").split("\n").filter((l) => /^[A-Z_]+=/.test(l))) {
      const v = line.split("=")[1];
      expect(v, line).toMatch(/^(replace|https:\/\/(script\.google\.com\/macros\/s\/REPLACE_ME|replace-me)|mailto:you@example\.com|Vishu|false|true|45|22:00|08:00)/);
    }
  });
});

describe("proxy (middleware) access rules", () => {
  it("only sign-in, session, notify-check and version are open; reads go to handlers that check the viewer; sheet changes need the passcode", () => {
    const mw = read("proxy.ts");
    expect(mw).toContain(String.raw`const PUBLIC_API = [/^\/api\/fx$/, /^\/api\/session$/, /^\/api\/notify\/check$/, /^\/api\/auth\/(email|verify|google|signout|challenge)$/, /^\/api\/version$/, /^\/api\/cron\/daily$/];`);
    expect(mw).toContain(String.raw`const PUBLIC_READ_API = [/^\/api\/transactions$/, /^\/api\/push\/config$/, /^\/api\/activity$/];`);
    expect(mw).toContain(String.raw`const ACCOUNT_API = [/^\/api\/profile(\/upi)?$/, /^\/api\/account\/link-sheet$/, /^\/api\/expenses(\/import)?$/, /^\/api\/sources$/, /^\/api\/account(\/export)?$/, /^\/api\/feedback$/, /^\/api\/budget$/, /^\/api\/income$/, /^\/api\/accounts$/, /^\/api\/onetime$/];`);
    expect(mw).toMatch(/req\.method === "GET" && PUBLIC_READ_API/);
    expect(mw).toMatch(/signedIn && ACCOUNT_API/);
    // Splits/groups/write-off/push changes are not account routes: only the passcode session passes them.
    expect(mw).not.toMatch(/ACCOUNT_API = [^\n]*(splits|groups|push|writeoff)/);
  });
});
