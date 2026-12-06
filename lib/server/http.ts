/** Small response helpers and request guards shared by the API routes. */
import { getEnv, type ServerEnv } from "./env";
import { hasSession } from "./session";

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...NO_STORE, ...headers } });
}

export function errorJson(status: number, error: string, message?: string, extra: Record<string, unknown> = {}): Response {
  return json({ ok: false, error, ...(message ? { message } : {}), ...extra }, status);
}

/** Fails closed when the gate isn't configured. Returns a Response to send, or null when allowed. */
export async function requireSession(req: Request, env: ServerEnv = getEnv()): Promise<Response | null> {
  if (!env.sessionSecret || !env.passcode) return errorJson(500, "not_configured", "Passcode gate is not configured");
  if (!(await hasSession(req, env.sessionSecret))) return errorJson(401, "unauthorized");
  return null;
}

export const CSRF_HEADER = "x-broke-meter";

/**
 * CSRF for state-changing routes: the Origin (or Sec-Fetch-Site) must be this site, and the custom
 * header must be present (a cross-site form or simple request cannot set it).
 */
export function sameOrigin(req: Request): boolean {
  if (req.headers.get(CSRF_HEADER) !== "1") return false;
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (origin) {
    try {
      // Scheme too: in production only https counts (an http page on the same host is not this site).
      const u = new URL(origin);
      const proto = req.headers.get("x-forwarded-proto") ?? (process.env.NODE_ENV === "production" ? "https" : u.protocol.slice(0, -1));
      return !!host && u.host === host && u.protocol === `${proto}:`;
    } catch {
      return false;
    }
  }
  return req.headers.get("sec-fetch-site") === "same-origin";
}

/** "iPhone · Safari", "Mac · Chrome" … from the user agent, for the action log. Never the IP. */
export function deviceOf(req: Request): string {
  const ua = req.headers.get("user-agent") ?? "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Unknown device";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return br ? `${os} · ${br}` : os;
}
