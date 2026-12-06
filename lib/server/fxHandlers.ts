/**
 * GET /api/fx?from=YYYY-MM-DD&to=YYYY-MM-DD → ECB daily rates (per 1 EUR) for INR, USD, SGD, GBP, CHF, via the free
 * Frankfurter service (no key). Public: rates are not personal and no user data is sent. Cached in KV: past ranges
 * for 30 days, ranges reaching today for 6 hours. Range ≤ 400 days.
 */
import { z } from "zod";
import { getEnv, type ServerEnv } from "./env";
import { errorJson, json } from "./http";
import { clientKey, rateLimit } from "./rateLimit";
import { getStore } from "./store";
import { istDate } from "../dates";
import type { FxTable } from "../currency";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Upstream = z.object({ rates: z.record(z.string(), z.record(z.string(), z.number())) });
const SYMBOLS = "INR,USD,SGD,GBP,CHF";

export async function fetchRates(from: string, to: string, f: typeof fetch = fetch): Promise<FxTable> {
  const r = await f(`https://api.frankfurter.dev/v1/${from}..${to}?base=EUR&symbols=${SYMBOLS}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`fx_${r.status}`);
  const p = Upstream.safeParse(await r.json());
  if (!p.success) throw new Error("fx_shape");
  const days = Object.keys(p.data.rates).sort();
  return { rates: p.data.rates as FxTable["rates"], latest: days.at(-1) };
}

export async function handleFx(req: Request, env: ServerEnv = getEnv(), f: typeof fetch = fetch): Promise<Response> {
  const rl = rateLimit(`fx:${clientKey(req)}`, 30, 60_000, Date.now());
  if (!rl.ok) return errorJson(429, "rate_limited", "Too many requests.");
  const u = new URL(req.url);
  const today = istDate(new Date());
  const to = Day.safeParse(u.searchParams.get("to") ?? today);
  const from = Day.safeParse(u.searchParams.get("from") ?? today);
  if (!to.success || !from.success) return errorJson(400, "invalid", "Dates must be YYYY-MM-DD.");
  // Start a week earlier so a weekend/holiday at the start still has a previous published rate.
  const start = new Date(Date.parse(`${from.data}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const end = to.data > today ? today : to.data;
  if (start > end || (Date.parse(end) - Date.parse(start)) / 86_400_000 > 420) return errorJson(400, "invalid", "Range too long.");
  const key = `bm:fx:${start}:${end}`;
  const kv = getStore(env).kv;
  const cached = await kv.get<FxTable>(key).catch(() => null);
  if (cached) return json({ ok: true, fx: cached }, 200, { "Cache-Control": "public, max-age=3600" });
  try {
    const fx = await fetchRates(start, end, f);
    await kv.set(key, fx, end >= today ? 6 * 3600 : 30 * 86400).catch(() => {});
    return json({ ok: true, fx }, 200, { "Cache-Control": "public, max-age=3600" });
  } catch {
    return errorJson(502, "fx_unavailable", "Exchange rates are unavailable right now.");
  }
}
