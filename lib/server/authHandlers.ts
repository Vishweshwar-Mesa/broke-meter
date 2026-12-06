/**
 * Accounts: email sign-in (6-digit code typed in the app, or the link), Google, sign-out, profile,
 * and linking the owner's account to the Google Sheet (passcode-gated). Supabase Auth holds identities;
 * nothing here logs emails or codes.
 */
import { z } from "zod";
import { getEnv, type ServerEnv } from "./env";
import { errorJson, json, sameOrigin, deviceOf } from "./http";
import { bumpMetric, claimOnce, clientKey, sharedRateLimit } from "./rateLimit";
import { createHmac, randomBytes } from "node:crypto";
import { checkNonce } from "../pow";
import { isVpa } from "../upi";
import { safeEqual, sessionCookie, signSession } from "./session";
import { accountsEnabled, adminClient, userClient } from "./supabase";
import { resolveViewer } from "./viewer";
import { PRIVACY_VERSION } from "./accountHandlers";

const off = () => errorJson(404, "accounts_disabled", "Accounts aren't set up.");
const origin = (req: Request) => new URL(req.url).origin;

/* ------------------------------------------------------------------ Anti-bot for sign-in codes */

/** Proof-of-work difficulty (~1 s on a phone). */
export const POW_BITS = 18;
const CHALLENGE_TTL_MS = 5 * 60_000;
/** Per email address and app-wide caps on sign-in emails (on top of the per-network limit). */
export const EMAIL_LIMITS = { perEmailPerHour: 3, globalPerHour: 60, perIpPer10Min: 10 } // per network: loose because phones share carrier IPs; per-email, global caps and proof of work do the real work;

const sign = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("hex").slice(0, 32);

export function issueChallenge(secret: string, now = Date.now()): string {
  const payload = `v1.${now + CHALLENGE_TTL_MS}.${randomBytes(12).toString("hex")}`;
  return `${payload}.${sign(secret, payload)}`;
}

/** Signed by us, not expired, the nonce solves it, and it hasn't been used before. */
export async function checkChallenge(env: ServerEnv, challenge: unknown, nonce: unknown, now = Date.now()): Promise<boolean> {
  if (typeof challenge !== "string" || typeof nonce !== "number" || !env.sessionSecret) return false;
  const m = /^(v1\.(\d{13})\.[0-9a-f]{24})\.([0-9a-f]{32})$/.exec(challenge);
  if (!m || sign(env.sessionSecret, m[1]!) !== m[3] || Number(m[2]) < now) return false;
  if (!checkNonce(challenge, nonce, POW_BITS)) return false;
  return claimOnce(`pow:${challenge}`, CHALLENGE_TTL_MS, env, now);
}

/** GET /api/auth/challenge: a fresh puzzle for the sign-in form. */
export function handleChallenge(env: ServerEnv = getEnv()): Response {
  if (!accountsEnabled(env) || !env.sessionSecret) return off();
  return json({ ok: true, challenge: issueChallenge(env.sessionSecret), bits: POW_BITS });
}

const EmailSchema = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(200),
  challenge: z.string().max(200),
  nonce: z.number().int().min(0),
  /** Honeypot: a field real people never see or fill. */
  website: z.string().max(200).optional(),
});

/** POST /api/auth/email {email}: sends a sign-in email with a 6-digit code (and a link). Same reply whether or not the account exists. */
export async function handleEmailStart(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = await sharedRateLimit(`auth-email:${clientKey(req)}`, EMAIL_LIMITS.perIpPer10Min, 10 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many tries. Wait a few minutes.", { retryAfterS: rl.retryAfterS });
  const parsed = EmailSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_email", "Enter a valid email address.");
  if (parsed.data.website) return json({ ok: true }); // bot filled the hidden field: say ok, send nothing
  if (!(await checkChallenge(env, parsed.data.challenge, parsed.data.nonce))) return errorJson(400, "challenge_failed", "Couldn't verify this device. Try again.");
  const perEmail = await sharedRateLimit(`auth-email-to:${parsed.data.email}`, EMAIL_LIMITS.perEmailPerHour, 60 * 60_000, env);
  if (!perEmail.ok) return errorJson(429, "email_rate_limited", "We've sent this address a few codes already. Use the latest one, or try again in an hour.", { retryAfterS: perEmail.retryAfterS });
  const global = await sharedRateLimit("auth-email-global", EMAIL_LIMITS.globalPerHour, 60 * 60_000, env);
  if (!global.ok) return errorJson(429, "email_busy", "Sign-in emails are busy right now. Use Continue with Google, or try again shortly.", { retryAfterS: global.retryAfterS });
  const db = await userClient(env);
  const { error } = await db.auth.signInWithOtp({ email: parsed.data.email, options: { shouldCreateUser: true, emailRedirectTo: `${origin(req)}/auth/callback` } });
  if (error) {
    console.error(`auth email: ${error.code ?? error.status ?? "error"}`); // code only
    await bumpMetric("email_fail", env);
    if (error.status === 429) return errorJson(429, "email_rate_limited", "Too many emails sent. Try again in a little while.");
    return errorJson(502, "email_failed", "Couldn't send the email. Try again.");
  }
  return json({ ok: true });
}

const VerifySchema = z.strictObject({ email: z.string().trim().toLowerCase().email().max(200), code: z.string().trim().regex(/^\d{6,10}$/) });

/** POST /api/auth/verify {email, code}: signs this device in (works inside the iPhone home-screen app). */
export async function handleEmailVerify(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = await sharedRateLimit(`auth-verify:${clientKey(req)}`, 10, 10 * 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many tries. Wait a few minutes.", { retryAfterS: rl.retryAfterS });
  const parsed = VerifySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_code", "Enter the code from the email.");
  // Guessing protection per address, not just per network (codes are 6 digits).
  const perEmail = await sharedRateLimit(`auth-verify-for:${parsed.data.email}`, 8, 10 * 60_000, env);
  if (!perEmail.ok) return errorJson(429, "rate_limited", "Too many wrong codes. Request a new code in a few minutes.", { retryAfterS: perEmail.retryAfterS });
  const db = await userClient(env);
  const { data, error } = await db.auth.verifyOtp({ email: parsed.data.email, token: parsed.data.code, type: "email" });
  if (error || !data.user) {
    await bumpMetric("signin_fail", env);
    return errorJson(401, "wrong_code", "That code didn't work. Check it, or send a new one.");
  }
  const { data: profile } = await db.from("profiles").select("id").eq("id", data.user.id).maybeSingle();
  return json({ ok: true, next: profile ? "/" : "/welcome" });
}

/** GET /api/auth/google: starts Google sign-in (PKCE; the verifier lives in a cookie on this device). */
export async function handleGoogleStart(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  const db = await userClient(env);
  const { data, error } = await db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${origin(req)}/auth/callback`, skipBrowserRedirect: true } });
  if (error || !data.url) return Response.redirect(`${origin(req)}/signin?error=google`, 303);
  return Response.redirect(data.url, 303);
}

/** GET /auth/callback?code=… (Google, email link) or ?token_hash=…&type=… (email link without PKCE). */
export async function handleAuthCallback(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  const url = new URL(req.url);
  if (!accountsEnabled(env)) return Response.redirect(`${url.origin}/`, 303);
  const db = await userClient(env);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  let ok = false;
  if (code) ok = !(await db.auth.exchangeCodeForSession(code)).error;
  else if (tokenHash && (type === "email" || type === "magiclink" || type === "signup")) ok = !(await db.auth.verifyOtp({ token_hash: tokenHash, type: type === "signup" ? "signup" : "email" })).error;
  if (!ok) return Response.redirect(`${url.origin}/signin?error=link`, 303);
  return Response.redirect(`${url.origin}/`, 303); // the home page sends new accounts to /welcome
}

/** POST /api/auth/signout */
export async function handleSignOut(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  if (accountsEnabled(env)) await (await userClient(env)).auth.signOut().catch(() => {});
  return json({ ok: true });
}

/* ------------------------------------------------------------------ Profile */

export const ProfileSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter your name").max(60).refine((s) => !/[\u0000-\u001f<>]/.test(s), "Use letters, numbers and spaces"),
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{3,20}$/, "3–20 letters, numbers or _")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  /** Required when the account is first created: agreement to the privacy notice (DPDP consent). */
  consent: z.boolean().optional(),
});

/** POST /api/profile {name, handle?}: create or update my profile (RLS: only my row; data_source can't be set here). */
export async function handleProfile(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const parsed = ProfileSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, "invalid_profile", parsed.error.issues[0]?.message ?? "Check your name.");
  const db = await userClient(env);
  const { data: u } = await db.auth.getUser();
  if (!u.user) return errorJson(401, "signed_out", "Sign in first.");
  const row = { display_name: parsed.data.name, handle: parsed.data.handle ?? null };
  const { data: existing } = await db.from("profiles").select("id").eq("id", u.user.id).maybeSingle();
  if (!existing && parsed.data.consent !== true) return errorJson(400, "consent_required", "Please agree to the privacy notice to continue.");
  const { error } = existing
    ? await db.from("profiles").update(row).eq("id", u.user.id)
    : await db.from("profiles").insert({ id: u.user.id, ...row, consent_at: new Date().toISOString(), privacy_version: PRIVACY_VERSION });
  if (error) {
    if (error.code === "23505") return errorJson(409, "handle_taken", "That username is taken. Try another.");
    return errorJson(502, "profile_failed", "Couldn't save your profile. Try again.");
  }
  await db.from("action_log").insert({ owner_id: u.user.id, action: existing ? "profile_update" : "profile_create", ok: true, summary: existing ? "Updated profile" : "Created account", device: deviceOf(req) });
  return json({ ok: true });
}

/** POST /api/profile/upi {upi} — the account's own UPI ID for settle-up links ("" clears it). */
export async function handleUpi(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const p = z.strictObject({ upi: z.string().trim().max(330) }).safeParse(await req.json().catch(() => null));
  if (!p.success || (p.data.upi && !isVpa(p.data.upi))) return errorJson(400, "invalid_upi", "Enter a UPI ID like name@okaxis.");
  const db = await userClient(env);
  const { data: u } = await db.auth.getUser();
  if (!u.user) return errorJson(401, "signed_out", "Sign in first.");
  const { error } = await db.from("profiles").update({ upi_id: p.data.upi || null }).eq("id", u.user.id);
  if (error) return errorJson(502, "save_failed", "Couldn't save. Try again.");
  return json({ ok: true });
}

/**
 * POST /api/account/link-sheet {passcode}: the owner links their signed-in account to the Google Sheet.
 * Only the dashboard passcode unlocks this; it sets profiles.data_source = 'sheet' with the service role
 * (users can't set that column themselves) and also unlocks changes on this device, as the passcode always has.
 */
export async function handleLinkSheet(req: Request, env: ServerEnv = getEnv()): Promise<Response> {
  if (!accountsEnabled(env)) return off();
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const rl = await sharedRateLimit(`login:${clientKey(req)}`, 5, 60_000, env); // same bucket as the passcode unlock
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many tries. Wait a few minutes.", { retryAfterS: rl.retryAfterS });
  const body = z.strictObject({ passcode: z.string().min(1).max(200) }).safeParse(await req.json().catch(() => null));
  if (!body.success || !env.passcode || !safeEqual(body.data.passcode, env.passcode)) return errorJson(401, "wrong_passcode", "That passcode isn't right.");
  const viewer = await resolveViewer(req, env);
  if (viewer.kind === "anon" || viewer.kind === "demo") return errorJson(401, "signed_out", "Sign in first.");
  const userId = viewer.userId;
  if (!userId) return errorJson(401, "signed_out", "Sign in to your account first, then link the sheet.");
  const admin = adminClient(env);
  // Only one account may hold the sheet, and once claimed it can't be moved by anyone else (even with the passcode).
  const { data: holder } = await admin.from("profiles").select("id").eq("data_source", "sheet").neq("id", userId).limit(1);
  if (holder?.length) return errorJson(409, "already_linked", "The sheet is already linked to its owner's account.");
  const name = viewer.kind === "needs_profile" ? env.userName : (viewer.profile?.display_name ?? env.userName);
  const { error } = await admin.from("profiles").upsert({ id: userId, display_name: name, data_source: "sheet" }, { onConflict: "id" });
  if (error) return errorJson(502, "link_failed", "Couldn't link the sheet. Try again.");
  await admin.from("action_log").insert({ owner_id: userId, action: "link_sheet", ok: true, summary: "Linked this account to the Google Sheet", device: deviceOf(req) });
  const token = await signSession(env.sessionSecret);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, env.production) });
}
