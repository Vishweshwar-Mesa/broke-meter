import { describe, expect, it } from "vitest";
import { FREE_DB_BYTES, handleDaily, healthMessage } from "./cronHandlers";
import { getEnv } from "./env";

const base = { accounts: 3, newAccounts: 1, imports: 2, importedRows: 140, feedback: 1, brokenSheets: 0, signinFails: 0, importFails: 0, emailFails: 0, dbBytes: 10 * 1024 * 1024 };

describe("owner's daily pilot summary", () => {
  it("all good", () => {
    const m = healthMessage(base);
    expect(m.title).toBe("Pilot: all good");
    expect(m.body).toBe("3 accounts (+1 new) · 2 imports (140 expenses) · 1 feedback · database 2.0% of free");
    expect(m.risk).toBe(false);
  });
  it("problems are named", () => {
    const m = healthMessage({ ...base, signinFails: 4, brokenSheets: 1 });
    expect(m.title).toBe("Pilot: 2 things to check");
    expect(m.body).toContain("4 wrong sign-in codes, 1 sheet connection failing");
  });
  it("database at risk at 80% of the free plan", () => {
    const m = healthMessage({ ...base, dbBytes: Math.ceil(FREE_DB_BYTES * 0.82) });
    expect([m.title, m.risk]).toEqual(["Database at 82% of the free plan", true]);
  });
  it("only Vercel's cron (with the secret) can run it", async () => {
    const req = (auth?: string) => new Request("https://x/api/cron/daily", { headers: auth ? { authorization: auth } : {} });
    expect((await handleDaily(req(), getEnv({}), "s3cret")).status).toBe(401);
    expect((await handleDaily(req("Bearer nope"), getEnv({}), "s3cret")).status).toBe(401);
    expect((await handleDaily(req("Bearer s3cret"), getEnv({}), "")).status).toBe(401); // no secret configured → never
    expect((await handleDaily(req("Bearer s3cret"), getEnv({}), "s3cret")).status).toBe(200);
  });
});
