import { describe, expect, it } from "vitest";
import { BRAND, pushTitle } from "./brand";

describe("brand", () => {
  it("has the section-0 identity", () => {
    expect(BRAND.name).toBe("Broke Meter");
    expect(BRAND.shortName).toBe("Broke Meter");
  });
  it("prefixes push titles with the app name", () => {
    expect(pushTitle("3 splits need a name")).toBe("Broke Meter: 3 splits need a name");
    expect(pushTitle("  ")).toBe("Broke Meter");
  });
});
