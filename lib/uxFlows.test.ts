/**
 * UX, 7 Dec: Undo after "Count this as", and the back gesture closing sheets / tabs in the right order.
 * The back stack runs against a small fake history (no DOM in these tests).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterCountAs, countAsOf, saveCountAs, type CountAs } from "@/components/data/countAs";
import type { Txn } from "./model";

const base = { row: 9, date: "2026-12-05", merchant: "YesMadam", amountP: 200000, mineP: 200000, category: "personal care" } as unknown as Txn;

describe("count as: undo puts back exactly what was there", () => {
  const bodies: unknown[] = [];
  beforeEach(() => {
    bodies.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => (bodies.push(JSON.parse(init.body)), new Response("{}"))));
  });
  afterEach(() => vi.unstubAllGlobals());

  const all: CountAs[] = ["normal", "one_time", "regular", "family"];
  for (const from of all)
    for (const to of all) {
      if (from === to) continue;
      it(`${from} → ${to} → undo`, async () => {
        const start = afterCountAs(base, from);
        expect(countAsOf(start)).toBe(from);
        const after = afterCountAs(start, to);
        expect(countAsOf(after)).toBe(to);
        bodies.length = 0;
        expect(await saveCountAs(after, from)).toBe(true);
        // Undo saves something whenever the choice differs, and never touches another merchant.
        expect(bodies.length).toBeGreaterThan(0);
        for (const b of bodies as Array<{ merchant?: string }>) if (b.merchant !== undefined) expect(b.merchant).toBe("YesMadam");
      });
    }
});

describe("back stack", () => {
  type Entry = { state: unknown };
  let entries: Entry[];
  let idx: number;
  let listeners: Array<(e: { state: unknown }) => void>;
  let pending: Array<() => void>;
  beforeEach(async () => {
    entries = [{ state: null }];
    idx = 0;
    listeners = [];
    pending = [];
    const history = {
      get state() {
        return entries[idx]!.state;
      },
      pushState(state: unknown) {
        entries = entries.slice(0, idx + 1).concat({ state });
        idx++;
      },
      replaceState(state: unknown) {
        entries[idx] = { state };
      },
      back() {
        // async, like the browser
        pending.push(() => {
          if (idx === 0) return;
          idx--;
          for (const l of listeners) l({ state: entries[idx]!.state });
        });
      },
    };
    vi.stubGlobal("window", { history, location: { href: "/" }, addEventListener: (_: string, f: (e: { state: unknown }) => void) => listeners.push(f) });
    vi.resetModules();
  });
  afterEach(() => vi.unstubAllGlobals());
  const flush = () => {
    while (pending.length) pending.shift()!();
  };
  const userBack = () => {
    idx--;
    for (const l of listeners) l({ state: entries[idx]!.state });
  };

  it("back closes the newest layer first, then the next", async () => {
    const { pushLayer } = await import("@/components/ui/backStack");
    const closed: string[] = [];
    pushLayer(() => closed.push("tab"));
    pushLayer(() => closed.push("sheet"));
    userBack();
    expect(closed).toEqual(["sheet"]);
    userBack();
    expect(closed).toEqual(["sheet", "tab"]);
  });

  it("closing with a button removes its entry without closing the layer under it", async () => {
    const { pushLayer } = await import("@/components/ui/backStack");
    const closed: string[] = [];
    pushLayer(() => closed.push("tab"));
    const release = pushLayer(() => closed.push("sheet"));
    release();
    flush();
    expect(closed).toEqual([]);
    expect(idx).toBe(1);
    userBack();
    expect(closed).toEqual(["tab"]);
  });

  it("a layer released under another one is skipped later, never closed twice", async () => {
    const { pushLayer } = await import("@/components/ui/backStack");
    const closed: string[] = [];
    const releaseTab = pushLayer(() => closed.push("tab"));
    pushLayer(() => closed.push("sheet"));
    releaseTab();
    flush();
    userBack();
    expect(closed).toEqual(["sheet"]);
    userBack();
    expect(closed).toEqual(["sheet"]);
  });
});
