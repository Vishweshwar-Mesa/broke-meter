import { describe, expect, it } from "vitest";
import { checkNonce, leadingZeroBits, solve } from "./pow";
import { checkChallenge, issueChallenge, POW_BITS } from "./server/authHandlers";
import { getEnv } from "./server/env";

describe("proof of work for sign-in codes", () => {
  it("counts leading zero bits", () => {
    expect(leadingZeroBits(new Uint8Array([0, 0, 0x0f]))).toBe(20);
    expect(leadingZeroBits(new Uint8Array([0x80]))).toBe(0);
  });
  it("solves and checks a small puzzle", async () => {
    const n = await solve("abc", 10);
    expect(checkNonce("abc", n, 10)).toBe(true);
    expect(checkNonce("abc", -1, 10)).toBe(false);
  });
  it("a signed challenge works once, then is refused; forged, expired and unsolved ones are refused", async () => {
    const env = getEnv({ SESSION_SECRET: "test-secret" });
    const now = Date.now();
    const c = issueChallenge("test-secret", now);
    const n = await solve(c, POW_BITS);
    expect(await checkChallenge(env, c, n, now)).toBe(true);
    expect(await checkChallenge(env, c, n, now)).toBe(false); // replay
    const forged = c.replace(/.$/, (x) => (x === "a" ? "b" : "a"));
    expect(await checkChallenge(env, forged, n, now)).toBe(false);
    const old = issueChallenge("test-secret", now - 10 * 60_000);
    expect(await checkChallenge(env, old, await solve(old, POW_BITS), now)).toBe(false);
    const c2 = issueChallenge("test-secret", now);
    expect(await checkChallenge(env, c2, 0, now)).toBe(checkNonce(c2, 0, POW_BITS));
    expect(await checkChallenge(getEnv({}), c2, 0, now)).toBe(false); // no secret → never
  }, 60000);
});
