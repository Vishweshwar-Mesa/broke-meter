/**
 * Data access for the API routes. Two implementations of the same contract:
 *  - AppsScriptBackend: the real web app (doGet / doPost). URL and tokens come from server env only.
 *  - FakeSheetBackend: an in-memory copy of the SYNTHETIC fixture that behaves like doPost (W0, W3,
 *    W4, W6, read-back, pendingMirror), used when USE_FIXTURE=true and in tests.
 * Neither logs sheet data; errors carry a short code only.
 */
import { z } from "zod";
import { FIXTURE_SHEET } from "../fixtures/sheet";
import { SPLITS_COLS } from "../layout";
import { ctxFromSplits, planAction, publicPlan, validateAppends, validatePlanCells, type Expected, type PublicPlan } from "../planner";
import { SheetResponseSchema, type SheetResponse } from "../schema";
import { toPaise } from "../money";
import type { ServerEnv } from "./env";

export type WriteBody = {
  action: string;
  dryRun: boolean;
  idempotencyKey?: string;
  expected: Expected[];
  payload: Record<string, unknown>;
};

export const WriteResponseSchema = z.object({
  ok: z.boolean(),
  code: z.number().optional(),
  error: z.string().optional(),
  message: z.string().optional(),
  dryRun: z.boolean().optional(),
  applied: z.boolean().optional(),
  replayed: z.boolean().optional(),
  plan: z.unknown().optional(),
  rows: z.array(z.object({ row: z.number(), v: z.array(z.unknown()) })).optional(),
  conflicts: z.array(z.unknown()).optional(),
  writesPaused: z.boolean().optional(),
  rolledBack: z.boolean().optional(),
});
export type WriteResponse = z.infer<typeof WriteResponseSchema>;

export interface Backend {
  readonly source: "live" | "fixture";
  read(): Promise<SheetResponse>;
  write(body: WriteBody): Promise<WriteResponse>;
}

export class UpstreamError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const READ_TIMEOUT_MS = 15000;
const WRITE_TIMEOUT_MS = 30000;

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new UpstreamError(e instanceof Error && e.name === "TimeoutError" ? "upstream_timeout" : "upstream_unreachable");
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // An HTML page usually means the web app's access isn't "Anyone" or the URL is wrong.
    throw new UpstreamError("upstream_not_json");
  }
}

export class AppsScriptBackend implements Backend {
  readonly source = "live" as const;
  constructor(private env: Pick<ServerEnv, "appsScriptUrl" | "apiToken" | "writeToken">) {}

  async read(): Promise<SheetResponse> {
    if (!this.env.appsScriptUrl || !this.env.apiToken) throw new UpstreamError("not_configured");
    const url = `${this.env.appsScriptUrl}?token=${encodeURIComponent(this.env.apiToken)}`;
    const body = (await fetchJson(url, { method: "GET" }, READ_TIMEOUT_MS)) as { error?: string; ok?: boolean };
    if (body && body.error === "unauthorized") throw new UpstreamError("upstream_unauthorized");
    if (!body || body.ok !== true) throw new UpstreamError("upstream_read_failed");
    const parsed = SheetResponseSchema.safeParse(body);
    if (!parsed.success) throw new UpstreamError("bad_shape");
    return parsed.data;
  }

  async write(body: WriteBody): Promise<WriteResponse> {
    if (!this.env.appsScriptUrl || !this.env.writeToken) throw new UpstreamError("not_configured");
    const raw = await fetchJson(
      this.env.appsScriptUrl,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, token: this.env.writeToken }) },
      WRITE_TIMEOUT_MS,
    );
    const parsed = WriteResponseSchema.safeParse(raw);
    if (!parsed.success) throw new UpstreamError("bad_shape");
    return parsed.data;
  }
}

/* ------------------------------------------------------------------ In-memory fake */

const COL_INDEX = Object.fromEntries(SPLITS_COLS.map((c, i) => [c, i])) as Record<string, number>;
const MIRROR_TTL_MS = 24 * 3600 * 1000;

export class FakeSheetBackend implements Backend {
  readonly source = "fixture" as const;
  state: SheetResponse;
  writesEnabled: boolean;
  private idem = new Map<string, WriteResponse>();
  /** Test hook: corrupt a value on its way into the sheet to exercise read-back + rollback (W9/W11). */
  tamper: ((row: number, col: string, v: unknown) => unknown) | null = null;
  writeCount = 0;

  constructor(opts: { initial?: SheetResponse; writesEnabled: boolean; now?: () => Date }) {
    this.state = structuredClone(opts.initial ?? FIXTURE_SHEET);
    this.writesEnabled = opts.writesEnabled;
    this.now = opts.now ?? (() => new Date());
  }
  private now: () => Date;

  async read(): Promise<SheetResponse> {
    const now = this.now().getTime();
    const s = structuredClone(this.state);
    s.fetchedAt = new Date(now).toISOString();
    s.writesEnabled = this.writesEnabled;
    s.pendingMirror = s.pendingMirror.filter((m) => now - Date.parse(m.at) < MIRROR_TTL_MS);
    return s;
  }

  async write(body: WriteBody): Promise<WriteResponse> {
    if (!this.writesEnabled) return { ok: false, code: 403, error: "writes_disabled", message: "Writes are off" };
    const dryRun = body.dryRun !== false;
    const key = body.idempotencyKey;
    if (!dryRun && (typeof key !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(key))) return { ok: false, code: 400, error: "idempotency_key_missing" };
    if (!dryRun && key && this.idem.has(key)) return { ...this.idem.get(key)!, replayed: true };

    const res = planAction(
      { action: body.action, payload: body.payload, expected: body.expected },
      ctxFromSplits(this.splitRows(), this.state.transactions.map((t) => ({ row: t.row, amountP: toPaise(t.v[1]) }))),
    );
    if (!res.ok) {
      const r = { ...res } as WriteResponse;
      if (res.code === 409) r.message = "This row changed. Refresh and review again.";
      return r;
    }
    if (dryRun) return { ok: true, dryRun: true, plan: publicPlan(res.plan) };

    const existing: Record<number, boolean> = {};
    for (const c of res.plan.cells) existing[c.row] = true;
    const gate = res.plan.cells.length || !res.plan.appends.length ? validatePlanCells(res.plan.cells, existing) : null;
    if (gate) return { ok: false, code: 422, error: gate };
    const gate2 = validateAppends(res.plan.appends);
    if (gate2) return { ok: false, code: 422, error: gate2 };

    const previous = res.plan.cells.map((c) => ({ c, value: this.cell(c.row, c.col) }));
    for (const { c } of previous) {
      if (this.formulaAt(c.row, c.col)) return { ok: false, code: 422, error: "formula_cell" };
    }
    for (const { c } of previous) {
      const stored = typeof c.write === "string" && c.write.startsWith("'") ? c.write.slice(1) : c.write;
      this.setCell(c.row, c.col, this.tamper ? this.tamper(c.row, c.col, stored) : stored);
      this.writeCount++;
    }
    // add_split: append rows after the last row (like Sheet.appendRow); E/G as numbers, A as the date string.
    const appended: number[] = [];
    for (const a of res.plan.appends) {
      const row = Math.max(1, ...this.state.splits.map((s) => s.row)) + 1;
      const v = a.write.map((x) => (typeof x === "string" && x.startsWith("'") ? x.slice(1) : x)) as never[];
      this.state.splits.push({ row, v, f: { B: false, F: false, G: false, K: false } } as never);
      appended.push(row);
      this.writeCount++;
    }
    this.recalc();
    const mismatch =
      res.plan.cells.some((c) => String(this.cell(c.row, c.col)) !== String(c.after)) ||
      res.plan.verify.some((x) => Math.abs(Math.round(Number(this.cell(x.row, x.col)) * 100) - x.expectPaise) > 1);
    if (mismatch) {
      for (const p of previous) this.setCell(p.c.row, p.c.col, p.value);
      this.recalc();
      this.writesEnabled = false; // W11
      return { ok: false, code: 500, error: "readback_failed", rolledBack: true, writesPaused: true, message: "Writes paused, check the log" };
    }
    const at = this.now().toISOString();
    for (const r of res.plan.rows) if (r.mirror && r.row !== null) this.state.pendingMirror.push({ row: r.row, at, F: r.F ?? 0 });
    const result: WriteResponse = {
      ok: true,
      applied: true,
      plan: publicPlan(res.plan) as PublicPlan,
      rows: [...new Set([...res.plan.cells.map((c) => c.row), ...appended])].map((row) => ({ row, v: [...this.rowOf(row)!.v] })),
    };
    if (key) this.idem.set(key, result);
    return result;
  }

  private splitRows() {
    return this.state.splits.map((s) => ({ row: s.row, v: s.v as unknown[], formula: s.f }));
  }
  private rowOf(row: number) {
    return this.state.splits.find((s) => s.row === row);
  }
  private cell(row: number, col: string): unknown {
    return this.rowOf(row)?.v[COL_INDEX[col]];
  }
  private setCell(row: number, col: string, v: unknown) {
    const r = this.rowOf(row);
    if (r) r.v[COL_INDEX[col]] = v as never;
  }
  private formulaAt(row: number, col: string): boolean {
    const f = this.rowOf(row)?.f as Record<string, boolean> | undefined;
    return !!f?.[col];
  }
  /** Formula G = E − F, like the sheet would recompute. */
  private recalc() {
    for (const s of this.state.splits) {
      if (s.f.G) s.v[6] = Math.round((Number(s.v[4]) - Number(s.v[5])) * 100) / 100;
    }
  }
}

let fixtureSingleton: FakeSheetBackend | null = null;

/** The backend for this request: live Apps Script, or one shared in-memory fixture per server process. */
export function getBackend(env: ServerEnv): Backend {
  // Sample data must never be served on the live site.
  if (env.useFixture && process.env.VERCEL_ENV === "production") throw new Error("fixture_in_production");
  if (env.useFixture) {
    if (!fixtureSingleton) fixtureSingleton = new FakeSheetBackend({ writesEnabled: env.writesEnabled });
    return fixtureSingleton;
  }
  return new AppsScriptBackend(env);
}

/** Test hook. */
export function setFixtureBackend(b: FakeSheetBackend | null): void {
  fixtureSingleton = b;
}
