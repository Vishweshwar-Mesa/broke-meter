/**
 * Privacy and feedback (audit P0 #5, Part B feedback channel):
 *  - GET  /api/account/export  → every row this account owns, as a JSON download (DPDP: access).
 *  - DELETE /api/account       → deletes the sign-in and, by cascade, every row (DPDP: erasure). Needs the
 *    account's email typed back. The owner's Google Sheet is never touched.
 *  - POST /api/feedback        → a pilot user's message; GET /api/feedback → all messages, owner only.
 */
import { z } from "zod";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { sharedRateLimit } from "./rateLimit";
import { adminClient } from "./supabase";
import { resolveViewer, type Viewer, type ViewerResolver } from "./viewer";
import { fetchAll } from "./dbData";

export const PRIVACY_VERSION = "2026-11-17";

type Signed = Extract<Viewer, { userId: string | null }> & { userId: string };
const signedIn = (v: Viewer): v is Signed => (v.kind === "app" || v.kind === "sheet" || v.kind === "needs_profile") && !!v.userId;

const TABLES = ["profiles", "expenses", "income", "split_rows", "user_state", "category_rules", "imports", "feedback", "action_log", "sheet_connections"] as const;
const COLUMNS: Record<(typeof TABLES)[number], string> = {
  profiles: "display_name, handle, data_source, created_at, consent_at, privacy_version",
  expenses: "row_no, spent_on, amount_paise, amount_text, merchant, category, payment, notes, is_split, split_with, my_share_paise, excluded, source, created_at",
  income: "row_no, received_on, amount_paise, type, from_name, note, expense_row, created_at",
  split_rows: "row_no, spent_on, person, description, direction, share_paise, settled_paise, note, expense_row, paid_by, status",
  user_state: "key, value, updated_at",
  category_rules: "merchant_key, category, hits, updated_at",
  imports: "at, file_name, added, skipped_duplicates",
  feedback: "at, message, page",
  action_log: "at, action, ok, summary, device",
  sheet_connections: "script_url, connected_at, last_ok_at", // the stored key is never exported
};

export async function handleExport(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  const v = await resolve(req, env);
  if (!signedIn(v) || !v.db) return errorJson(401, "signed_out", "Sign in to export your data.");
  const rl = await sharedRateLimit(`export:${v.userId}`, 5, 60 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "You've exported a few times already. Try again later.");
  const db = v.db;
  const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), email: v.email, privacyVersion: PRIVACY_VERSION };
  for (const t of TABLES) {
    const owner = t === "profiles" ? "id" : "owner_id";
    out[t] = await fetchAll((a, b) => db.from(t).select(COLUMNS[t]).eq(owner, v.userId).range(a, b) as never).catch(() => "unavailable");
  }
  if (v.kind === "sheet") out.note = "Your expenses live in your own Google Sheet; download it from Google Sheets (File → Download).";
  return new Response(JSON.stringify(out, null, 2), {
    headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="broke-meter-export-${new Date().toISOString().slice(0, 10)}.json"`, "Cache-Control": "no-store" },
  });
}

export async function handleDeleteAccount(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const v = await resolve(req, env);
  if (!signedIn(v)) return errorJson(401, "signed_out", "Sign in first.");
  const body = z.strictObject({ confirm: z.string().trim().toLowerCase().max(200) }).safeParse(await req.json().catch(() => null));
  if (!body.success || !v.email || body.data.confirm !== v.email.toLowerCase()) return errorJson(400, "confirm_mismatch", "Type your email exactly to confirm.");
  const { error } = await adminClient(env).auth.admin.deleteUser(v.userId); // cascades to the profile and every owned row
  if (error) return errorJson(502, "delete_failed", "Couldn't delete your account. Try again.");
  return json({ ok: true });
}

const FeedbackSchema = z.strictObject({ message: z.string().trim().min(1, "Write a message").max(2000), page: z.string().max(60).default("") });

export async function handleFeedback(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  const v = await resolve(req, env);
  if (req.method === "GET") {
    // Only the owner (account linked to the sheet) reads everyone's feedback.
    if (v.kind !== "sheet" || !v.profile) return errorJson(403, "owner_only", "Only the owner can read feedback.");
    const { data, error } = await adminClient(env).from("feedback").select("at, message, page, device, profiles(display_name)").order("at", { ascending: false }).limit(200);
    if (error) return errorJson(502, "feedback_unavailable", "Couldn't load feedback.");
    return json({ ok: true, feedback: data });
  }
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  if (!signedIn(v) || !v.db) return errorJson(401, "signed_out", "Sign in to send feedback.");
  const rl = await sharedRateLimit(`feedback:${v.userId}`, 10, 60 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Thanks! That's a lot of feedback for one hour; try again later.");
  const p = FeedbackSchema.safeParse(await req.json().catch(() => null));
  if (!p.success) return errorJson(400, "invalid", p.error.issues[0]?.message ?? "Write a message.");
  const { error } = await v.db.from("feedback").insert({ owner_id: v.userId, message: p.data.message, page: p.data.page, device: deviceOf(req) });
  if (error) return errorJson(502, "save_failed", "Couldn't send it. Try again.");
  return json({ ok: true });
}

