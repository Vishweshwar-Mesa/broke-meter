/**
 * Data sources for accounts:
 *  - Google Sheet: the account's OWN sheet + Apps Script web app (same Code.gs as the owner's). Only
 *    https://script.google.com/macros/s/<id>/exec URLs are accepted (no fetching arbitrary URLs). The read
 *    key is verified by a live read, then stored sealed (AES-GCM, bound to the account id). Read-only.
 *  - File import: rows parsed in the browser from CSV/Excel, validated again here, de-duplicated by a
 *    stable import key, and added as expenses (RLS: only into the signed-in account).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AppsScriptBackend, UpstreamError } from "./backend";
import { toPaise } from "../money";
import { open, seal } from "./crypto";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { bumpMetric, sharedRateLimit } from "./rateLimit";
import { adminClient } from "./supabase";
import { resolveViewer, type ViewerResolver } from "./viewer";
import { ExpenseInput, toRow } from "./expenseHandlers";
import type { SheetResponse } from "../schema";
import { markActive, sheetActiveThisMonth } from "./pilotHandlers";

export const SCRIPT_URL = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,200}\/exec$/;

const SHEET_ERRORS: Record<string, string> = {
  upstream_unauthorized: "The sheet rejected that read key. Copy it again from the setup message.",
  upstream_not_json: "That link opened a Google page instead of data. In Deploy → Manage deployments, set Who has access to Anyone.",
  upstream_timeout: "Your sheet took too long to answer. Try again.",
  upstream_unreachable: "Couldn't reach your sheet. Check the link.",
  upstream_read_failed: "Your sheet couldn't be read. Run setupBrokeMeter again, then redeploy.",
  bad_shape: "Your sheet answered in an unexpected shape. Use the latest Broke Meter script.",
};

/** The account's connected sheet, decrypted (server only). null = none. */
export async function sheetConnectionOf(env: ServerEnv, userId: string): Promise<{ url: string; key: string; lastOkAt: string | null } | null> {
  if (!env.supabaseServiceKey || !env.dataKey) return null;
  const { data, error } = await adminClient(env).from("sheet_connections").select("script_url, token_enc, last_ok_at").eq("owner_id", userId).maybeSingle();
  if (error) throw new Error("sheet_connection_read_failed");
  if (!data) return null;
  return { url: data.script_url as string, key: await open(data.token_enc as string, env.dataKey, userId), lastOkAt: (data.last_ok_at as string | null) ?? null };
}

export async function readOwnSheet(env: ServerEnv, userId: string, conn: { url: string; key: string; lastOkAt?: string | null }): Promise<SheetResponse> {
  const admin = adminClient(env);
  try {
    const data = await new AppsScriptBackend({ appsScriptUrl: conn.url, apiToken: conn.key, writeToken: "" }).read();
    // Record success at most every 10 minutes, not on every refresh (audit M6).
    if (!conn.lastOkAt || Date.now() - Date.parse(conn.lastOkAt) > 10 * 60_000) {
      await admin.from("sheet_connections").update({ last_ok_at: new Date().toISOString(), last_error: null }).eq("owner_id", userId);
    }
    if (sheetActiveThisMonth(data.transactions)) await markActive(env, userId);
    return { ...data, writesEnabled: false };
  } catch (e) {
    const code = e instanceof UpstreamError ? e.code : "upstream_unreachable";
    await admin.from("sheet_connections").update({ last_error: code }).eq("owner_id", userId);
    throw new UpstreamError(code);
  }
}

export function sheetErrorMessage(code: string): string {
  return SHEET_ERRORS[code] ?? "Couldn't read your sheet. Try again.";
}

/** Whether the owner's sheet is already linked to an account (lives in viewer.ts, which also uses it). */
export { sheetClaimed } from "./viewer";
import { sheetClaimed } from "./viewer";

/** GET /api/sources · POST /api/sources {kind:"sheet", url, key} · DELETE /api/sources {kind:"sheet"} */
export async function handleSources(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  const v = await resolve(req, env);
  if (v.kind !== "app") return errorJson(v.kind === "anon" ? 401 : 403, "not_app_account", "Sign in to your own account to set up your data.");
  if (req.method === "GET") {
    const [{ data: sheet }, { data: imports }, { count }, { data: rules }] = await Promise.all([
      v.db.from("sheet_connections").select("script_url, connected_at, last_ok_at, last_error").maybeSingle(),
      v.db.from("imports").select("at, file_name, added, skipped_duplicates").order("at", { ascending: false }).limit(5),
      v.db.from("expenses").select("id", { count: "exact", head: true }),
      v.db.from("category_rules").select("merchant_key, category").limit(2000),
    ]);
    return json({
      ok: true,
      sheet: sheet ? { url: `${String(sheet.script_url).slice(0, 48)}…`, connectedAt: sheet.connected_at, lastOkAt: sheet.last_ok_at, lastError: sheet.last_error ? sheetErrorMessage(sheet.last_error) : null } : null,
      imports: imports ?? [],
      expenses: count ?? 0,
      /** This user's learned merchant → category rules, applied on their next import. */
      rules: Object.fromEntries((rules ?? []).map((r) => [r.merchant_key, r.category])),
      ownerSheetLinked: await sheetClaimed(env),
    });
  }
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const body = await req.json().catch(() => null);
  const device = deviceOf(req);
  if (req.method === "DELETE") {
    await v.db.from("sheet_connections").delete().eq("owner_id", v.userId);
    await v.db.from("action_log").insert({ owner_id: v.userId, action: "sheet_disconnect", ok: true, summary: "Disconnected Google Sheet", device });
    return json({ ok: true });
  }
  const rl = await sharedRateLimit(`sources:${v.userId}`, 10, 10 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many tries. Wait a few minutes.", { retryAfterS: rl.retryAfterS });
  const p = z.strictObject({ kind: z.literal("sheet"), url: z.string().trim().max(300), key: z.string().trim().regex(/^[A-Za-z0-9_-]{16,200}$/, "Paste the read key from the setup message") }).safeParse(body);
  if (!p.success) return errorJson(400, "invalid", p.error.issues[0]?.message ?? "Check the link and key.");
  const url = p.data.url.replace(/\/dev$/, "/exec");
  if (!SCRIPT_URL.test(url)) return errorJson(400, "invalid_url", "Paste the Web app URL from Deploy → Manage deployments (it ends in /exec).");
  if (!env.dataKey) return errorJson(500, "not_configured", "Sheet connections aren't configured on the server.");
  try {
    const data = await new AppsScriptBackend({ appsScriptUrl: url, apiToken: p.data.key, writeToken: "" }).read();
    if (data.transactionsMissing) return errorJson(400, "no_transactions_tab", "Your sheet has no Transactions tab. Run setupBrokeMeter in Apps Script first.");
  } catch (e) {
    const code = e instanceof UpstreamError ? e.code : "upstream_unreachable";
    return errorJson(400, code, sheetErrorMessage(code));
  }
  const row = { owner_id: v.userId, script_url: url, token_enc: await seal(p.data.key, env.dataKey, v.userId) };
  const { data: existing } = await v.db.from("sheet_connections").select("owner_id").maybeSingle();
  const { error } = existing
    ? await v.db.from("sheet_connections").update({ script_url: row.script_url, token_enc: row.token_enc, last_ok_at: new Date().toISOString(), last_error: null }).eq("owner_id", v.userId)
    : await v.db.from("sheet_connections").insert(row);
  if (error) return errorJson(502, "save_failed", "Couldn't save the connection. Try again.");
  await v.db.from("action_log").insert({ owner_id: v.userId, action: "sheet_connect", ok: true, summary: "Connected Google Sheet", device });
  return json({ ok: true });
}

/* ------------------------------------------------------------------ File import */

const ImportRow = ExpenseInput.pick({ date: true, amount: true, merchant: true, category: true, notes: true, payment: true, time: true });
const ImportBody = z.strictObject({
  fileName: z.string().max(200).default(""),
  rows: z.array(z.unknown()).max(3000),
  /** Salary credits the user ticked to add as income. */
  income: z.array(z.strictObject({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount: z.string().max(30), from: z.string().max(80), kind: z.enum(["salary", "refund"]).default("salary") })).max(200).default([]),
}).refine((b) => b.rows.length + b.income.length > 0);

/** Stable key for one imported line: same date+amount+merchant, n-th time in this file. */
export function importKey(date: string, amountPaise: number | null, amountText: string | null, merchant: string, n: number): string {
  return createHash("sha256").update(`${date}|${amountPaise ?? amountText}|${merchant.trim().toLowerCase().replace(/\s+/g, " ")}|${n}`).digest("hex").slice(0, 40);
}

/** POST /api/expenses/import {fileName, rows:[{date, amount, merchant, category?, notes?, payment?, time?}]} */
export async function handleImport(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const v = await resolve(req, env);
  if (v.kind !== "app") return errorJson(403, "not_app_account", "Imports go into your own account.");
  // Per account, not per network: many phones share one mobile-carrier IP (audit P2).
  const rl = await sharedRateLimit(`import:${v.userId}`, 10, 10 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many uploads. Wait a few minutes.", { retryAfterS: rl.retryAfterS });
  const b = ImportBody.safeParse(await req.json().catch(() => null));
  if (!b.success) return errorJson(400, "invalid", "That file had no rows to import.");
  const seen = new Map<string, number>();
  const rows: Array<Record<string, unknown>> = [];
  const rejected: Array<{ index: number; reason: string }> = [];
  b.data.rows.forEach((raw, index) => {
    const p = ImportRow.safeParse({ category: "other", notes: "", payment: "", ...(raw as object) });
    if (!p.success) return rejected.push({ index, reason: p.error.issues[0]?.message ?? "Invalid row" });
    const r = toRow({ ...p.data, excluded: null }, { keepTimeTokens: true });
    if ("error" in r) return rejected.push({ index, reason: r.error as string });
    const base = `${r.spent_on}|${r.amount_paise ?? r.amount_text}|${String(r.merchant).toLowerCase()}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    rows.push({ ...r, import_key: importKey(String(r.spent_on), r.amount_paise as number | null, r.amount_text as string | null, String(r.merchant), n) });
  });
  // Approved salary credits → income (same duplicate protection as expenses).
  const income = b.data.income
    .map((x) => ({ x, p: toPaise(x.amount) }))
    .filter(({ p }) => !Number.isNaN(p) && p > 0 && p < 1e12)
    .map(({ x, p }, i) => ({ received_on: x.date, amount_paise: p, type: x.kind, from_name: x.from, note: "From statement", import_key: importKey(x.date, p, null, `${x.kind === "salary" ? "income" : x.kind}:${x.from}`, i + 1) })); // "refund" rows reduce spending (REFUND_TYPE)
  // One database call, one transaction (audit P2): expenses, income and the import record all land or none
  // do. Lines already imported (from this or an overlapping statement) are skipped by the unique key.
  let result: ImportResult;
  const { data: res, error } = await v.db.rpc("import_batch", { p_expenses: rows, p_income: income, p_file: b.data.fileName });
  if (error && (error as { code?: string }).code === "PGRST202") {
    // Database function not installed yet (migration 0008): the older, step-by-step import still works.
    const r = await stepwiseImport(v.db, v.userId, rows, income, b.data.fileName);
    if ("failedAt" in r) {
      await bumpMetric("import_fail", env);
      return errorJson(502, "import_failed", `Imported ${r.failedAt} of ${r.total} before an error. Upload again; already-imported lines are skipped.`);
    }
    result = r;
  } else if (error || !res) {
    await bumpMetric("import_fail", env);
    return errorJson(502, "import_failed", "Couldn't import that file; nothing was added. Try again.");
  } else {
    const r = res as { added: number; income_added: number; skipped: number };
    result = { added: r.added, incomeAdded: r.income_added, skipped: r.skipped };
  }
  const { added, incomeAdded, skipped } = result;
  if (added + incomeAdded > 0) await markActive(env, v.userId);
  await v.db.from("action_log").insert({ owner_id: v.userId, action: "import", ok: true, summary: `Imported ${added} expenses from ${b.data.fileName || "a file"}`, detail: { added, skipped, rejected: rejected.length }, device: deviceOf(req) });
  return json({ ok: true, added, incomeAdded, skippedDuplicates: skipped, rejected: rejected.slice(0, 50), rejectedCount: rejected.length });
}

type ImportResult = { added: number; incomeAdded: number; skipped: number };
type Row = Record<string, unknown>;

/** Fallback when import_batch isn't installed: check keys, then insert in chunks (not atomic). */
async function stepwiseImport(db: SupabaseClient, ownerId: string, rows: Row[], income: Row[], fileName: string): Promise<ImportResult | { failedAt: number; total: number }> {
  const keysIn = async (table: string, keys: string[]) => {
    const have = new Set<string>();
    for (let i = 0; i < keys.length; i += 300) {
      const { data } = await db.from(table).select("import_key").in("import_key", keys.slice(i, i + 300));
      for (const d of data ?? []) have.add(d.import_key as string);
    }
    return have;
  };
  const existing = await keysIn("expenses", rows.map((r) => r.import_key as string));
  const fresh = rows.filter((r) => !existing.has(r.import_key as string)).map((r) => ({ ...r, source: "import" }));
  for (let i = 0; i < fresh.length; i += 500) {
    const { error } = await db.from("expenses").insert(fresh.slice(i, i + 500));
    if (error) return { failedAt: i, total: fresh.length };
  }
  let incomeAdded = 0;
  if (income.length) {
    const known = await keysIn("income", income.map((r) => r.import_key as string));
    const newInc = income.filter((r) => !known.has(r.import_key as string)).map((r) => ({ ...r, source: "import" }));
    if (newInc.length && !(await db.from("income").insert(newInc)).error) incomeAdded = newInc.length;
  }
  const skipped = rows.length - fresh.length;
  await db.from("imports").insert({ owner_id: ownerId, file_name: fileName, added: fresh.length, skipped_duplicates: skipped });
  return { added: fresh.length, incomeAdded, skipped };
}
