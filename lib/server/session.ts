/**
 * Passcode session: a signed token "v1.<expiresAtMs>.<hmacHex>" in an HTTP-only cookie (~90 days).
 * HMAC-SHA256 via Web Crypto so it works in both middleware (edge) and route handlers (node).
 */
export const SESSION_COOKIE = "bm_session";

/**
 * The key that signs device unlocks: SESSION_SECRET combined with the current passcode, so changing
 * the passcode logs out every device at once (audit M5). Used by getEnv and the middleware alike.
 */
export function sessionKeyOf(secret: string | undefined, passcode: string | undefined): string {
  if (!secret) return "";
  return passcode ? `${secret}\u0000${passcode}` : secret;
}
export const SESSION_TTL_MS = 90 * 24 * 3600 * 1000;

const enc = new TextEncoder();

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare (length leak only). */
export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i % a.length) || 0) ^ (b.charCodeAt(i % b.length) || 0);
  return diff === 0;
}

export async function signSession(secret: string, now = Date.now()): Promise<string> {
  if (!secret) throw new Error("SESSION_SECRET not set");
  const exp = String(now + SESSION_TTL_MS);
  return `v1.${exp}.${await hmacHex(secret, `v1.${exp}`)}`;
}

export async function verifySession(token: string | undefined | null, secret: string, now = Date.now()): Promise<boolean> {
  if (!token || !secret) return false;
  const m = /^v1\.(\d{10,16})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  if (Number(m[1]) <= now) return false;
  return safeEqual(m[2], await hmacHex(secret, `v1.${m[1]}`));
}

/** Read one cookie from a Cookie header. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export async function hasSession(req: Request, secret: string): Promise<boolean> {
  return verifySession(readCookie(req.headers.get("cookie"), SESSION_COOKIE), secret);
}
