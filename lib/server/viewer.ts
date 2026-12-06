/**
 * Who is looking, and whose data they get.
 *  - "sheet": the owner. Either a device with the passcode session cookie (as before accounts), or a
 *    signed-in account linked to the sheet (profiles.data_source = 'sheet', set only after the passcode).
 *  - "app": any other signed-in account; their data lives in Supabase tables behind RLS.
 *  - "needs_profile": signed in but hasn't picked a name yet.
 *  - "anon": signed out. With accounts enabled, nothing is shown; without accounts (single-owner mode),
 *    viewing the sheet stays public as the owner chose on 2026-11-14.
 */
import { errorJson } from "./http";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ServerEnv } from "./env";
import { hasSession } from "./session";
import { accountsEnabled, adminClient, userClient } from "./supabase";
import { shareTokenOf, verifyShare } from "./share";
import { getStore } from "./store";

export type Profile = { id: string; display_name: string; handle: string | null; data_source: "app" | "sheet"; upi_id?: string | null };
export type Viewer =
  | { kind: "sheet"; passcode: boolean; userId: string | null; email: string | null; profile: Profile | null; db: SupabaseClient | null; shared?: { until: number } }
  | { kind: "app"; userId: string; email: string | null; profile: Profile; db: SupabaseClient }
  | { kind: "needs_profile"; userId: string; email: string | null; db: SupabaseClient }
  | { kind: "demo" }
  | { kind: "anon" };

export type ViewerResolver = (req: Request, env: ServerEnv) => Promise<Viewer>;

export const DEMO_COOKIE = "bm_demo";
const isDemo = (req: Request) => /(?:^|;\s*)bm_demo=1(?:;|$)/.test(req.headers.get("cookie") ?? "");

export const resolveViewer: ViewerResolver = async (req, env) => {
  const v = await resolveSignedIn(req, env);
  if (v.kind !== "anon") return v;
  // A view-only share link opened on this device: the owner's dashboard, read-only (lib/server/share.ts).
  const token = shareTokenOf(req);
  if (token && env.sessionSecret) {
    const revokedAt = await getStore(env).shareRevokedAt().catch(() => Number.MAX_SAFE_INTEGER);
    const until = await verifyShare(token, env.sessionSecret, revokedAt);
    if (until) return { kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null, shared: { until } };
  }
  // Demo (sample data, read-only) only when nobody is signed in on this device.
  return isDemo(req) ? { kind: "demo" } : v;
};

/**
 * Whether the owner's sheet is linked to an account. Once it is, the shared passcode no longer opens anything
 * (owner, 25 Nov, after sharing the app link publicly: "make sure they can't see anyone's data"): the owner signs
 * in with that account, and old passcode cookies stop working. Cached; once linked it stays linked.
 */
let claimedCache: { at: number; value: boolean } | null = null;
export async function sheetClaimed(env: ServerEnv): Promise<boolean> {
  if (!env.supabaseServiceKey) return false;
  if (claimedCache?.value && Date.now() - claimedCache.at < 5 * 60_000) return true;
  const { data, error } = await adminClient(env).from("profiles").select("id").eq("data_source", "sheet").limit(1);
  if (error) return true; // can't tell: fail closed (the passcode stays off)
  claimedCache = { at: Date.now(), value: !!data?.length };
  return claimedCache.value;
}

/** The passcode cookie counts only while no account holds the sheet. */
async function passcodeSession(req: Request, env: ServerEnv): Promise<boolean> {
  if (!env.sessionSecret || !(await hasSession(req, env.sessionSecret))) return false;
  return !(accountsEnabled(env) && (await sheetClaimed(env).catch(() => true)));
}

async function resolveSignedIn(req: Request, env: ServerEnv): Promise<Viewer> {
  const passcode = await passcodeSession(req, env);
  if (!accountsEnabled(env)) return passcode ? { kind: "sheet", passcode, userId: null, email: null, profile: null, db: null } : { kind: "anon" };
  const db = await userClient(env);
  // getClaims verifies the session token's signature (locally with Supabase's signing keys, else via the
  // Auth server), so it's as safe as getUser but usually without a network round trip (audit M6).
  const { data } = await db.auth.getClaims();
  const claims = data?.claims as { sub?: string; email?: string } | undefined;
  const user = claims?.sub ? { id: claims.sub, email: claims.email } : null;
  if (!user) return passcode ? { kind: "sheet", passcode, userId: null, email: null, profile: null, db: null } : { kind: "anon" };
  const { data: profile } = await db.from("profiles").select("id, display_name, handle, data_source, upi_id").eq("id", user.id).maybeSingle<Profile>();
  if (!profile) return passcode ? { kind: "sheet", passcode, userId: user.id, email: user.email ?? null, profile: null, db } : { kind: "needs_profile", userId: user.id, email: user.email ?? null, db };
  if (profile.data_source === "sheet") return { kind: "sheet", passcode, userId: user.id, email: user.email ?? null, profile, db };
  return { kind: "app", userId: user.id, email: user.email ?? null, profile, db };
}

/** Single-owner mode (no accounts): anyone may view the sheet, as before. */
export function canViewSheet(v: Viewer, env: ServerEnv): boolean {
  return v.kind === "sheet" || (!accountsEnabled(env) && v.kind === "anon");
}

/**
 * The owner may change the sheet (Splits, groups, write-offs, push): either this device was unlocked with the
 * passcode, or it is signed in to the account linked to the sheet. Linking needs the passcode and only one
 * account can ever hold the sheet (profiles_one_sheet_owner), so the signed-in owner doesn't re-enter it
 * (owner, 17 Nov: "why is the locked banner here?").
 */
export function isSheetOwner(v: Viewer): boolean {
  return v.kind === "sheet" && (v.passcode || !!v.profile);
}

/** Response to send when this request may not change the sheet, or null when it may. */
export async function requireOwner(req: Request, env: ServerEnv, resolve: ViewerResolver = resolveViewer): Promise<Response | null> {
  if (!env.sessionSecret || !env.passcode) return errorJson(500, "not_configured", "Passcode gate is not configured");
  const v = await resolve(req, env).catch(() => ({ kind: "anon" }) as Viewer);
  return isSheetOwner(v) ? null : errorJson(401, "unauthorized", "This change needs the owner's account or passcode.");
}
