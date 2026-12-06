import { describe, expect, it } from "vitest";
import { getEnv } from "./env";
import { signSession, verifySession } from "./session";

describe("device unlocks", () => {
  it("changing the passcode logs out every device", async () => {
    const before = getEnv({ SESSION_SECRET: "s".repeat(32), DASHBOARD_PASSCODE: "old-pass" });
    const after = getEnv({ SESSION_SECRET: "s".repeat(32), DASHBOARD_PASSCODE: "new-pass" });
    const token = await signSession(before.sessionSecret);
    expect(await verifySession(token, before.sessionSecret)).toBe(true);
    expect(await verifySession(token, after.sessionSecret)).toBe(false);
  });
});
