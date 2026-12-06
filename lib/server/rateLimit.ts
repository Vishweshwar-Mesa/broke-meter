import { createHmac, randomBytes } from "node:crypto";
import { Redis } from "@upstash/redis";

/**
 * Sliding-window rate limiter kept in memory. On Vercel each serverless instance has its own memory,
 * so this is a per-instance limit (good enough for one user; noted in CONTEXT.md).
 */
const buckets = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfterS: number } {
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return { ok: false, retryAfterS: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) buckets.clear(); // memory guard
  return { ok: true, retryAfterS: 0 };
}

export function resetRateLimits(): void {
  buckets.clear();
}

/** Best-effort client key (Vercel sets x-forwarded-for). */
export function clientKey(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}

/* ------------------------------------------------------------------ Shared limit (all instances) */

let redis: Redis | null = null;

/**
 * In-memory check first (cheap), then a fixed-window counter in Upstash shared by every serverless
 * instance, so limits hold across many users. The key is hashed (no raw IPs stored); counters expire
 * with the window. If Upstash is down or not configured, the in-memory limit still applies.
 */
export async function sharedRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  env: { kvUrl: string; kvToken: string; sessionSecret?: string },
  now = Date.now(),
): Promise<{ ok: boolean; retryAfterS: number }> {
  const local = rateLimit(key, limit, windowMs, now);
  if (!local.ok || !env.kvUrl || !env.kvToken) return local;
  try {
    redis ??= new Redis({ url: env.kvUrl, token: env.kvToken });
    const bucket = Math.floor(now / windowMs);
    const k = `bm:rl:${hashKey(key, env.sessionSecret)}:${bucket}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.pexpire(k, windowMs);
    if (n > limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil(((bucket + 1) * windowMs - now) / 1000)) };
  } catch {
    /* shared store unavailable: the per-instance limit above still applies */
  }
  return { ok: true, retryAfterS: 0 };
}

/**
 * Keys are hashed with a server secret so stored counters can't be reversed to IPs or emails (a plain
 * SHA-256 of an IPv4 address can be brute-forced in seconds). Without a secret (local dev only) a
 * per-process random salt is used.
 */
const PROCESS_SALT = randomBytes(32).toString("hex");
export function hashKey(key: string, secret?: string): string {
  return createHmac("sha256", secret || PROCESS_SALT).update(key).digest("hex").slice(0, 32);
}

const usedLocal = new Map<string, number>();
/** True the first time `key` is claimed within ttlMs (shared in Upstash; per-instance fallback). Used for one-time challenges. */
export async function claimOnce(key: string, ttlMs: number, env: { kvUrl: string; kvToken: string; sessionSecret?: string }, now = Date.now()): Promise<boolean> {
  const k = `bm:once:${hashKey(key, env.sessionSecret)}`;
  if (env.kvUrl && env.kvToken) {
    try {
      redis ??= new Redis({ url: env.kvUrl, token: env.kvToken });
      return (await redis.set(k, 1, { nx: true, px: ttlMs })) === "OK";
    } catch {
      /* fall through to the local check */
    }
  }
  for (const [kk, exp] of usedLocal) if (exp < now) usedLocal.delete(kk);
  if (usedLocal.has(k)) return false;
  usedLocal.set(k, now + ttlMs);
  return true;
}

/** Daily counters for the owner's pilot-health summary (e.g. "signin_fail"). Best effort; expire after 3 days. */
export async function bumpMetric(name: string, env: { kvUrl: string; kvToken: string }, day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)): Promise<void> {
  if (!env.kvUrl || !env.kvToken) return;
  try {
    redis ??= new Redis({ url: env.kvUrl, token: env.kvToken });
    const k = `bm:metric:${name}:${day}`;
    if ((await redis.incr(k)) === 1) await redis.expire(k, 3 * 86400);
  } catch {
    /* metrics never break a request */
  }
}

export async function readMetric(name: string, day: string, env: { kvUrl: string; kvToken: string }): Promise<number> {
  if (!env.kvUrl || !env.kvToken) return 0;
  try {
    redis ??= new Redis({ url: env.kvUrl, token: env.kvToken });
    return Number((await redis.get(`bm:metric:${name}:${day}`)) ?? 0);
  } catch {
    return 0;
  }
}
