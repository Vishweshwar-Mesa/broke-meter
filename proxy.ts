/**
 * Access rules.
 *  - Accounts (Supabase) on: pages and data need a signed-in account (or the owner's passcode session).
 *    The middleware refreshes the Supabase session cookie; route handlers decide whose data to return
 *    (lib/server/viewer.ts) and re-check everything (defence in depth). /signin and auth routes are open.
 *  - Accounts off (single-owner mode, as chosen 2026-11-14): VIEWING is public; every CHANGE needs the
 *    passcode session cookie.
 * Sheet changes (Splits writes, groups, write-offs, push) always need the passcode session, so another
 * account can never change the owner's sheet. /api/notify/check uses NOTIFY_SECRET instead.
 */
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionKeyOf, verifySession } from "@/lib/server/session";

const AUTH_COOKIE_OPTIONS = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" }; // same as lib/server/supabase.ts

const PUBLIC_API = [/^\/api\/fx$/, /^\/api\/session$/, /^\/api\/notify\/check$/, /^\/api\/auth\/(email|verify|google|signout|challenge)$/, /^\/api\/version$/, /^\/api\/cron\/daily$/];
const PUBLIC_READ_API = [/^\/api\/transactions$/, /^\/api\/push\/config$/, /^\/api\/activity$/];
/** Sheet changes: the handler allows them for the passcode session or the signed-in account linked to the sheet. */
const OWNER_API = [/^\/api\/splits\/(action|writeoff|recurring)$/, /^\/api\/groups$/, /^\/api\/share$/, /^\/api\/pilot$/, /^\/api\/push\/(subscribe|unsubscribe|prefs|test)$/];
/** Routes for any signed-in account (handlers check the account and RLS limits it to its own rows). */
const ACCOUNT_API = [/^\/api\/profile(\/upi)?$/, /^\/api\/account\/link-sheet$/, /^\/api\/expenses(\/import)?$/, /^\/api\/sources$/, /^\/api\/account(\/export)?$/, /^\/api\/feedback$/, /^\/api\/budget$/, /^\/api\/income$/, /^\/api\/accounts$/, /^\/api\/onetime$/];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const res = NextResponse.next({ request: req });

  // Refresh the Supabase session (if any) so server code sees a valid user.
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  let signedIn = false;
  if (url && key && req.cookies.getAll().some((c) => c.name.startsWith("sb-"))) {
    const sb = createServerClient(url, key, {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => {
          for (const { name, value, options } of list) {
            req.cookies.set(name, value);
            res.cookies.set(name, value, { ...options, ...AUTH_COOKIE_OPTIONS }); // HttpOnly (P2)
          }
        },
      },
    });
    signedIn = !!(await sb.auth.getClaims()).data?.claims?.sub; // also refreshes an expired session
  }

  if (!pathname.startsWith("/api/")) return res; // pages: app/page.tsx decides (sign-in, welcome, dashboard)
  if (PUBLIC_API.some((re) => re.test(pathname))) return res;
  if (req.method === "GET" && PUBLIC_READ_API.some((re) => re.test(pathname))) return res; // handlers enforce viewer
  if (signedIn && ACCOUNT_API.some((re) => re.test(pathname))) return res;
  if (signedIn && OWNER_API.some((re) => re.test(pathname))) return res; // handler: owner account or passcode, else 401
  const secret = sessionKeyOf(process.env.SESSION_SECRET, process.env.DASHBOARD_PASSCODE);
  if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value, secret)) return res;
  return NextResponse.json(
    { ok: false, error: secret ? "unauthorized" : "not_configured", message: signedIn ? "This change needs the owner's passcode." : "Sign in or enter the passcode to make changes." },
    { status: secret ? 401 : 500, headers: { "Cache-Control": "no-store" } },
  );
}

export const config = { matcher: ["/((?!_next/static|_next/image|icons/|apple-touch-icon|theme.js|sw.js|manifest.webmanifest|favicon.ico).*)"] };
