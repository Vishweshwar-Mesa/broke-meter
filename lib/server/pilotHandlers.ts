/**
 * Pilot tracking, server side.
 *  - markActive: remembers that an account was active in a month (KV `bm:pilot:act:<userId>` = ["YYYY-MM", …]).
 *    Called after an import, a hand-added expense, and a successful read of the account's own sheet that has rows
 *    dated this month. Errors are swallowed: tracking never breaks the user's request.
 *  - GET /api/pilot (signed-in owner only): counts and dates per account, never names or emails.
 */
import { pilotSummary, monthsOf, type PilotMode, type PilotUser } from "../pilot";
import { istDate, parseDateCell } from "../dates";
import { getEnv, type ServerEnv } from "./env";
import { errorJson, json } from "./http";
import { getStore } from "./store";
import { adminClient } from "./supabase";
import { isSheetOwner, resolveViewer, type ViewerResolver } from "./viewer";

const KEY = (userId: string) => `bm:pilot:act:${userId}`;
const marked = new Set<string>();

export async function markActive(env: ServerEnv, userId: string, month = istDate(new Date()).slice(0, 7)): Promise<void> {
  const k = `${userId}:${month}`;
  if (marked.has(k)) return;
  try {
    const kv = getStore(env).kv;
    const cur = (await kv.get<string[]>(KEY(userId))) ?? [];
    if (!cur.includes(month)) await kv.set(KEY(userId), [...cur, month].sort().slice(-36));
    marked.add(k);
  } catch {
    /* tracking must never break the request */
  }
}

/** A connected sheet counts as active this month when it has Transactions rows dated this month. */
export function sheetActiveThisMonth(rows: Array<{ v: unknown[] }>, today = istDate(new Date())): boolean {
  const month = today.slice(0, 7);
  return rows.some((r) => parseDateCell(r.v?.[0])?.startsWith(month));
}

export async function handlePilot(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  const v = await resolve(req, env).catch(() => ({ kind: "anon" }) as const);
  // Only the signed-in owner account (a view-only share link is never the owner).
  if (!(v.kind === "sheet" && isSheetOwner(v) && !v.shared && v.profile)) return errorJson(401, "unauthorized", "Only the owner can see pilot numbers.");
  if (!env.supabaseServiceKey) return errorJson(500, "not_configured", "Accounts aren't configured.");
  const admin = adminClient(env);
  const [authRes, profiles, sheets, imports, expenses, income] = await Promise.all([
    admin.auth.admin.listUsers({ perPage: 1000 }),
    admin.from("profiles").select("id, data_source"),
    admin.from("sheet_connections").select("owner_id"),
    admin.from("imports").select("owner_id, at").limit(20000),
    admin.from("expenses").select("owner_id, created_at").limit(50000),
    admin.from("income").select("owner_id, created_at").limit(20000),
  ]);
  if (authRes.error || profiles.error) return errorJson(502, "read_failed", "Couldn't read accounts.");
  const source = new Map((profiles.data ?? []).map((p) => [p.id as string, p.data_source as string]));
  const sheetIds = new Set((sheets.data ?? []).map((s) => s.owner_id as string));
  const stamps = new Map<string, string[]>();
  const add = (id: string, at: string) => stamps.set(id, [...(stamps.get(id) ?? []), at]);
  for (const r of imports.data ?? []) add(r.owner_id as string, r.at as string);
  for (const r of expenses.data ?? []) add(r.owner_id as string, r.created_at as string);
  for (const r of income.data ?? []) add(r.owner_id as string, r.created_at as string);
  const kv = getStore(env).kv;
  const users: PilotUser[] = await Promise.all(
    authRes.data.users.map(async (u) => {
      const ds = source.get(u.id);
      const mode: PilotMode = ds === "sheet" ? "owner" : !ds ? "no_profile" : sheetIds.has(u.id) ? "own_sheet" : "app";
      const tracked = (await kv.get<string[]>(KEY(u.id)).catch(() => null)) ?? [];
      return {
        joined: istDate(new Date(u.created_at)),
        lastSignIn: u.last_sign_in_at ? istDate(new Date(u.last_sign_in_at)) : null,
        provider: String(u.app_metadata?.provider ?? "email"),
        mode,
        months: monthsOf([...(stamps.get(u.id) ?? []), ...tracked]),
      };
    }),
  );
  return json({ ok: true, ...pilotSummary(users, istDate(new Date())) });
}
