/**
 * View-only share links (owner, 18 Nov 2026: "I am sending it to show someone else… anyone with the link
 * should be able to view my data"). The owner makes a link from Profile & settings; whoever opens it sees
 * the owner's dashboard read-only (no passcode, no sign-in) until the link expires. Nothing can be changed
 * through it: a guest is a sheet viewer with neither the passcode nor the owner's account, so every
 * requireOwner/canEdit check refuses them.
 *  - Token "s1.<issuedMs>.<expiresMs>.<hmac>" signed with the session key (SESSION_SECRET + passcode), so
 *    changing the passcode also ends every link. No storage needed per link.
 *  - "Stop sharing" stores a revoke time; links issued at or before it stop working at once.
 */
import { readCookie } from "./session";
import { safeEqual } from "./session";

export const SHARE_COOKIE = "bm_share";
export const SHARE_HOURS = [24, 72, 168] as const;
const RE = /^s1\.(\d{10,16})\.(\d{10,16})\.([0-9a-f]{64})$/;
const enc = new TextEncoder();

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signShare(secret: string, hours: number, now = Date.now()): Promise<{ token: string; until: number }> {
  if (!secret) throw new Error("SESSION_SECRET not set");
  const until = now + hours * 3600 * 1000;
  const body = `s1.${now}.${until}`;
  return { token: `${body}.${await hmacHex(secret, `share.${body}`)}`, until };
}

/** The link's expiry (ms) when it is genuine, unexpired and not revoked; otherwise null. */
export async function verifyShare(token: string | null | undefined, secret: string, revokedAt: number, now = Date.now()): Promise<number | null> {
  if (!token || !secret) return null;
  const m = RE.exec(token);
  if (!m) return null;
  const issued = Number(m[1]), until = Number(m[2]);
  if (until <= now || issued <= revokedAt || issued > now + 60_000) return null;
  return safeEqual(m[3]!, await hmacHex(secret, `share.s1.${m[1]}.${m[2]}`)) ? until : null;
}

export const shareTokenOf = (req: Request) => readCookie(req.headers.get("cookie"), SHARE_COOKIE);

export function shareCookie(token: string, until: number, secure: boolean, now = Date.now()): string {
  const age = Math.max(0, Math.floor((until - now) / 1000));
  return `${SHARE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;
}
