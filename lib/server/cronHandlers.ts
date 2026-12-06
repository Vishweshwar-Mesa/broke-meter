/**
 * Daily job (Vercel Cron, 09:00 IST). Only Vercel can call it (`Authorization: Bearer <CRON_SECRET>`).
 *  1. Keeps the Supabase free project awake (it pauses after ~1 week idle; playbook: must not pause).
 *  2. Owner alerts (Part B): pilot-health summary (accounts, sign-ups, imports, feedback, sign-in and
 *     import failures, broken sheet connections) and "database at risk" (≥80% of the 500 MB free plan),
 *     sent as push notifications to the owner's devices and kept in the notification inbox.
 */
import { getEnv, type ServerEnv } from "./env";
import { errorJson, json } from "./http";
import { broadcast, WebPushSender, type PushSender } from "./push";
import { readMetric } from "./rateLimit";
import { safeEqual } from "./session";
import { getStore, type Store } from "./store";
import { adminClient } from "./supabase";
import { pushTitle } from "../brand";
import { assistantAlerts } from "../assistantInbox";
import { sheetHealth } from "../assistantSetup";
import { istDate } from "../dates";
import { parseSheet } from "../model";
import { readOwnSheet, sheetConnectionOf } from "./sourceHandlers";

export const FREE_DB_BYTES = 500 * 1024 * 1024;
const DAY_MS = 86400_000;

export type PilotHealth = {
  accounts: number;
  newAccounts: number;
  imports: number;
  importedRows: number;
  feedback: number;
  brokenSheets: number;
  signinFails: number;
  importFails: number;
  emailFails: number;
  dbBytes: number | null;
  /** Users' own sheets filled by their assistants (owner decision 25 Nov): rows to fix, or nothing new for 4+ days. */
  assistantFix?: number;
  assistantStale?: number;
};

/** The owner's daily message. Pure (tested). */
export function healthMessage(h: PilotHealth): { title: string; body: string; risk: boolean } {
  const pct = h.dbBytes === null ? null : (h.dbBytes / FREE_DB_BYTES) * 100;
  const risk = pct !== null && pct >= 80;
  const parts = [
    `${h.accounts} account${h.accounts === 1 ? "" : "s"}${h.newAccounts ? ` (+${h.newAccounts} new)` : ""}`,
    `${h.imports} import${h.imports === 1 ? "" : "s"}${h.importedRows ? ` (${h.importedRows} expenses)` : ""}`,
    `${h.feedback} feedback`,
  ];
  const problems = [
    h.signinFails ? `${h.signinFails} wrong sign-in codes` : "",
    h.emailFails ? `${h.emailFails} sign-in emails failed` : "",
    h.importFails ? `${h.importFails} imports failed` : "",
    h.brokenSheets ? `${h.brokenSheets} sheet connection${h.brokenSheets === 1 ? "" : "s"} failing` : "",
    h.assistantFix ? `${h.assistantFix} user sheet${h.assistantFix === 1 ? " has" : "s have"} rows to fix` : "",
    h.assistantStale ? `${h.assistantStale} assistant${h.assistantStale === 1 ? "" : "s"} quiet for 4+ days` : "",
  ].filter(Boolean);
  const db = pct === null ? "" : ` · database ${pct.toFixed(pct < 10 ? 1 : 0)}% of free`;
  return {
    title: risk ? `Database at ${pct!.toFixed(0)}% of the free plan` : problems.length ? `Pilot: ${problems.length} thing${problems.length === 1 ? "" : "s"} to check` : "Pilot: all good",
    body: `${parts.join(" · ")}${problems.length ? ` · ${problems.join(", ")}` : ""}${db}`,
    risk,
  };
}

/**
 * Reads each user's connected sheet (at most 25, in parallel, failures skipped) with the dashboard's own parser:
 * counts sheets with rows to fix or no new rows for 4+ days, and records this month's activity for the pilot.
 * Counts only; nothing from the sheets is stored or sent.
 */
export async function checkAssistantSheets(env: ServerEnv): Promise<{ fix: number; stale: number }> {
  const { data } = await adminClient(env).from("sheet_connections").select("owner_id").is("last_error", null).limit(25);
  const today = istDate(new Date());
  const results = await Promise.all(
    (data ?? []).map(async (r) => {
      const userId = r.owner_id as string;
      try {
        const conn = await sheetConnectionOf(env, userId);
        if (!conn) return null;
        const raw = await readOwnSheet(env, userId, conn);
        return assistantAlerts(sheetHealth(parseSheet(raw), today), today);
      } catch {
        return null;
      }
    }),
  );
  return {
    fix: results.filter((a) => a?.some((x) => x.kind === "fix")).length,
    stale: results.filter((a) => a?.some((x) => x.kind === "stale")).length,
  };
}

export async function collectHealth(env: ServerEnv, now = Date.now()): Promise<PilotHealth> {
  const admin = adminClient(env);
  const since = new Date(now - DAY_MS).toISOString();
  const yesterday = new Date(now + 330 * 60_000 - DAY_MS).toISOString().slice(0, 10);
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
  const [accounts, newAccounts, importsRes, feedback, brokenSheets, size] = await Promise.all([
    count(admin.from("profiles").select("id", { count: "exact", head: true })),
    count(admin.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", since)),
    admin.from("imports").select("added").gte("at", since),
    count(admin.from("feedback").select("id", { count: "exact", head: true }).gte("at", since)),
    count(admin.from("sheet_connections").select("owner_id", { count: "exact", head: true }).not("last_error", "is", null)),
    admin.rpc("db_size_bytes"),
  ]);
  const imports = (importsRes.data ?? []) as Array<{ added: number }>;
  const assistant = await checkAssistantSheets(env).catch(() => ({ fix: 0, stale: 0 }));
  const [signinFails, importFails, emailFails] = await Promise.all(["signin_fail", "import_fail", "email_fail"].map((m) => readMetric(m, yesterday, env)));
  return {
    accounts,
    newAccounts,
    imports: imports.length,
    importedRows: imports.reduce((a, r) => a + (r.added ?? 0), 0),
    feedback,
    brokenSheets,
    signinFails: signinFails!,
    importFails: importFails!,
    emailFails: emailFails!,
    dbBytes: typeof size.data === "number" ? size.data : size.data ? Number(size.data) : null,
    assistantFix: assistant.fix,
    assistantStale: assistant.stale,
  };
}

export async function handleDaily(
  req: Request,
  env: ServerEnv = getEnv(),
  secret = process.env.CRON_SECRET ?? "",
  deps: { store?: Store; sender?: PushSender } = {},
): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return errorJson(401, "unauthorized");
  if (!env.supabaseUrl || !env.supabaseServiceKey) return json({ ok: true, database: "not_configured" });
  let health: PilotHealth;
  try {
    health = await collectHealth(env); // also keeps the database awake
  } catch {
    return errorJson(502, "health_failed", "Couldn't read pilot health.");
  }
  const msg = healthMessage(health);
  const store = deps.store ?? getStore(env);
  const subs = await store.subscriptions().catch(() => []);
  let sent = 0;
  if (subs.length) {
    const r = await broadcast(deps.sender ?? new WebPushSender(env), subs, { title: pushTitle(msg.title), body: msg.body, url: "/", tag: "pilot" }, (e) => store.removeSubscription(e));
    sent = r.sent;
    await store.addRecent([{ at: new Date().toISOString(), type: 6, title: pushTitle(msg.title), body: msg.body, url: "/" }]).catch(() => {});
  }
  return json({ ok: true, database: "awake", health, sent });
}
