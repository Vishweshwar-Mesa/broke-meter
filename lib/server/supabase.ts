/**
 * Supabase clients, server-side only (no NEXT_PUBLIC keys; the browser never talks to Supabase directly).
 *  - userClient(): acts as the signed-in user, so Row Level Security applies to every query.
 *  - adminClient(): service role, bypasses RLS. Used ONLY for the owner's sheet link (data_source),
 *    after the passcode check. Never for reading or writing anyone's expenses.
 */
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { ServerEnv } from "./env";

export function accountsEnabled(env: Pick<ServerEnv, "supabaseUrl" | "supabaseAnonKey">): boolean {
  return !!env.supabaseUrl && !!env.supabaseAnonKey;
}

/**
 * Auth cookies are HttpOnly (audit P2): the browser never needs to read them because it never talks to
 * Supabase directly, so a script injected into the page can't steal a session.
 */
export const AUTH_COOKIE_OPTIONS = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

/** RLS-bound client for route handlers and server components; refreshes auth cookies when it can. */
export async function userClient(env: Pick<ServerEnv, "supabaseUrl" | "supabaseAnonKey">): Promise<SupabaseClient> {
  const store = await cookies();
  return createServerClient(env.supabaseUrl, env.supabaseAnonKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, { ...options, ...AUTH_COOKIE_OPTIONS });
        } catch {
          /* called from a server component: cookies are read-only there; middleware refreshes them */
        }
      },
    },
  });
}

export function adminClient(env: Pick<ServerEnv, "supabaseUrl" | "supabaseServiceKey">): SupabaseClient {
  if (!env.supabaseUrl || !env.supabaseServiceKey) throw new Error("supabase_admin_not_configured");
  return createClient(env.supabaseUrl, env.supabaseServiceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}
