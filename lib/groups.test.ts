import { describe, expect, it } from "vitest";
import { applyGroupOp, type Group } from "./groups";

const T = "2026-11-16T00:00:00.000Z";
const run = (gs: Group[], ...ops: Parameters<typeof applyGroupOp>[1][]) =>
  ops.reduce<Group[]>((acc, op) => {
    const r = applyGroupOp(acc, op, T);
    if (!r.ok) throw new Error(r.error);
    return r.groups;
  }, gs);

describe("groups", () => {
  it("create, rename, assign (moves between groups), unassign, delete", () => {
    let g = run([], { op: "create", id: "g1", name: "  Flat " }, { op: "create", id: "g2", name: "Goa trip" });
    expect(g.map((x) => x.name)).toEqual(["Flat", "Goa trip"]);
    g = run(g, { op: "assign", id: "g1", bill: "t8" }, { op: "assign", id: "g2", bill: "t8" });
    expect(g.find((x) => x.id === "g1")!.bills).toEqual([]);
    expect(g.find((x) => x.id === "g2")!.bills).toEqual(["t8"]);
    g = run(g, { op: "rename", id: "g2", name: "Goa 2026" }, { op: "unassign", bill: "t8" }, { op: "delete", id: "g1" });
    expect(g).toEqual([{ id: "g2", name: "Goa 2026", createdAt: T, bills: [] }]);
  });
  it("refuses blank, too-long and duplicate names, and unknown groups", () => {
    expect(applyGroupOp([], { op: "create", id: "x", name: "   " }, T)).toEqual({ ok: false, error: "group_name_invalid" });
    expect(applyGroupOp([], { op: "create", id: "x", name: "x".repeat(41) }, T)).toEqual({ ok: false, error: "group_name_invalid" });
    const g = run([], { op: "create", id: "g1", name: "Flat" });
    expect(applyGroupOp(g, { op: "create", id: "g2", name: "flat" }, T)).toEqual({ ok: false, error: "group_name_taken" });
    expect(applyGroupOp(g, { op: "assign", id: "nope", bill: "t1" }, T)).toEqual({ ok: false, error: "group_missing" });
  });
});
