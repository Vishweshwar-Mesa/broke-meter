/** Eval cases: security (audit P2: evals to ~300 with a maker-checker). Same table shape as cases.ts. */
import type { EvalCase } from "./cases";
import { CSP } from "../../next.config";
import { BudgetPlanSchema, EMPTY_PLAN } from "../budget";
import { checkNonce, leadingZeroBits } from "../pow";
import { isVpa, upiPayLink } from "../upi";
import { ExpenseInput, toRow } from "../server/expenseHandlers";
import { CSRF_HEADER, deviceOf, sameOrigin } from "../server/http";
import { clientKey, hashKey, rateLimit } from "../server/rateLimit";
import { readCookie, safeEqual, sessionCookie, sessionKeyOf, signSession, verifySession } from "../server/session";
import { importKey } from "../server/sourceHandlers";
import { isPushEndpoint, PrefsSchema, PushSubscriptionSchema } from "../server/store";

/* ------------------------------------------------------------------ helpers */

const req = (h: Record<string, string>) => new Request("https://app.test/api/x", { method: "POST", headers: h });
const csrf = (h: Record<string, string>) => sameOrigin(req({ [CSRF_HEADER]: "1", ...h }));

const EXP = { date: "2026-11-01", amount: "100", merchant: "Zepto", category: "groceries" };
/** Parse + convert like the API does; returns the row, {error}, or {zod} when the schema refuses it. */
const exp = (o: Record<string, unknown>, opts?: { keepTimeTokens?: boolean }): Record<string, unknown> => {
  const p = ExpenseInput.safeParse({ ...EXP, ...o });
  return p.success ? toRow(p.data, opts) : { zod: p.error.issues.map((i) => i.message) };
};

const plan = (o: Record<string, unknown>) => BudgetPlanSchema.safeParse({ ...EMPTY_PLAN, ...o }).success;

const SUB_KEYS = { p256dh: "BKey-p256dh-0123456789", auth: "auth-0123456" };

/** Rate limiter: unique keys per case, fixed clock (no shared state with other tests). */
const RL = `eval-sec-${Math.random().toString(36).slice(2)}`;
const T0 = 1_800_000_000_000;
const hits = (key: string, n: number, limit: number, windowMs: number, at = T0) => Array.from({ length: n }, () => rateLimit(`${RL}:${key}`, limit, windowMs, at).ok);

/* Session tokens are signed with Web Crypto (async); precompute once so each run() stays synchronous. */
const NOW = 1_800_000_000_000;
const KEY_A = sessionKeyOf("server-secret-0123456789", "4821");
const KEY_B = sessionKeyOf("server-secret-0123456789", "9999");
const TOKEN = await signSession(KEY_A, NOW);
const flip = (t: string) => t.slice(0, -1) + (t.endsWith("0") ? "1" : "0");
const [exp1, exp2] = TOKEN.split(".");
const SESSION = {
  valid: await verifySession(TOKEN, KEY_A, NOW + 1000),
  tampered: await verifySession(flip(TOKEN), KEY_A, NOW + 1000),
  extended: await verifySession(`v1.${Number(exp2) + 86_400_000}.${TOKEN.split(".")[2]}`, KEY_A, NOW + 1000),
  wrongKey: await verifySession(TOKEN, KEY_B, NOW + 1000),
  expired: await verifySession(TOKEN, KEY_A, Number(exp2)),
  lastMs: await verifySession(TOKEN, KEY_A, Number(exp2) - 1),
  garbage: await verifySession("v1.abc.def", KEY_A, NOW),
  emptySecret: await verifySession(TOKEN, "", NOW),
  version: exp1,
};

/* Proof of work: find a real 8-bit nonce once (≈256 hashes). */
const POW_CH = "eval-challenge-1";
let POW_NONCE = 0;
while (!checkNonce(POW_CH, POW_NONCE, 8)) POW_NONCE++;

export const SECURITY_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- CSRF (critical: another site changing data) */
  { point: "CSRF", kind: "deep valid", input: "x-broke-meter: 1, Origin https://app.test, Host app.test", expected: "Allowed", assertion: "Own page with the custom header passes", severity: "critical", assert: "hard",
    run: () => csrf({ origin: "https://app.test", host: "app.test" }) },
  { point: "CSRF", kind: "deep invalid", input: "Origin https://evil.test, Host app.test", expected: "Blocked", assertion: "A cross-origin request is refused even with the custom header", severity: "critical", assert: "hard",
    run: () => !csrf({ origin: "https://evil.test", host: "app.test" }) },
  { point: "CSRF", kind: "deep invalid", input: "Same-origin request without x-broke-meter", expected: "Blocked", assertion: "The custom header is required (a cross-site form cannot set it)", severity: "critical", assert: "hard",
    run: () => !sameOrigin(req({ origin: "https://app.test", host: "app.test" })) },
  { point: "CSRF", kind: "boundary high", input: "x-broke-meter: 'true' (not '1')", expected: "Blocked", assertion: "Header value is exact, not just present", severity: "high", assert: "hard",
    run: () => !sameOrigin(req({ [CSRF_HEADER]: "true", origin: "https://app.test", host: "app.test" })) },
  { point: "CSRF", kind: "boundary high", input: "Origin https://app.test.evil.test, Host app.test", expected: "Blocked", assertion: "Host is compared exactly; a suffixed look-alike fails", severity: "critical", assert: "hard",
    run: () => !csrf({ origin: "https://app.test.evil.test", host: "app.test" }) },
  { point: "CSRF", kind: "boundary low", input: "No Origin, Sec-Fetch-Site: same-origin", expected: "Allowed", assertion: "Browsers that omit Origin fall back to Sec-Fetch-Site", severity: "high", assert: "hard",
    run: () => csrf({ host: "app.test", "sec-fetch-site": "same-origin" }) },
  { point: "CSRF", kind: "boundary low", input: "No Origin, Sec-Fetch-Site: same-site", expected: "Blocked", assertion: "A sibling subdomain is not this site", severity: "critical", assert: "hard",
    run: () => !csrf({ host: "app.test", "sec-fetch-site": "same-site" }) },
  { point: "CSRF", kind: "boundary low", input: "No Origin, no Sec-Fetch-Site", expected: "Blocked", assertion: "Fails closed when the browser proves nothing", severity: "critical", assert: "hard",
    run: () => !csrf({ host: "app.test" }) },
  { point: "CSRF", kind: "garbage", input: "Origin 'null' (sandboxed iframe / file://)", expected: "Blocked", assertion: "An opaque origin is never trusted", severity: "critical", assert: "hard",
    run: () => !csrf({ origin: "null", host: "app.test" }) },
  { point: "CSRF", kind: "garbage", input: "Origin 'not a url'; also a valid Origin with no Host header", expected: "Blocked", assertion: "Malformed Origin fails closed, no throw", severity: "critical", assert: "hard",
    run: () => !csrf({ origin: "not a url" }) && !csrf({ origin: "https://app.test" }) },
  { point: "CSRF", kind: "deep valid", input: "Origin https://app.test, Host internal, x-forwarded-host app.test", expected: "Allowed", assertion: "Behind the proxy the forwarded host is the public one", severity: "high", assert: "hard",
    run: () => csrf({ origin: "https://app.test", host: "internal:3000", "x-forwarded-host": "app.test" }) },

  /* ---------------------------------------------------------------- Privacy in logs */
  { point: "Device log", kind: "deep valid", input: "iPhone Safari UA with x-forwarded-for 203.0.113.9", expected: "'iPhone · Safari'", assertion: "Action log records the device, never the IP", severity: "high", assert: "hard",
    run: () => {
      const d = deviceOf(new Request("https://app.test", { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1", "x-forwarded-for": "203.0.113.9" } }));
      return d === "iPhone · Safari" && !d.includes("203");
    } },
  { point: "Device log", kind: "garbage", input: "No user agent", expected: "'Unknown device'", assertion: "No crash, nothing invented", severity: "low", assert: "hard",
    run: () => deviceOf(new Request("https://app.test")) === "Unknown device" },
  { point: "Device log", kind: "boundary high", input: "x-forwarded-for '198.51.100.7, 10.0.0.1'", expected: "Client key '198.51.100.7'", assertion: "Rate-limit key is the first hop (the client), not the proxy", severity: "high", assert: "hard",
    run: () => clientKey(new Request("https://app.test", { headers: { "x-forwarded-for": "198.51.100.7, 10.0.0.1" } })) === "198.51.100.7" },

  /* ---------------------------------------------------------------- Push allow-list (critical: SSRF) */
  { point: "Push endpoint", kind: "deep valid", input: "https://fcm.googleapis.com/fcm/send/abc + valid keys", expected: "Subscription accepted", assertion: "Real browser push services are allowed", severity: "high", assert: "hard",
    run: () => PushSubscriptionSchema.safeParse({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: SUB_KEYS }).success },
  { point: "Push endpoint", kind: "deep invalid", input: "https://push.apple.com.evil.com/x", expected: "Refused", assertion: "A trusted name as a prefix of an attacker domain fails", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("https://push.apple.com.evil.com/x") },
  { point: "Push endpoint", kind: "deep invalid", input: "https://evilpush.apple.com/x", expected: "Refused", assertion: "Subdomain match needs a dot boundary", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("https://evilpush.apple.com/x") },
  { point: "Push endpoint", kind: "deep invalid", input: "https://fcm.googleapis.com@evil.com/x", expected: "Refused", assertion: "Userinfo tricks resolve to the real host (evil.com)", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("https://fcm.googleapis.com@evil.com/x") },
  { point: "Push endpoint", kind: "boundary high", input: "https://updates.push.services.mozilla.com:8443/x", expected: "Refused", assertion: "Non-default ports are refused (no internal port scanning)", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("https://updates.push.services.mozilla.com:8443/x") },
  { point: "Push endpoint", kind: "boundary low", input: "http://web.push.apple.com/x", expected: "Refused", assertion: "HTTPS only", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("http://web.push.apple.com/x") },
  { point: "Push endpoint", kind: "boundary low", input: "https://127.0.0.1/x and https://[::1]/x", expected: "Refused", assertion: "IP literals (loopback, metadata) never pass", severity: "critical", assert: "hard",
    run: () => !isPushEndpoint("https://127.0.0.1/x") && !isPushEndpoint("https://[::1]/x") && !isPushEndpoint("https://[fd00:ec2::254]/x") },
  { point: "Push endpoint", kind: "boundary high", input: "https://fcm.googleapis.com./x (trailing dot)", expected: "Refused", assertion: "Allow-list is exact; FQDN spelling is not special-cased into a pass", severity: "high", assert: "hard",
    run: () => !isPushEndpoint("https://fcm.googleapis.com./x") },
  { point: "Push endpoint", kind: "garbage", input: "endpoint 'javascript:alert(1)'", expected: "Refused by the schema", assertion: "Non-URL schemes never stored", severity: "critical", assert: "hard",
    run: () => !PushSubscriptionSchema.safeParse({ endpoint: "javascript:alert(1)", keys: SUB_KEYS }).success },
  { point: "Push endpoint", kind: "deep invalid", input: "Valid FCM endpoint, auth key 'x' (too short)", expected: "Refused", assertion: "Key lengths checked, not just the URL", severity: "high", assert: "hard",
    run: () => !PushSubscriptionSchema.safeParse({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { ...SUB_KEYS, auth: "x" } }).success },
  { point: "Push endpoint", kind: "boundary high", input: "FCM endpoint padded to 1001 chars", expected: "Refused", assertion: "Endpoint length capped at 1000", severity: "high", assert: "hard",
    run: () => {
      const base = "https://fcm.googleapis.com/fcm/send/";
      const ok = PushSubscriptionSchema.safeParse({ endpoint: base + "a".repeat(1000 - base.length), keys: SUB_KEYS }).success;
      const long = PushSubscriptionSchema.safeParse({ endpoint: base + "a".repeat(1001 - base.length), keys: SUB_KEYS }).success;
      return ok && !long;
    } },

  /* ---------------------------------------------------------------- Notification prefs (strict) */
  { point: "Notify prefs", kind: "deep valid", input: "{enabled:{1:true}, hideDetails, quiet 23:00–07:00}", expected: "Accepted", assertion: "Well-formed prefs save", severity: "high", assert: "hard",
    run: () => PrefsSchema.safeParse({ enabled: { 1: true }, hideDetails: false, quietStart: "23:00", quietEnd: "07:00" }).success },
  { point: "Notify prefs", kind: "deep invalid", input: "Extra key 'webhook'", expected: "Refused", assertion: "Strict schema: no smuggled fields", severity: "high", assert: "hard",
    run: () => !PrefsSchema.safeParse({ enabled: {}, hideDetails: false, quietStart: "23:00", quietEnd: "07:00", webhook: "https://evil.test" }).success },
  { point: "Notify prefs", kind: "boundary high", input: "quietStart '24:00'; enabled type 99", expected: "Both refused", assertion: "Hour range and known types only", severity: "high", assert: "hard",
    run: () => !PrefsSchema.safeParse({ enabled: {}, hideDetails: false, quietStart: "24:00", quietEnd: "07:00" }).success
      && !PrefsSchema.safeParse({ enabled: { 99: true }, hideDetails: false, quietStart: "23:00", quietEnd: "07:00" }).success },

  /* ---------------------------------------------------------------- Rate limiter */
  { point: "Rate limit", kind: "deep valid", input: "Limit 3/min, 3 requests", expected: "All 3 allowed", assertion: "Exactly the limit is fine", severity: "high", assert: "hard",
    run: () => hits("exact", 3, 3, 60_000).every(Boolean) },
  { point: "Rate limit", kind: "deep invalid", input: "Limit 3/min, 4th request same instant", expected: "4th blocked, retry ≈60 s", assertion: "Limit + 1 is refused with a retry hint", severity: "critical", assert: "hard",
    run: () => {
      hits("plus1", 3, 3, 60_000);
      const r = rateLimit(`${RL}:plus1`, 3, 60_000, T0);
      return !r.ok && r.retryAfterS === 60;
    } },
  { point: "Rate limit", kind: "boundary high", input: "Limit 2/min, 3rd at +59.999 s", expected: "Blocked, retry 1 s", assertion: "Window holds until it fully passes; retry is never 0", severity: "high", assert: "hard",
    run: () => {
      hits("edge", 2, 2, 60_000);
      const r = rateLimit(`${RL}:edge`, 2, 60_000, T0 + 59_999);
      return !r.ok && r.retryAfterS === 1;
    } },
  { point: "Rate limit", kind: "boundary low", input: "Limit 2/min, 3rd at exactly +60 s", expected: "Allowed", assertion: "Old hits expire at the window edge (sliding)", severity: "high", assert: "hard",
    run: () => {
      hits("expire", 2, 2, 60_000);
      return rateLimit(`${RL}:expire`, 2, 60_000, T0 + 60_000).ok;
    } },
  { point: "Rate limit", kind: "deep valid", input: "Key A at limit, key B fresh", expected: "B allowed", assertion: "Buckets are per key (per account), not global", severity: "high", assert: "hard",
    run: () => {
      hits("a", 2, 2, 60_000);
      return !rateLimit(`${RL}:a`, 2, 60_000, T0).ok && rateLimit(`${RL}:b`, 2, 60_000, T0).ok;
    } },
  { point: "Rate limit", kind: "garbage", input: "Limit 0", expected: "Every request blocked", assertion: "A zero limit fails closed", severity: "high", assert: "hard",
    run: () => !rateLimit(`${RL}:zero`, 0, 60_000, T0).ok },
  { point: "Rate limit", kind: "deep valid", input: "hashKey('203.0.113.9', secret)", expected: "32 hex chars, stable, differs per secret, no IP inside", assertion: "Stored counters can't be reversed to IPs", severity: "high", assert: "hard",
    run: () => {
      const a = hashKey("203.0.113.9", "s1");
      return /^[0-9a-f]{32}$/.test(a) && a === hashKey("203.0.113.9", "s1") && a !== hashKey("203.0.113.9", "s2") && a !== hashKey("203.0.113.10", "s1") && !a.includes("203");
    } },
  { point: "Rate limit", kind: "boundary low", input: "hashKey without a secret", expected: "Salted (not plain SHA-256 prefix)", assertion: "Dev fallback still uses a random per-process salt", severity: "low", assert: "hard",
    run: () => /^[0-9a-f]{32}$/.test(hashKey("1.2.3.4")) && hashKey("1.2.3.4") !== hashKey("1.2.3.4", "known") },

  /* ---------------------------------------------------------------- Session tokens (critical: forged sign-in) */
  { point: "Session", kind: "deep valid", input: "Fresh token, same key, before expiry", expected: "Valid", assertion: "A real signed token unlocks", severity: "critical", assert: "hard",
    run: () => SESSION.valid && SESSION.version === "v1" },
  { point: "Session", kind: "deep invalid", input: "Last hex digit of the signature flipped", expected: "Rejected", assertion: "Tampered signature never verifies", severity: "critical", assert: "hard", run: () => !SESSION.tampered },
  { point: "Session", kind: "deep invalid", input: "Expiry pushed +1 day, old signature kept", expected: "Rejected", assertion: "Expiry is covered by the signature", severity: "critical", assert: "hard", run: () => !SESSION.extended },
  { point: "Session", kind: "deep invalid", input: "Token signed before the passcode changed", expected: "Rejected", assertion: "Changing the passcode logs out every device", severity: "critical", assert: "hard",
    run: () => !SESSION.wrongKey && KEY_A !== KEY_B },
  { point: "Session", kind: "boundary high", input: "Checked at exactly the expiry ms, and 1 ms before", expected: "Expired at the ms; valid 1 ms before", assertion: "Expiry is exclusive, no grace period", severity: "critical", assert: "hard",
    run: () => !SESSION.expired && SESSION.lastMs },
  { point: "Session", kind: "garbage", input: "'v1.abc.def'; and an empty server secret", expected: "Both rejected", assertion: "Malformed tokens and unconfigured secrets fail closed", severity: "critical", assert: "hard",
    run: () => !SESSION.garbage && !SESSION.emptySecret && sessionKeyOf(undefined, "4821") === "" },
  { point: "Session", kind: "boundary low", input: "safeEqual('', '') and safeEqual('ab', 'abc')", expected: "false, false", assertion: "Empty or different-length signatures never match", severity: "critical", assert: "hard",
    run: () => !safeEqual("", "") && !safeEqual("ab", "abc") && safeEqual("abc", "abc") },
  { point: "Session", kind: "deep valid", input: "Session cookie (secure)", expected: "HttpOnly; SameSite=Lax; Secure; Path=/", assertion: "Script can't read it; not sent on cross-site posts", severity: "critical", assert: "hard",
    run: () => { const c = sessionCookie("tok", true); return /HttpOnly/.test(c) && /SameSite=Lax/.test(c) && /; Secure/.test(c) && /Path=\//.test(c); } },
  { point: "Session", kind: "garbage", input: "Cookie 'xbm_session=forged; bm_session=real'", expected: "'real'", assertion: "Cookie name matched exactly, not by suffix", severity: "high", assert: "hard",
    run: () => readCookie("xbm_session=forged; bm_session=real", "bm_session") === "real" },

  /* ---------------------------------------------------------------- Proof of work (sign-in anti-bot) */
  { point: "Proof of work", kind: "deep valid", input: "Solved nonce for 8 bits", expected: "Accepted", assertion: "A real solution verifies", severity: "high", assert: "hard",
    run: () => checkNonce(POW_CH, POW_NONCE, 8) },
  { point: "Proof of work", kind: "deep invalid", input: "Same nonce for a different challenge at 8 bits (or 30 bits)", expected: "Refused", assertion: "A solution only counts for its own challenge and difficulty", severity: "high", assert: "hard",
    run: () => !checkNonce(POW_CH, POW_NONCE, 30) && Array.from({ length: 4 }, (_, i) => checkNonce(`other-${i}`, POW_NONCE, 8)).filter(Boolean).length < 4 },
  { point: "Proof of work", kind: "boundary low", input: "Nonce -1, 1.5, NaN", expected: "Refused", assertion: "Only non-negative safe integers", severity: "high", assert: "hard",
    run: () => !checkNonce(POW_CH, -1, 0) && !checkNonce(POW_CH, 1.5, 0) && !checkNonce(POW_CH, Number.NaN, 0) },
  { point: "Proof of work", kind: "boundary high", input: "Hash bytes [00, 01] / [00, 80] / [FF]", expected: "15 / 8 / 0 zero bits", assertion: "Zero-bit count is exact at byte edges", severity: "high", assert: "hard",
    run: () => leadingZeroBits(new Uint8Array([0, 1])) === 15 && leadingZeroBits(new Uint8Array([0, 0x80])) === 8 && leadingZeroBits(new Uint8Array([0xff])) === 0 },

  /* ---------------------------------------------------------------- Expense validation */
  { point: "Expense input", kind: "deep valid", input: "2028-02-29 (leap year), ₹100", expected: "Saved", assertion: "Real leap day accepted", severity: "high", assert: "hard",
    run: () => exp({ date: "2028-02-29" }).spent_on === "2028-02-29" },
  { point: "Expense input", kind: "deep invalid", input: "2026-02-29 (not a leap year)", expected: "'Pick a real date'", assertion: "Impossible dates are never rolled into March", severity: "high", assert: "hard",
    run: () => exp({ date: "2026-02-29" }).error === "Pick a real date" && exp({ date: "2026-13-01" }).error === "Pick a real date" },
  { point: "Expense input", kind: "boundary low", input: "Amount '0' and '0.004'", expected: "'The amount must be more than zero'", assertion: "Zero (after rounding) is not an expense", severity: "high", assert: "hard",
    run: () => exp({ amount: "0" }).error === "The amount must be more than zero" && exp({ amount: "0.004" }).error === "The amount must be more than zero" && exp({ amount: "0.005" }).amount_paise === 1 },
  { point: "Expense input", kind: "boundary high", input: "₹1,00,00,000 vs ₹1,00,00,000.01", expected: "First saved; second 'too large'", assertion: "Cap is ₹1 crore inclusive", severity: "high", assert: "hard",
    run: () => exp({ amount: "1,00,00,000" }).amount_paise === 1_00_00_000_00 && exp({ amount: "10000000.01" }).error === "That amount looks too large" },
  { point: "Expense input", kind: "deep invalid", input: "Amount '-500'", expected: "Refused", assertion: "Negative spends never saved (refunds are separate)", severity: "high", assert: "hard",
    run: () => exp({ amount: "-500" }).error === "The amount must be more than zero" },
  { point: "Expense input", kind: "deep valid", input: "'usd 23.60', '€ 5', '$5'", expected: "Kept as text 'USD 23.60', '€ 5', '$5'; no paise", assertion: "Foreign money stored as text, never converted or summed as rupees", severity: "critical", assert: "hard",
    run: () => {
      const a = exp({ amount: "usd 23.60" }), b = exp({ amount: "€ 5" }), c = exp({ amount: "$5" });
      return a.amount_text === "USD 23.60" && a.amount_paise === null && b.amount_text === "€ 5" && c.amount_text === "$5" && c.amount_paise === null;
    } },
  { point: "Expense input", kind: "garbage", input: "'twenty', 'USD', '5 USD', 'USDT 5'", expected: "All refused with the rupees hint", assertion: "Only CODE+number or symbol+number count as foreign", severity: "high", assert: "hard",
    run: () => ["twenty", "USD", "5 USD", "USDT 5"].every((a) => exp({ amount: a }).error === "Enter the amount in rupees, like 250 or 1,250.50") },
  { point: "Expense input", kind: "boundary high", input: "Merchant 121 chars; notes 401 chars", expected: "Refused (120 / 400 max)", assertion: "Text fields are length-capped", severity: "high", assert: "hard",
    run: () => "zod" in exp({ merchant: "m".repeat(121) }) && "zod" in exp({ notes: "n".repeat(401) }) && exp({ merchant: "m".repeat(120), notes: "n".repeat(400) }).merchant === "m".repeat(120) },
  { point: "Expense input", kind: "boundary low", input: "Merchant '   ' (spaces only)", expected: "'Where did you spend?'", assertion: "Trimmed empty merchant refused", severity: "high", assert: "hard",
    run: () => JSON.stringify(exp({ merchant: "   " }).zod) === JSON.stringify(["Where did you spend?"]) },
  { point: "Expense input", kind: "garbage", input: "Merchant 'Zep\\u0007to' (control char)", expected: "'Remove special characters'", assertion: "Control characters never stored", severity: "high", assert: "hard",
    run: () => JSON.stringify(exp({ merchant: "Zep\u0007to" }).zod) === JSON.stringify(["Remove special characters"]) },
  { point: "Expense input", kind: "deep invalid", input: "Extra field 'owner_id'", expected: "Refused", assertion: "Strict schema: a client can't set the owner or other columns", severity: "critical", assert: "hard",
    run: () => !ExpenseInput.safeParse({ ...EXP, owner_id: "someone-else" }).success },
  { point: "Expense input", kind: "deep invalid", input: "Category 'Transfers' / 'made-up'", expected: "Stored as 'other'", assertion: "Transfers only via 'excluded'; unknown categories not invented", severity: "high", assert: "hard",
    run: () => exp({ category: "Transfers" }).category === "other" && exp({ category: "made-up" }).category === "other" && exp({ category: "GROCERIES" }).category === "groceries" },
  { point: "Expense input", kind: "deep valid", input: "Notes 'cab [TIME 10:00 transaction IST] home', time 09:15", expected: "'cab  home [time 09:15 transaction IST]'", assertion: "Typed time tokens are stripped; only the time field becomes a token", severity: "high", assert: "hard",
    run: () => exp({ notes: "cab [TIME 10:00 transaction IST] home", time: "09:15" }).notes === "cab  home [time 09:15 transaction IST]" },
  { point: "Expense input", kind: "boundary high", input: "Time '24:00' / '9:05'", expected: "Refused", assertion: "24-hour HH:MM only", severity: "high", assert: "hard",
    run: () => "zod" in exp({ time: "24:00" }) && "zod" in exp({ time: "9:05" }) && exp({ time: "23:59" }).notes === "[time 23:59 transaction IST]" },

  /* ---------------------------------------------------------------- Budget plan (strict) */
  { point: "Budget schema", kind: "deep valid", input: "Income ₹50k, 20% goal, groceries ₹8k, credit ₹10k", expected: "Accepted", assertion: "A normal plan saves", severity: "high", assert: "hard",
    run: () => plan({ expectedIncomeP: 50_000_00, savingsGoalPct: 20, categories: { groceries: 8_000_00 }, payments: { credit: 10_000_00 } }) },
  { point: "Budget schema", kind: "deep invalid", input: "Extra top-level key 'owner'", expected: "Refused", assertion: "Strict object", severity: "high", assert: "hard",
    run: () => !plan({ owner: "x" }) && !plan({ reminders: { near: true, over: true, monthStart: true, sms: true } }) },
  { point: "Budget schema", kind: "boundary high", input: "savingsGoalPct 100 vs 100.01", expected: "100 ok; 100.01 refused", assertion: "Share of income capped at 100%", severity: "high", assert: "hard",
    run: () => plan({ savingsGoalPct: 100 }) && !plan({ savingsGoalPct: 100.01 }) },
  { point: "Budget schema", kind: "boundary low", input: "Category limit -1; income 0.5 paise", expected: "Both refused", assertion: "No negative or fractional paise", severity: "high", assert: "hard",
    run: () => !plan({ categories: { groceries: -1 } }) && !plan({ expectedIncomeP: 0.5 }) && plan({ categories: { groceries: 0 } }) },
  { point: "Budget schema", kind: "garbage", input: "Payment type 'crypto'; version 2", expected: "Refused", assertion: "Only known payment types and plan version", severity: "high", assert: "hard",
    run: () => !plan({ payments: { crypto: 100 } }) && !plan({ version: 2 }) },

  /* ---------------------------------------------------------------- UPI settle-up */
  { point: "UPI", kind: "deep valid", input: "'ravi.k@okaxis', ₹250", expected: "upi://pay?pa=ravi.k%40okaxis…am=250.00&cu=INR", assertion: "Valid VPA makes a pay link", severity: "high", assert: "hard",
    run: () => { const l = upiPayLink({ vpa: "ravi.k@okaxis", name: "Ravi", amountP: 25000 }); return !!l && l.startsWith("upi://pay?pa=ravi.k%40okaxis") && l.includes("am=250.00") && l.includes("cu=INR"); } },
  { point: "UPI", kind: "deep invalid", input: "VPA 'ravi@okaxis&am=1' / 'ravi@ok axis'", expected: "Refused", assertion: "No parameter injection into the pay link", severity: "critical", assert: "hard",
    run: () => !isVpa("ravi@okaxis&am=1") && !isVpa("ravi@ok axis") && upiPayLink({ vpa: "ravi@okaxis&am=1", name: "R", amountP: 100 }) === null },
  { point: "UPI", kind: "boundary high", input: "₹1,00,000 vs ₹1,00,000.01", expected: "First ok; second refused", assertion: "UPI P2P cap respected", severity: "high", assert: "hard",
    run: () => upiPayLink({ vpa: "a1@upi", name: "A", amountP: 1_00_000_00 }) !== null && upiPayLink({ vpa: "a1@upi", name: "A", amountP: 1_00_000_01 }) === null },
  { point: "UPI", kind: "garbage", input: "Name '<script>&pa=evil@x'", expected: "Name sanitised; pa stays the real VPA", assertion: "Display name can't add or change link parameters", severity: "critical", assert: "hard",
    run: () => { const l = upiPayLink({ vpa: "a1@upi", name: "<script>&pa=evil@x", amountP: 100 })!; const q = new URLSearchParams(l.slice("upi://pay?".length)); return q.getAll("pa").length === 1 && q.get("pa") === "a1@upi" && !l.includes("<"); } },

  /* ---------------------------------------------------------------- Import key (de-duplication) */
  { point: "Import key", kind: "deep valid", input: "Same date/amount/merchant twice in one file (n=1, n=2)", expected: "Different keys", assertion: "Two genuine identical spends both import", severity: "high", assert: "hard",
    run: () => importKey("2026-11-01", 15000, null, "Chai Point", 1) !== importKey("2026-11-01", 15000, null, "Chai Point", 2) },
  { point: "Import key", kind: "deep invalid", input: "Same line re-imported later (same n)", expected: "Same key", assertion: "Re-importing a file doesn't double count", severity: "high", assert: "hard",
    run: () => importKey("2026-11-01", 15000, null, "Chai Point", 1) === importKey("2026-11-01", 15000, null, "Chai Point", 1) },
  { point: "Import key", kind: "boundary low", input: "'  CHAI   point ' vs 'Chai Point'", expected: "Same key", assertion: "Merchant case and spacing don't create duplicates", severity: "high", assert: "hard",
    run: () => importKey("2026-11-01", 15000, null, "  CHAI   point ", 1) === importKey("2026-11-01", 15000, null, "Chai Point", 1) },
  { point: "Import key", kind: "boundary high", input: "₹150.00 vs ₹150.01; 'USD 5' text vs 500 paise", expected: "Different keys", assertion: "One paisa or a currency change is a different line", severity: "high", assert: "hard",
    run: () => importKey("2026-11-01", 15000, null, "X", 1) !== importKey("2026-11-01", 15001, null, "X", 1) && importKey("2026-11-01", null, "USD 5", "X", 1) !== importKey("2026-11-01", 500, null, "X", 1) },

  /* ---------------------------------------------------------------- Content Security Policy */
  { point: "CSP", kind: "deep valid", input: "CSP header", expected: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'", assertion: "No clickjacking, plugins, base hijack or off-site form posts", severity: "critical", assert: "hard",
    run: () => ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "default-src 'self'"].every((d) => CSP.split("; ").includes(d)) },
  { point: "CSP", kind: "deep invalid", input: "Any http(s):// origin or '*' in the policy", expected: "None", assertion: "The browser talks only to this site (no third-party origins)", severity: "critical", assert: "hard",
    run: () => !/https?:\/\//.test(CSP) && !/(^|\s)\*(\s|;|$)/.test(CSP) && !/supabase|upstash|google/i.test(CSP) },
  { point: "CSP", kind: "boundary high", input: "connect-src directive", expected: "Only 'self' (plus ws: in dev)", assertion: "Data can't be sent to another host from the page", severity: "critical", assert: "hard",
    run: () => { const d = CSP.split("; ").find((x) => x.startsWith("connect-src"))!; return d === "connect-src 'self'" || d === "connect-src 'self' ws:"; } },
];
