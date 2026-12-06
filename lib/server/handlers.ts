/**
 * API route logic as plain Request → Response functions (the files under app/api are thin wrappers).
 * Dependencies are injectable so tests run them end to end against the in-memory fake sheet.
 */
import { istDate } from "../dates";
import { z } from "zod";
import { toPaise } from "../money";
import { expectedFor, planAction, ctxFromSplits, MAX_ROWS_PER_ACTION } from "../planner";
import { FakeSheetBackend, getBackend, UpstreamError, type Backend } from "./backend";
import { getEnv, type ServerEnv } from "./env";
import { getStore, type Store } from "./store";
import { rowIdentity, updateWriteOffs } from "../writeoffs";
import { applyGroupOp, type GroupOp } from "../groups";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { clientKey, rateLimit, sharedRateLimit } from "./rateLimit";
import { clearSessionCookie, safeEqual, sessionCookie, signSession } from "./session";
import { canViewSheet, isSheetOwner, requireOwner, resolveViewer, type Viewer, type ViewerResolver } from "./viewer";
import { readAccountData } from "./dbData";
import { readAccounts, readPlan } from "./budgetHandlers";
import { readMerchantTags, readOneTime } from "./oneTimeHandlers";
import { SHARE_HOURS, signShare } from "./share";
import { RecurringSchema, SplitTemplateSchema, applyRecurringOp, type RecurringOp } from "../splitwise";
import { accountsEnabled } from "./supabase";
import { readOwnSheet, sheetClaimed, sheetConnectionOf, sheetErrorMessage } from "./sourceHandlers";

/** What the client needs to know about the signed-in account (never another account's data). */
function accountOf(v: Viewer) {
  if (v.kind === "app" || (v.kind === "sheet" && v.profile)) return { name: v.profile!.display_name, handle: v.profile!.handle, email: v.email, mode: v.profile!.data_source, upi: v.profile!.upi_id ?? null };
  // Signed in on a passcode device but the account isn't linked yet: offer to link it (passcode again).
  if (v.kind === "sheet" && v.userId) return { name: "", handle: null, email: v.email, mode: "unlinked" as const };
  return null;
}

export type Deps = { env?: ServerEnv; backend?: Backend; now?: () => number; store?: Store; viewer?: ViewerResolver };

const deps = (d: Deps = {}) => {
  const env = d.env ?? getEnv();
  return { env, backend: d.backend ?? getBackend(env), now: d.now ?? Date.now, store: d.store ?? getStore(env), viewer: d.viewer ?? resolveViewer };
};

const UPSTREAM_MESSAGES: Record<string, string> = {
  not_configured: "The sheet connection isn't configured yet.",
  upstream_timeout: "The sheet took too long to answer. Try again.",
  upstream_unreachable: "Couldn't reach the sheet. Try again.",
  upstream_not_json: "The sheet connection returned a web page instead of data. Check the Apps Script deployment.",
  upstream_unauthorized: "The sheet rejected the app's token. Check API_TOKEN / WRITE_TOKEN.",
  upstream_read_failed: "The sheet couldn't be read. Try again.",
  bad_shape: "The sheet returned data in an unexpected shape.",
};

function upstreamError(e: unknown): Response {
  const code = e instanceof UpstreamError ? e.code : "upstream_unreachable";
  console.error(`upstream error: ${code}`); // code only, never data
  return errorJson(502, code, UPSTREAM_MESSAGES[code] ?? "Something went wrong reaching the sheet.");
}

/** Sample balances for the demo (made up, like the rest of the demo data). */
const DEMO_ACCOUNTS = (today: string) => ({
  version: 1 as const,
  updatedAt: "",
  accounts: [
    { id: "savings", name: "Savings account", kind: "bank" as const, balanceP: 8642050, asOf: today, source: "statement" as const },
    { id: "wallet", name: "UPI Lite", kind: "wallet" as const, balanceP: 120000, asOf: today, source: "manual" as const },
    { id: "cash", name: "Cash", kind: "cash" as const, balanceP: 350000, asOf: "2026-10-10", source: "manual" as const },
    { id: "card", name: "Credit card", kind: "credit" as const, balanceP: 1874567, asOf: today, source: "manual" as const },
  ],
});

/* ------------------------------------------------------------------ GET /api/transactions */

/** Public (view-only): no passcode. Rate limited so the link can't hammer the Apps Script quota. */
export async function handleTransactions(req: Request, d?: Deps): Promise<Response> {
  const { env, backend, now, store, viewer: resolve } = deps(d);
  // A loose per-network cap first (many phones can share one carrier IP), then the real cap per account.
  const net = rateLimit(`read-net:${clientKey(req)}`, READ_RATE.limit * READ_RATE.networkFactor, READ_RATE.windowMs, now());
  if (!net.ok) return errorJson(429, "rate_limited", "Too many refreshes. Wait a moment.", { retryAfterS: net.retryAfterS });
  let viewer: Viewer;
  try {
    viewer = await resolve(req, env);
  } catch {
    return errorJson(502, "accounts_unavailable", "Couldn't check your sign-in. Try again.");
  }
  const who = "userId" in viewer && viewer.userId ? `u:${viewer.userId}` : `ip:${clientKey(req)}`;
  const rl = rateLimit(`read:${who}`, READ_RATE.limit, READ_RATE.windowMs, now());
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many refreshes. Wait a moment.", { retryAfterS: rl.retryAfterS });
  if (viewer.kind === "needs_profile") return errorJson(409, "needs_profile", "Pick a name to finish setting up your account.");
  if (viewer.kind === "demo") {
    const data = await new FakeSheetBackend({ writesEnabled: false }).read();
    return json({
      ok: true,
      mode: "demo",
      account: null,
      accounts: DEMO_ACCOUNTS(istDate(new Date(now()))),
      source: "fixture",
      fetchedAt: data.fetchedAt,
      writes: { env: false, script: false, enabled: false, paused: false },
      authenticated: false,
      writeOffs: [],
      groups: [],
      config: { userName: "Vishu", mirrorGraceMinutes: env.mirrorGraceMinutes },
      data,
    });
  }
  if (viewer.kind === "app") {
    // The account's own Google Sheet, if connected (read-only); otherwise their data in the app's database.
    // No row → null. A failure to read or decrypt the connection must not look like an empty account (audit M8).
    let conn: Awaited<ReturnType<typeof sheetConnectionOf>>;
    try {
      conn = await sheetConnectionOf(env, viewer.userId);
    } catch {
      return errorJson(502, "sheet_connection_unreadable", "Couldn't read your Google Sheet connection. Try again; if it keeps failing, reconnect it in Your data.");
    }
    if (conn) {
      try {
        const data = await readOwnSheet(env, viewer.userId, conn);
        return json({
          ok: true,
          budget: await readPlan(viewer, store).catch(() => null),
          accounts: await readAccounts(viewer, store).catch(() => null),
          mode: "own_sheet",
          account: { ...accountOf(viewer)!, mode: "own_sheet" },
          source: "live",
          fetchedAt: data.fetchedAt,
          writes: { env: false, script: false, enabled: false, paused: false },
          authenticated: true,
          writeOffs: [],
          oneTime: await readOneTime(viewer, store).catch(() => []),
          merchantTags: await readMerchantTags(viewer, store).catch(() => ({})),
          groups: [],
          config: { userName: viewer.profile.display_name, mirrorGraceMinutes: env.mirrorGraceMinutes },
          data,
        });
      } catch (e) {
        const code = e instanceof UpstreamError ? e.code : "upstream_unreachable";
        return errorJson(502, code, `${sheetErrorMessage(code)} (Your data → Google Sheet)`);
      }
    }
    try {
      const data = await readAccountData(viewer.db, new Date(now()));
      return json({
        ok: true,
        budget: await readPlan(viewer, store).catch(() => null),
        accounts: await readAccounts(viewer, store).catch(() => null),
        mode: "app",
        account: accountOf(viewer),
        ownerSheetLinked: await sheetClaimed(env).catch(() => true),
        source: "live",
        fetchedAt: data.fetchedAt,
        writes: { env: false, script: false, enabled: false, paused: false },
        authenticated: true,
        writeOffs: [],
        oneTime: await readOneTime(viewer, store).catch(() => []),
        merchantTags: await readMerchantTags(viewer, store).catch(() => ({})),
        groups: [],
        config: { userName: viewer.profile.display_name, mirrorGraceMinutes: env.mirrorGraceMinutes },
        data,
      });
    } catch {
      return errorJson(502, "db_read_failed", "Couldn't load your data. Try again.");
    }
  }
  if (!canViewSheet(viewer, env)) return errorJson(401, "signed_out", "Sign in to see your dashboard.");
  const authenticated = isSheetOwner(viewer); // passcode on this device, or the signed-in owner account
  try {
    const [data, writeOffs, groups, budget, accounts, recurring, oneTime, merchantTags] = await Promise.all([backend.read(), store.writeOffs().catch(() => [] as string[]), store.groups().catch(() => []), store.budget().catch(() => null), store.accounts().catch(() => null), store.recurring().catch(() => []), store.oneTime().catch(() => [] as string[]), readMerchantTags(viewer, store).catch(() => ({}))]);
    return json({
      ok: true,
      budget,
      accounts,
      mode: "sheet",
      account: accountOf(viewer),
      source: backend.source,
      fetchedAt: data.fetchedAt,
      writes: writesState(env, data.writesEnabled),
      authenticated, // changes need the passcode; viewing does not
      shared: viewer.kind === "sheet" && viewer.shared ? viewer.shared : null, // opened from a view-only share link
      writeOffs, // app-only write-offs (row identities); the sheet is untouched
      oneTime, // app-only one-time flags (lib/oneTime.ts)
      merchantTags, // app-only merchant tags: regular / family (lib/spendTags.ts)
      groups, // Splitwise-style groups (app state)
      recurring, // repeating bills (app state; each month confirmed by hand)
      config: { userName: env.userName, mirrorGraceMinutes: env.mirrorGraceMinutes },
      data,
    });
  } catch (e) {
    return upstreamError(e);
  }
}

export const READ_RATE = { limit: 30, windowMs: 60_000, networkFactor: 5 };

/** W0/W11: writes need both the Vercel env and the Script Property; env on + script off = paused. */
export function writesState(env: ServerEnv, script: boolean) {
  return { env: env.writesEnabled, script, enabled: env.writesEnabled && script, paused: env.writesEnabled && !script };
}

/* ------------------------------------------------------------------ POST /api/splits/action */

const rows = z.array(z.number().int().min(2).max(1_000_000)).min(1).max(MAX_ROWS_PER_ACTION);
const common = {
  rows,
  dryRun: z.boolean(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9-]{8,100}$/).optional(),
};
export const ActionSchema = z
  .discriminatedUnion("action", [
    z.strictObject({ action: z.literal("set_name"), ...common, payload: z.strictObject({ name: z.string().max(200) }) }),
    z.strictObject({ action: z.literal("merge_names"), ...common, payload: z.strictObject({ name: z.string().max(200) }) }),
    z.strictObject({
      action: z.literal("set_paid"),
      ...common,
      rows: rows.length(1),
      payload: z.strictObject({ paid: z.union([z.number().finite(), z.string().max(30)]) }),
    }),
    // Splitwise-style splits (owner decision 2026-11-16). add_split takes no existing rows.
    z.strictObject({
      action: z.literal("add_split"),
      ...common,
      rows: z.array(z.number()).max(0),
      payload: z.strictObject({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        description: z.string().max(200),
        direction: z.enum(["owed_to_me", "i_owe"]),
        paidBy: z.string().max(200),
        txnRow: z.number().int().min(2).nullable().optional(),
        people: z.array(z.strictObject({ name: z.string().max(200), share: z.union([z.number().finite(), z.string().max(30)]), note: z.string().max(300).optional() })).min(1).max(50),
      }),
    }),
    z.strictObject({
      action: z.literal("edit_split"),
      ...common,
      payload: z.strictObject({
        changes: z.array(z.strictObject({ row: z.number().int().min(2), share: z.union([z.number().finite(), z.string().max(30)]).optional(), note: z.string().max(300).optional() })).min(1).max(50),
      }),
    }),
    z.strictObject({ action: z.literal("remove_from_split"), ...common, payload: z.strictObject({}) }),
  ])
  .refine((b) => b.dryRun || !!b.idempotencyKey, { message: "idempotencyKey required to apply", path: ["idempotencyKey"] })
  .refine((b) => new Set(b.rows).size === b.rows.length, { message: "duplicate rows", path: ["rows"] });
export type ActionRequest = z.infer<typeof ActionSchema>;

/** ~1 write per share: "Settle up" on a big bill sends one set_paid per row, so allow 40/min (spec said ~10). */
export const ACTION_RATE = { limit: 40, windowMs: 60_000 };

export async function handleSplitsAction(req: Request, d?: Deps): Promise<Response> {
  const { env, backend, now, store } = deps(d);
  const denied = await requireOwner(req, env, d?.viewer);
  if (denied) return denied;
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = rateLimit(`action:${clientKey(req)}`, ACTION_RATE.limit, ACTION_RATE.windowMs, now());
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many changes in a minute. Wait a moment.", { retryAfterS: rl.retryAfterS });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorJson(400, "bad_json");
  }
  const parsed = ActionSchema.safeParse(body);
  if (!parsed.success) return errorJson(400, "invalid_request", parsed.error.issues[0]?.message);
  const a = parsed.data;
  const resp = await runSplitsAction(a, env, backend, now, store);
  if (!a.dryRun) {
    // Action log (server-side): every attempted change, applied or refused. Previews are not logged.
    const body = (await resp.clone().json().catch(() => ({}))) as { ok?: boolean; error?: string; plan?: { cells?: Array<{ row: number; col: string; before: unknown; after: unknown }>; appends?: Array<{ values: unknown[] }> }; rows?: Array<{ row: number }>; replayed?: boolean };
    if (!body.replayed) {
      await store
        .logAction({
          action: a.action,
          ok: !!body.ok,
          summary: summarizeAction(a, body.plan),
          rows: [...new Set([...a.rows, ...(body.rows ?? []).map((r) => r.row)])],
          changes: (body.plan?.cells ?? []).map((c) => [c.row, c.col, c.before, c.after] as [number, string, unknown, unknown]),
          added: (body.plan?.appends ?? []).map((x) => [x.values[1], x.values[2], x.values[4]] as [unknown, unknown, unknown]),
          error: body.ok ? undefined : body.error,
          device: deviceOf(req),
        })
        .catch(() => console.error("action log write failed"));
    }
  }
  return resp;
}

/** One line for the action log. */
export function summarizeAction(a: ActionRequest, plan?: { cells?: Array<{ row: number; col: string; after: unknown }>; appends?: Array<{ values: unknown[] }> }): string {
  const p = a.payload as Record<string, unknown>;
  const n = a.rows.length;
  switch (a.action) {
    case "set_paid": {
      const k = plan?.cells?.find((c) => c.col === "K")?.after;
      return `Payment on row ${a.rows[0]}: paid so far ₹${p.paid}${k ? ` (${k})` : ""}`;
    }
    case "set_name":
      return `Named ${n} ${n === 1 ? "row" : "rows"} "${p.name}"`;
    case "merge_names":
      return `Merged ${n} ${n === 1 ? "row" : "rows"} into "${p.name}"`;
    case "add_split": {
      const people = (p.people as Array<{ name: string; share: unknown }>) ?? [];
      return `Added split "${p.description}" (${p.direction === "i_owe" ? `I owe ${p.paidBy}` : `${people.length} ${people.length === 1 ? "person" : "people"}`}${p.txnRow ? `, transaction row ${p.txnRow}` : ""})`;
    }
    case "edit_split":
      return `Edited split amounts/notes on ${n} ${n === 1 ? "row" : "rows"}`;
    case "remove_from_split":
      return `Removed ${n} ${n === 1 ? "person" : "people"} from a split (rows ${a.rows.join(", ")})`;
    default:
      return (a as { action: string }).action;
  }
}

async function runSplitsAction(a: ActionRequest, env: ServerEnv, backend: Backend, now: () => number, store: Store): Promise<Response> {
  if (!env.writesEnabled) return errorJson(403, "writes_disabled", "Writes are off");

  // W12: rows, D, E, F, G, K come from a fresh read, never from the client.
  let data;
  try {
    data = await backend.read();
  } catch (e) {
    return upstreamError(e);
  }
  if (!data.writesEnabled) return errorJson(403, "writes_paused", "Writes paused, check the log", { writes: writesState(env, false) });

  const byRow = new Map(data.splits.map((s) => [s.row, s]));
  const missing = a.rows.filter((r) => !byRow.has(r));
  if (missing.length) {
    return errorJson(409, "conflict", "This row changed. I've refreshed it, please review again.", { conflicts: missing.map((row) => ({ row, missing: true })) });
  }
  const expected = a.rows.map((r) => expectedFor({ row: r, v: byRow.get(r)!.v }));

  // Preview preflight with the TS mirror: reject obvious problems without a round trip. Applies go straight
  // to doPost (authoritative; it re-validates everything and answers idempotent replays of applied keys).
  const pre = a.dryRun
    ? planAction(
        { action: a.action, payload: a.payload, expected },
        ctxFromSplits(
          data.splits.map((s) => ({ row: s.row, v: s.v, formula: s.f })),
          data.transactions.map((t) => ({ row: t.row, amountP: toPaise(t.v[1]) })),
        ),
      )
    : null;
  if (pre && !pre.ok) return errorJson(pre.code, pre.error, messageFor(pre.error), pre.code === 409 ? { conflicts: pre.conflicts } : {});

  let res;
  try {
    res = await backend.write({ action: a.action, dryRun: a.dryRun, idempotencyKey: a.idempotencyKey, expected, payload: a.payload });
  } catch (e) {
    return upstreamError(e);
  }
  if (res.ok) {
    if (res.applied && !res.replayed) {
      // Remember the rows I edited so the notifier never pings me about my own change.
      const touched = [...a.rows, ...(res.rows ?? []).map((r) => r.row)];
      await store.recordOwnEdits([...new Set(touched)], now()).catch(() => console.error("own-edit record failed"));
    }
    return json({ ok: true, dryRun: !!res.dryRun, applied: !!res.applied, replayed: !!res.replayed, plan: res.plan, rows: res.rows ?? [] });
  }
  const code = res.code === 401 ? 502 : res.code && res.code >= 400 && res.code < 600 ? res.code : 500;
  const error = res.code === 401 ? "upstream_unauthorized" : res.error ?? "write_failed";
  return errorJson(code, error, res.message ?? messageFor(error), {
    ...(res.conflicts ? { conflicts: res.conflicts } : {}),
    ...(res.writesPaused ? { writesPaused: true, rolledBack: !!res.rolledBack } : {}),
  });
}

const MESSAGES: Record<string, string> = {
  conflict: "This row changed. I've refreshed it, please review again.",
  busy: "The sheet is busy, try again in a moment.",
  writes_disabled: "Writes are off",
  name_blank: "Enter a name.",
  name_too_long: "Names can be at most 60 characters.",
  name_control_chars: "That name contains characters that can't be saved.",
  no_change: "Nothing to change.",
  paid_negative: "The amount can't be negative.",
  paid_exceeds_share: "That's more than this person's share.",
  paid_not_a_number: "Enter an amount in rupees.",
  formula_cell: "That cell is a formula in the sheet, so the app won't overwrite it.",
  merge_needs_named_rows: "Only named rows can be merged.",
  readback_failed: "Writes paused, check the log",
  shares_exceed_bill: "Those shares add up to more than the bill.",
  share_below_paid: "That's less than this person has already paid.",
  share_invalid: "Each share must be more than ₹0.",
  has_payments: "This person has already paid something, so they can't be removed. Set their payment to Pending first.",
  i_owe_one_row: "When someone else paid, only your own share is recorded.",
  txn_missing: "That transaction isn't in the sheet any more. Refresh.",
  description_blank: "Give the bill a description.",
  people_missing: "Add at least one person.",
  row_removed: "This person was already removed from the split.",
  write_failed: "Writes paused, check the log",
  upstream_unauthorized: UPSTREAM_MESSAGES.upstream_unauthorized,
};

function messageFor(error: string): string | undefined {
  return MESSAGES[error];
}

/* ------------------------------------------------------------------ POST /api/splits/writeoff */

const WriteOffSchema = z.strictObject({ rows: z.array(z.number().int().min(2)).min(1).max(200), undo: z.boolean() });

/**
 * App-only write-off (owner decision): treat these Splits rows as settled inside the app. Never writes the
 * sheet (so Instinct doesn't mirror paybacks that never happened). Session + CSRF; identities derived
 * from a fresh read, never from the client.
 */
export async function handleWriteOff(req: Request, d?: Deps): Promise<Response> {
  const { env, backend, now, store } = deps(d);
  const denied = await requireOwner(req, env, d?.viewer);
  if (denied) return denied;
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = rateLimit(`action:${clientKey(req)}`, ACTION_RATE.limit, ACTION_RATE.windowMs, now());
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many changes in a minute. Wait a moment.");
  const parsed = WriteOffSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_request");
  let data;
  try {
    data = await backend.read();
  } catch (e) {
    return upstreamError(e);
  }
  const byRow = new Map(data.splits.map((s) => [s.row, s]));
  const missing = parsed.data.rows.filter((r) => !byRow.has(r));
  if (missing.length) return errorJson(409, "conflict", "This bill changed. Refresh and try again.");
  const ids = parsed.data.rows.map((r) => rowIdentity({ row: r, v: byRow.get(r)!.v }));
  let next: string[];
  try {
    next = await store.updateWriteOffs((cur) => updateWriteOffs(cur, ids, parsed.data.undo));
  } catch {
    return errorJson(503, "busy", "Another change is saving. Try again in a moment.");
  }
  await store
    .logAction({
      action: parsed.data.undo ? "undo_write_off" : "write_off",
      ok: true,
      summary: `${parsed.data.undo ? "Undid write-off of" : "Wrote off"} ${parsed.data.rows.length} ${parsed.data.rows.length === 1 ? "share" : "shares"} (app only; sheet unchanged)`,
      rows: parsed.data.rows,
      device: deviceOf(req),
    })
    .catch(() => console.error("action log write failed"));
  return json({ ok: true, writeOffs: next });
}

/* ------------------------------------------------------------------ /api/session */

export const LOGIN_RATE = { limit: 5, windowMs: 60_000 };

export async function handleLogin(req: Request, d?: Deps): Promise<Response> {
  const { env, now } = deps(d);
  if (!env.passcode || !env.sessionSecret) return errorJson(500, "not_configured", "Set DASHBOARD_PASSCODE and SESSION_SECRET.");
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  // Shared across all server instances, plus a daily cap per network (audit M4).
  const rl = await sharedRateLimit(`login:${clientKey(req)}`, LOGIN_RATE.limit, LOGIN_RATE.windowMs, env, now());
  const day = rl.ok ? await sharedRateLimit(`login-day:${clientKey(req)}`, 30, 24 * 3600_000, env, now()) : rl;
  if (!day.ok) return errorJson(429, "rate_limited", "Too many attempts today. Try again tomorrow.", { retryAfterS: day.retryAfterS });
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many attempts. Wait a minute.", { retryAfterS: rl.retryAfterS });
  if (accountsEnabled(env) && (await sheetClaimed(env).catch(() => true)))
    return errorJson(403, "passcode_off", "Passcode unlock is turned off. The owner signs in with their account.");
  let passcode = "";
  try {
    const b = (await req.json()) as { passcode?: unknown };
    passcode = typeof b.passcode === "string" ? b.passcode.slice(0, 200) : "";
  } catch {
    return errorJson(400, "bad_json");
  }
  const store = d?.store ?? getStore(env);
  if (!safeEqual(passcode, env.passcode)) {
    await store.logAction({ action: "unlock", ok: false, summary: "Unlock attempt with a wrong passcode", error: "wrong_passcode", device: deviceOf(req) }).catch(() => {});
    return errorJson(401, "wrong_passcode", "That passcode didn't work.");
  }
  await store.logAction({ action: "unlock", ok: true, summary: "Unlocked changes on this device (90 days)", device: deviceOf(req) }).catch(() => {});
  const token = await signSession(env.sessionSecret, now());
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, env.production) });
}

export async function handleLogout(req: Request, d?: Deps): Promise<Response> {
  const { env } = deps(d);
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(env.production) });
}

export async function handleSessionStatus(req: Request, d?: Deps): Promise<Response> {
  const { env } = deps(d);
  const v = await (d?.viewer ?? resolveViewer)(req, env).catch(() => ({ kind: "anon" }) as Viewer);
  return json({ ok: true, authenticated: !!env.sessionSecret && isSheetOwner(v) });
}

/* ------------------------------------------------------------------ GET /api/activity */

/** Action log, newest first (public read like the rest of the view-only app). */
export async function handleActivity(req: Request, d?: Deps): Promise<Response> {
  const { env, store, viewer: resolve } = deps(d);
  const url = new URL(req.url);
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 200));
  const viewer = await resolve(req, env).catch(() => ({ kind: "anon" }) as Viewer);
  if (viewer.kind === "app") {
    const { data, error } = await viewer.db.from("action_log").select("at, action, ok, summary, detail, device").order("at", { ascending: false }).limit(limit);
    if (error) return errorJson(502, "storage_unavailable", "Couldn't read the action log.");
    return json({ ok: true, actions: (data ?? []).map((r) => ({ ...(r.detail as object), at: r.at, action: r.action, ok: r.ok, summary: r.summary, device: r.device })), storage: "supabase" });
  }
  if (!canViewSheet(viewer, env)) return errorJson(401, "signed_out", "Sign in to see activity.");
  try {
    return json({ ok: true, actions: await store.actions(limit), storage: store.kv.kind, configured: !!env });
  } catch {
    return errorJson(502, "storage_unavailable", "Couldn't read the action log.");
  }
}

/* ------------------------------------------------------------------ POST /api/groups */

const GroupOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), name: z.string().max(100) }),
  z.strictObject({ op: z.literal("rename"), id: z.string().max(40), name: z.string().max(100) }),
  z.strictObject({ op: z.literal("delete"), id: z.string().max(40) }),
  z.strictObject({ op: z.literal("assign"), id: z.string().max(40), bill: z.string().min(1).max(300) }),
  z.strictObject({ op: z.literal("unassign"), bill: z.string().min(1).max(300) }),
  z.strictObject({ op: z.literal("set_default"), id: z.string().max(40), split: SplitTemplateSchema.nullable() }),
]);

/** Groups live in KV (never the sheet). Session + CSRF; every change goes to the action log. */
export async function handleGroups(req: Request, d?: Deps): Promise<Response> {
  const { env, store, now } = deps(d);
  const denied = await requireOwner(req, env, d?.viewer);
  if (denied) return denied;
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const parsed = GroupOpSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_request");
  const op = parsed.data.op === "create" ? { ...parsed.data, id: `g${now().toString(36)}${Math.random().toString(36).slice(2, 6)}` } : parsed.data;
  let r: ReturnType<typeof applyGroupOp>;
  try {
    r = await store.updateGroups((g) => applyGroupOp(g, op as GroupOp, new Date(now()).toISOString()));
  } catch {
    return errorJson(503, "busy", "Another change is saving. Try again in a moment.");
  }
  await store.logAction({ action: "group", ok: r.ok, summary: r.ok ? r.summary : `Group change refused (${parsed.data.op})`, error: r.ok ? undefined : r.error, device: deviceOf(req) }).catch(() => {});
  if (!r.ok) return errorJson(422, r.error, GROUP_MESSAGES[r.error] ?? "Couldn't change the group.");
  return json({ ok: true, groups: r.groups });
}

const GROUP_MESSAGES: Record<string, string> = {
  group_name_invalid: "Group names are 1–40 characters.",
  group_name_taken: "You already have a group with that name.",
  group_missing: "That group no longer exists. Refresh.",
  too_many_groups: "That's the maximum number of groups.",
  bill_not_in_group: "That bill isn't in a group.",
};

/**
 * View-only share links (owner only). POST {hours: 24 | 72 | 168} → a link anyone can open to view the
 * dashboard read-only until it expires. DELETE → every link made so far stops working.
 */
export async function handleShare(req: Request, d?: Deps): Promise<Response> {
  const { env, store, now } = deps(d);
  const denied = await requireOwner(req, env, d?.viewer);
  if (denied) return denied;
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  if (req.method === "DELETE") {
    await store.revokeShares(now());
    await store.logAction({ action: "share", ok: true, summary: "Stopped all view-only links", device: deviceOf(req) }).catch(() => {});
    return json({ ok: true });
  }
  const body = (await req.json().catch(() => null)) as { hours?: unknown } | null;
  const hours = Number(body?.hours);
  if (!(SHARE_HOURS as readonly number[]).includes(hours)) return errorJson(400, "invalid_request", "Pick 1, 3 or 7 days.");
  // Never issue a link that "Stop sharing" in this same millisecond would leave alive.
  const { token, until } = await signShare(env.sessionSecret, hours, Math.max(now(), (await store.shareRevokedAt().catch(() => 0)) + 1));
  await store.logAction({ action: "share", ok: true, summary: `Made a view-only link for ${hours / 24} day(s)`, device: deviceOf(req) }).catch(() => {});
  return json({ ok: true, url: `${new URL(req.url).origin}/s/${token}`, until });
}

const RecurringOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), item: RecurringSchema.omit({ id: true, createdAt: true, lastMonth: true }) }),
  z.strictObject({ op: z.literal("delete"), id: z.string().max(40) }),
  z.strictObject({ op: z.literal("done"), id: z.string().max(40), month: z.string().regex(/^\d{4}-\d{2}$/) }),
]);
const RECURRING_MESSAGES: Record<string, string> = { too_many: "You can have up to 30 repeating bills.", invalid: "That repeating bill isn't valid.", taken: "A repeating bill with that name already exists.", missing: "That repeating bill no longer exists." };

/** Repeating bills (owner only; app state in KV). Nothing is written to the sheet here: each month the bill is added through the normal split preview. */
export async function handleRecurring(req: Request, d?: Deps): Promise<Response> {
  const { env, store, now } = deps(d);
  const denied = await requireOwner(req, env, d?.viewer);
  if (denied) return denied;
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const parsed = RecurringOpSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_request");
  const op: RecurringOp = parsed.data.op === "create" ? { ...parsed.data, id: `r${now().toString(36)}${Math.random().toString(36).slice(2, 6)}` } : parsed.data;
  let r: ReturnType<typeof applyRecurringOp>;
  try {
    r = await store.updateRecurring((l) => applyRecurringOp(l, op, new Date(now()).toISOString()));
  } catch {
    return errorJson(503, "busy", "Another change is saving. Try again in a moment.");
  }
  await store.logAction({ action: "recurring", ok: r.ok, summary: r.ok ? r.summary : `Repeating bill change refused (${parsed.data.op})`, error: r.ok ? undefined : r.error, device: deviceOf(req) }).catch(() => {});
  if (!r.ok) return errorJson(422, r.error, RECURRING_MESSAGES[r.error] ?? "Couldn't change the repeating bill.");
  return json({ ok: true, recurring: r.list });
}
