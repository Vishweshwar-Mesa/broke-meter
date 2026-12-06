/**
 * App-owned state (never in the sheet): push subscriptions, notification prefs, sent event keys,
 * recent notifications and rows the app edited recently. Upstash Redis when KV_REST_API_* are set,
 * otherwise an in-memory store (dev / fixture / tests only — not durable on Vercel).
 */
import { BudgetPlanSchema, type BudgetPlan } from "../budget";
import type { MerchantTags } from "../spendTags";
import { AccountsStateSchema, type AccountsState } from "../accounts";
import { Redis } from "@upstash/redis";
import { z } from "zod";
import { DEFAULT_PREFS, NOTIFY_TYPES, type NotifyPrefs } from "../notify";
import type { ServerEnv } from "./env";
import type { Group } from "../groups";
import { RecurringSchema, type Recurring } from "../splitwise";

export interface KV {
  readonly kind: "upstash" | "memory";
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Which of these keys exist. */
  exists(keys: string[]): Promise<boolean[]>;
  /** Append-only log: push to the head, keep the newest `cap`. */
  logPush(key: string, value: unknown, cap: number): Promise<void>;
  /** Newest first. */
  logRange(key: string, start: number, stop: number): Promise<unknown[]>;
  /** Short exclusive lock (true = acquired). Released by unlock or when ttlMs passes. */
  tryLock(key: string, token: string, ttlMs: number): Promise<boolean>;
  unlock(key: string, token: string): Promise<void>;
}

export class MemoryKV implements KV {
  readonly kind = "memory" as const;
  private m = new Map<string, { v: string; exp: number | null }>();
  constructor(private now: () => number = Date.now) {}
  private live(key: string) {
    const e = this.m.get(key);
    if (e && e.exp !== null && e.exp <= this.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e;
  }
  async get<T>(key: string) {
    const e = this.live(key);
    return e ? (JSON.parse(e.v) as T) : null;
  }
  async set(key: string, value: unknown, ttl?: number) {
    this.m.set(key, { v: JSON.stringify(value), exp: ttl ? this.now() + ttl * 1000 : null });
  }
  async del(key: string) {
    this.m.delete(key);
  }
  async exists(keys: string[]) {
    return keys.map((k) => !!this.live(k));
  }
  private lists = new Map<string, string[]>();
  async logPush(key: string, value: unknown, cap: number) {
    const l = this.lists.get(key) ?? [];
    l.unshift(JSON.stringify(value));
    this.lists.set(key, l.slice(0, cap));
  }
  async logRange(key: string, start: number, stop: number) {
    return (this.lists.get(key) ?? []).slice(start, stop + 1).map((x) => JSON.parse(x));
  }
  async tryLock(key: string, token: string, ttlMs: number) {
    if (this.live(key)) return false;
    this.m.set(key, { v: JSON.stringify(token), exp: this.now() + ttlMs });
    return true;
  }
  async unlock(key: string, token: string) {
    if (this.live(key)?.v === JSON.stringify(token)) this.m.delete(key);
  }
}

class UpstashKV implements KV {
  readonly kind = "upstash" as const;
  private r: Redis;
  constructor(url: string, token: string) {
    this.r = new Redis({ url, token });
  }
  async get<T>(key: string) {
    return (await this.r.get<T>(key)) ?? null;
  }
  async set(key: string, value: unknown, ttl?: number) {
    if (ttl) await this.r.set(key, value, { ex: ttl });
    else await this.r.set(key, value);
  }
  async del(key: string) {
    await this.r.del(key);
  }
  async exists(keys: string[]) {
    if (!keys.length) return [];
    const vals = await this.r.mget<unknown[]>(...keys);
    return vals.map((v) => v !== null && v !== undefined);
  }
  async logPush(key: string, value: unknown, cap: number) {
    await this.r.lpush(key, JSON.stringify(value));
    await this.r.ltrim(key, 0, cap - 1);
  }
  async logRange(key: string, start: number, stop: number) {
    const raw = await this.r.lrange<unknown>(key, start, stop);
    return raw.map((x) => (typeof x === "string" ? JSON.parse(x) : x));
  }
  async tryLock(key: string, token: string, ttlMs: number) {
    return (await this.r.set(key, token, { nx: true, px: ttlMs })) === "OK";
  }
  async unlock(key: string, token: string) {
    // Delete only our own lock (it may have expired and been taken by another request).
    await this.r.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", [key], [token]);
  }
}

/**
 * Read-modify-write under a short lock (audit P2: "Redis-safe groups/write-offs"). Two phones changing
 * groups at the same moment used to overwrite each other; now the second waits for the first.
 */
export async function withLock<T>(kv: KV, key: string, fn: () => Promise<T>, opts: { ttlMs?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const ttlMs = opts.ttlMs ?? 5000, waitMs = opts.waitMs ?? 4000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lockKey = `bm:lock:${key}`;
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  for (let waited = 0; !(await kv.tryLock(lockKey, token, ttlMs)); waited += 50) {
    if (waited >= waitMs) throw new Error("store_busy");
    await sleep(50);
  }
  try {
    return await fn();
  } finally {
    await kv.unlock(lockKey, token).catch(() => {});
  }
}

/* ------------------------------------------------------------------ Schemas */

/**
 * Push endpoints must belong to a real browser push service (audit P2): otherwise a stored "subscription"
 * could make the server send requests to any URL (server-side request forgery).
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^(.+\.)?push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^push\.services\.mozilla\.com$/, /^(.+\.)?notify\.windows\.com$/];
export function isPushEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

export const PushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).startsWith("https://").refine(isPushEndpoint, "Not a browser push service"),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});
export type StoredSubscription = z.infer<typeof PushSubscriptionSchema> & { createdAt: string };

const hhmm = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/);
export const PrefsSchema = z.strictObject({
  // Optional per type so prefs saved before a new type existed still load (the new type takes its default).
  enabled: z.strictObject(Object.fromEntries(NOTIFY_TYPES.map((t) => [String(t), z.boolean().optional()])) as Record<string, z.ZodOptional<z.ZodBoolean>>),
  hideDetails: z.boolean(),
  quietStart: hhmm,
  quietEnd: hhmm,
});

export const ACTION_LOG_CAP = 5000;
export type ActionLogEntry = {
  at: string;
  /** e.g. "set_paid", "add_split", "edit_split", "remove_from_split", "set_name", "merge_names", "write_off", "undo_write_off", "group", "notification_prefs", "push_subscribe", "push_unsubscribe", "push_test", "unlock". */
  action: string;
  ok: boolean;
  /** Short human summary, e.g. "Marked row 12 paid (₹366.25)". */
  summary: string;
  rows?: number[];
  /** Cell changes [row, column, before, after]. */
  changes?: Array<[number, string, unknown, unknown]>;
  /** Rows added [name, description, share]. */
  added?: Array<[unknown, unknown, unknown]>;
  error?: string;
  /** Device the change came from (browser + OS from the user agent), never an IP. */
  device?: string;
};

export type RecentItem = { at: string; type: number; title: string; body: string; url: string };

/* ------------------------------------------------------------------ Store */

const K = {
  subs: "bm:subs",
  prefs: "bm:prefs",
  recent: "bm:recent",
  own: "bm:own-edits",
  writeOffs: "bm:writeoffs",
  oneTime: "bm:onetime",
  merchantTags: "bm:merchanttags",
  actions: "bm:actions",
  groups: "bm:groups",
  budget: "bm:budget",
  accounts: "bm:accounts",
  shareRevoked: "bm:share:revoked",
  recurring: "bm:recurring",
  sent: (key: string) => `bm:sent:${key}`,
};
export const SENT_TTL_S = 60 * 24 * 3600;
const OWN_TTL_MS = 24 * 3600 * 1000;
const RECENT_CAP = 20;
const SUBS_CAP = 10;

export class Store {
  constructor(public kv: KV) {}

  async subscriptions(): Promise<StoredSubscription[]> {
    return (await this.kv.get<StoredSubscription[]>(K.subs)) ?? [];
  }
  async addSubscription(sub: z.infer<typeof PushSubscriptionSchema>, now = new Date()): Promise<number> {
    return withLock(this.kv, K.subs, async () => {
      const list = (await this.subscriptions()).filter((s) => s.endpoint !== sub.endpoint);
      list.push({ ...sub, createdAt: now.toISOString() });
      const capped = list.slice(-SUBS_CAP);
      await this.kv.set(K.subs, capped);
      return capped.length;
    });
  }
  async removeSubscription(endpoint: string): Promise<void> {
    await withLock(this.kv, K.subs, async () => {
      const list = await this.subscriptions();
      const next = list.filter((s) => s.endpoint !== endpoint);
      if (next.length !== list.length) await this.kv.set(K.subs, next);
    });
  }

  /** Prefs merged over defaults (unknown/old shapes fall back to defaults). Env quiet hours seed the default. */
  async prefs(defaults: Partial<NotifyPrefs> = {}): Promise<NotifyPrefs> {
    const base: NotifyPrefs = { ...DEFAULT_PREFS, ...defaults, enabled: { ...DEFAULT_PREFS.enabled } };
    const saved = PrefsSchema.safeParse(await this.kv.get(K.prefs));
    if (!saved.success) return base;
    return { ...(saved.data as unknown as NotifyPrefs), enabled: { ...base.enabled, ...(saved.data.enabled as Partial<NotifyPrefs["enabled"]>) } as NotifyPrefs["enabled"] };
  }
  async savePrefs(p: NotifyPrefs): Promise<void> {
    await this.kv.set(K.prefs, p);
  }

  async sentAmong(keys: string[]): Promise<Set<string>> {
    const ex = await this.kv.exists(keys.map(K.sent));
    return new Set(keys.filter((_, i) => ex[i]));
  }
  async markSent(keys: string[]): Promise<void> {
    for (const k of keys) await this.kv.set(K.sent(k), 1, SENT_TTL_S);
  }

  async recent(): Promise<RecentItem[]> {
    return (await this.kv.get<RecentItem[]>(K.recent)) ?? [];
  }
  async addRecent(items: RecentItem[]): Promise<void> {
    if (!items.length) return;
    await withLock(this.kv, K.recent, async () => this.kv.set(K.recent, [...items, ...(await this.recent())].slice(0, RECENT_CAP)));
  }

  /**
   * Action log (owner: "a time log of every edit, kept on the server, not the front end"). One entry per
   * change attempted from the app — applied or refused — newest first, last 5,000 kept. Views/navigation
   * and previews (dry runs) are not logged.
   */
  async logAction(e: Omit<ActionLogEntry, "at"> & { at?: string }): Promise<void> {
    await this.kv.logPush(K.actions, { at: e.at ?? new Date().toISOString(), ...e }, ACTION_LOG_CAP);
  }
  async actions(limit = 200, offset = 0): Promise<ActionLogEntry[]> {
    return (await this.kv.logRange(K.actions, offset, offset + limit - 1)) as ActionLogEntry[];
  }

  /** Splitwise-style groups (lib/groups.ts), app state only. */
  async groups(): Promise<Group[]> {
    return (await this.kv.get<Group[]>(K.groups)) ?? [];
  }
  async setGroups(g: Group[]): Promise<void> {
    await this.kv.set(K.groups, g);
  }
  /** Change groups safely when two requests race (read, change and save under one lock). */
  async updateGroups<R extends { ok: boolean; groups?: Group[] }>(fn: (g: Group[]) => R): Promise<R> {
    return withLock(this.kv, K.groups, async () => {
      const r = fn(await this.groups());
      if (r.ok && r.groups) await this.setGroups(r.groups);
      return r;
    });
  }
  /** Repeating bills (monthly split templates; each month is confirmed by hand). Invalid entries are dropped. */
  async recurring(): Promise<Recurring[]> {
    const raw = (await this.kv.get<unknown[]>(K.recurring)) ?? [];
    return (Array.isArray(raw) ? raw : []).flatMap((x) => {
      const p = RecurringSchema.safeParse(x);
      return p.success ? [p.data] : [];
    });
  }
  async updateRecurring<R extends { ok: boolean; list?: Recurring[] }>(fn: (l: Recurring[]) => R): Promise<R> {
    return withLock(this.kv, K.recurring, async () => {
      const r = fn(await this.recurring());
      if (r.ok && r.list) await this.kv.set(K.recurring, r.list);
      return r;
    });
  }
  /** The owner's budget plan (accounts keep theirs in Supabase user_state). */
  async budget(): Promise<BudgetPlan | null> {
    const p = BudgetPlanSchema.safeParse(await this.kv.get(K.budget));
    return p.success ? p.data : null;
  }
  async setBudget(p: BudgetPlan): Promise<void> {
    await this.kv.set(K.budget, p);
  }

  /** The owner's account balances (accounts keep theirs in Supabase user_state 'accounts'). */
  async accounts(): Promise<AccountsState | null> {
    const p = AccountsStateSchema.safeParse(await this.kv.get(K.accounts));
    return p.success ? p.data : null;
  }
  async setAccounts(s: AccountsState): Promise<void> {
    await this.kv.set(K.accounts, s);
  }

  /** App-only write-offs (row identities, see lib/writeoffs.ts). */
  /** View-only share links issued at or before this time (ms) no longer work ("Stop sharing"). */
  async shareRevokedAt(): Promise<number> {
    return Number((await this.kv.get<number>(K.shareRevoked)) ?? 0) || 0;
  }
  async revokeShares(now = Date.now()): Promise<void> {
    await this.kv.set(K.shareRevoked, now);
  }

  async writeOffs(): Promise<string[]> {
    return (await this.kv.get<string[]>(K.writeOffs)) ?? [];
  }
  async setWriteOffs(ids: string[]): Promise<void> {
    await this.kv.set(K.writeOffs, ids);
  }
  async updateWriteOffs(fn: (ids: string[]) => string[]): Promise<string[]> {
    return withLock(this.kv, K.writeOffs, async () => {
      const next = fn(await this.writeOffs());
      await this.setWriteOffs(next);
      return next;
    });
  }

  /** One-time spends (row identities, see lib/oneTime.ts); app only, never the sheet. */
  async oneTime(): Promise<string[]> {
    return (await this.kv.get<string[]>(K.oneTime)) ?? [];
  }
  async updateOneTime(fn: (ids: string[]) => string[]): Promise<string[]> {
    return withLock(this.kv, K.oneTime, async () => {
      const next = fn(await this.oneTime());
      await this.kv.set(K.oneTime, next);
      return next;
    });
  }

  /** Merchant tags (regular / family, see lib/spendTags.ts); app only, never the sheet. */
  async merchantTags(): Promise<MerchantTags> {
    return (await this.kv.get<MerchantTags>(K.merchantTags)) ?? {};
  }
  async updateMerchantTags(fn: (tags: MerchantTags) => MerchantTags): Promise<MerchantTags> {
    return withLock(this.kv, K.merchantTags, async () => {
      const next = fn(await this.merchantTags());
      await this.kv.set(K.merchantTags, next);
      return next;
    });
  }

  /** Rows the app itself wrote in the last 24 h ("never notify about my own edits"). */
  async ownEditRows(now = Date.now()): Promise<Set<number>> {
    const list = (await this.kv.get<Array<{ row: number; at: number }>>(K.own)) ?? [];
    return new Set(list.filter((x) => now - x.at < OWN_TTL_MS).map((x) => x.row));
  }
  async recordOwnEdits(rows: number[], now = Date.now()): Promise<void> {
    const list = ((await this.kv.get<Array<{ row: number; at: number }>>(K.own)) ?? []).filter((x) => now - x.at < OWN_TTL_MS);
    await this.kv.set(K.own, [...list, ...rows.map((row) => ({ row, at: now }))].slice(-200));
  }
}

let memoryStore: Store | null = null;

export function getStore(env: ServerEnv): Store {
  if (env.kvUrl && env.kvToken) return new Store(new UpstashKV(env.kvUrl, env.kvToken));
  // On the live site a missing KV must fail loudly: memory would silently lose the action log and push subscriptions.
  if (process.env.VERCEL_ENV === "production") throw new Error("kv_not_configured");
  if (!memoryStore) memoryStore = new Store(new MemoryKV());
  return memoryStore;
}
