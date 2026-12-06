/**
 * Eval cases: access (who can see and change what). Same table shape as cases.ts.
 * View-only share links, viewer roles (owner / guest / other account / demo / anon), the proxy's route lists,
 * the passcode gate once the sheet is linked, and deleting a typed balance. CSRF and session-token basics are
 * in cases-security.ts and are not repeated here.
 * Signing and the proxy are async (Web Crypto, NextRequest); results are precomputed with top-level await so
 * every run() stays synchronous.
 */
import { NextRequest } from "next/server";
import type { EvalCase } from "./cases";
import { proxy } from "../../proxy";
import { AccountsStateSchema, removeTyped, type Account, type AccountsState } from "../accounts";
import { SHARE_COOKIE, SHARE_HOURS, shareCookie, shareTokenOf, signShare, verifyShare } from "../server/share";
import { clearSessionCookie, SESSION_COOKIE, SESSION_TTL_MS, sessionCookie, sessionKeyOf, signSession, verifySession } from "../server/session";
import { MemoryKV, Store } from "../server/store";
import { canViewSheet, isSheetOwner, requireOwner, resolveViewer, sheetClaimed, type Viewer } from "../server/viewer";
import type { ServerEnv } from "../server/env";

/* ------------------------------------------------------------------ fixtures */

const NOW = 1_800_000_000_000;
const H = 3600_000;
const KEY = sessionKeyOf("access-secret-0123456789abcdef", "4821");
const KEY_NEW_PASS = sessionKeyOf("access-secret-0123456789abcdef", "7777");
const flip = (t: string) => t.slice(0, -1) + (t.endsWith("0") ? "1" : "0");

/* ------------------------------------------------------------------ share links (precomputed) */

const L24 = await signShare(KEY, 24, NOW);
const L168 = await signShare(KEY, 168, NOW);
const parts = L24.token.split(".");
const longer = `s1.${parts[1]}.${Number(parts[2]) + 999 * H}.${parts[3]}`;
const laterIssued = `s1.${NOW + 10 * H}.${parts[2]}.${parts[3]}`;
const SESSION_TOKEN = await signSession(KEY, NOW);
const future61 = await signShare(KEY, 24, NOW + 61_000);
const future60 = await signShare(KEY, 24, NOW + 60_000);
let signEmptyThrows = false;
try {
  await signShare("", 24, NOW);
} catch {
  signEmptyThrows = true;
}
const allHours = await Promise.all(SHARE_HOURS.map(async (h) => (await signShare(KEY, h, NOW)).until === NOW + h * H));

const revStore = new Store(new MemoryKV(() => NOW));
const revDefault = await revStore.shareRevokedAt();
const beforeRevoke = await verifyShare(L168.token, KEY, revDefault, NOW + 1000);
await revStore.revokeShares(NOW + 2000);
const afterRevoke = await verifyShare(L168.token, KEY, await revStore.shareRevokedAt(), NOW + 3000);
const reissued = await signShare(KEY, 24, NOW + 4000);
const reissuedOk = await verifyShare(reissued.token, KEY, await revStore.shareRevokedAt(), NOW + 5000);

const SHARE = {
  fresh: await verifyShare(L24.token, KEY, 0, NOW + 1000),
  day7: await verifyShare(L168.token, KEY, 0, NOW + 167 * H),
  longer: await verifyShare(longer, KEY, 0, NOW + 1000),
  laterIssued: await verifyShare(laterIssued, KEY, NOW + H, NOW + 11 * H),
  wrongSecret: await verifyShare(L24.token, KEY_NEW_PASS, 0, NOW + 1000),
  flipped: await verifyShare(flip(L24.token), KEY, 0, NOW + 1000),
  atExpiry: await verifyShare(L24.token, KEY, 0, L24.until),
  justBefore: await verifyShare(L24.token, KEY, 0, L24.until - 1),
  revokedSameMs: await verifyShare(L24.token, KEY, NOW, NOW + 1),
  revokedMsBefore: await verifyShare(L24.token, KEY, NOW - 1, NOW + 1),
  future61: await verifyShare(future61.token, KEY, 0, NOW),
  future60: await verifyShare(future60.token, KEY, 0, NOW),
  sessionAsShare: await verifyShare(SESSION_TOKEN, KEY, 0, NOW + 1000),
  shareAsSession: await verifySession(L24.token, KEY, NOW + 1000),
  garbage: await Promise.all(["", null, undefined, "s1.1.2.abc", "s1..." , "s1.x.y." + "a".repeat(64)].map((t) => verifyShare(t, KEY, 0, NOW))),
  emptySecret: await verifyShare(L24.token, "", 0, NOW + 1000),
  upper: await verifyShare(L24.token.replace(/[0-9a-f]{64}$/, (s) => s.toUpperCase()), KEY, 0, NOW + 1000),
  extraSeg: await verifyShare(`${L24.token}.00`, KEY, 0, NOW + 1000),
  spaced: await verifyShare(` ${L24.token} `, KEY, 0, NOW + 1000),
};

/* ------------------------------------------------------------------ viewers */

const ownerPass: Viewer = { kind: "sheet", passcode: true, userId: null, email: null, profile: null, db: null };
const ownerAccount: Viewer = { kind: "sheet", passcode: false, userId: "u1", email: "o@x.test", profile: { id: "u1", display_name: "Owner", handle: null, data_source: "sheet" }, db: null };
const guest: Viewer = { kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null, shared: { until: NOW + H } };
const bareSheet: Viewer = { kind: "sheet", passcode: false, userId: null, email: null, profile: null, db: null };
const appUser: Viewer = { kind: "app", userId: "u2", email: null, profile: { id: "u2", display_name: "Other", handle: "other", data_source: "app" }, db: {} as never };
const needsProfile: Viewer = { kind: "needs_profile", userId: "u3", email: null, db: {} as never };
const demo: Viewer = { kind: "demo" };
const anon: Viewer = { kind: "anon" };
const ACC_ON = { supabaseUrl: "https://x.supabase.co", supabaseAnonKey: "anon" } as ServerEnv;
const ACC_OFF = { supabaseUrl: "", supabaseAnonKey: "" } as ServerEnv;

/** Accounts off (single-owner mode), memory store: resolveViewer never touches Supabase or next/headers. */
const ENV_OFF = { sessionSecret: KEY, passcode: "4821", kvUrl: "", kvToken: "", supabaseUrl: "", supabaseAnonKey: "", supabaseServiceKey: "", production: false } as unknown as ServerEnv;
const live = await signShare(KEY, 24); // real clock: resolveViewer verifies against Date.now()
const liveSession = await signSession(KEY);
const oldPassSession = await signSession(KEY_NEW_PASS);
const expiredShare = await signShare(KEY, 24, Date.now() - 48 * H);
const rq = (cookie?: string, path = "/api/transactions", method = "GET") => new Request(`https://app.test${path}`, { method, headers: cookie ? { cookie } : {} });
const RV = {
  shareGuest: await resolveViewer(rq(`${SHARE_COOKIE}=${live.token}`), ENV_OFF),
  passcode: await resolveViewer(rq(`${SESSION_COOKIE}=${liveSession}`), ENV_OFF),
  oldPass: await resolveViewer(rq(`${SESSION_COOKIE}=${oldPassSession}`), ENV_OFF),
  demoOnly: await resolveViewer(rq("bm_demo=1"), ENV_OFF),
  demoPlusPass: await resolveViewer(rq(`bm_demo=1; ${SESSION_COOKIE}=${liveSession}`), ENV_OFF),
  expiredShare: await resolveViewer(rq(`${SHARE_COOKIE}=${expiredShare.token}`), ENV_OFF),
};
const RO = {
  guest: (await requireOwner(rq(undefined, "/api/share", "POST"), ENV_OFF, async () => guest))?.status ?? 0,
  owner: await requireOwner(rq(undefined, "/api/share", "POST"), ENV_OFF, async () => ownerPass),
  linked: await requireOwner(rq(undefined, "/api/share", "POST"), ENV_OFF, async () => ownerAccount),
  appUser: (await requireOwner(rq(undefined, "/api/groups", "POST"), ENV_OFF, async () => appUser))?.status ?? 0,
  throws: (await requireOwner(rq(undefined, "/api/share", "POST"), ENV_OFF, async () => { throw new Error("boom"); }))?.status ?? 0,
  unconfigured: (await requireOwner(rq(undefined, "/api/share", "POST"), { ...ENV_OFF, passcode: "" }, async () => ownerPass))?.status ?? 0,
  realShareCookie: (await requireOwner(rq(`${SHARE_COOKIE}=${live.token}`, "/api/splits/action", "POST"), ENV_OFF))?.status ?? 0,
  realPassCookie: await requireOwner(rq(`${SESSION_COOKIE}=${liveSession}`, "/api/splits/action", "POST"), ENV_OFF),
};
/** sheetClaimed: no service key = no account can hold the sheet; an unreachable database fails closed. */
const CLAIMED = {
  unreachable: await sheetClaimed({ supabaseUrl: "http://127.0.0.1:9", supabaseServiceKey: "k" } as ServerEnv).catch(() => "threw" as const),
};

/* ------------------------------------------------------------------ proxy (route lists), accounts off */

const savedEnv = { s: process.env.SESSION_SECRET, p: process.env.DASHBOARD_PASSCODE, u: process.env.SUPABASE_URL };
process.env.SESSION_SECRET = "access-secret-0123456789abcdef";
process.env.DASHBOARD_PASSCODE = "4821";
delete process.env.SUPABASE_URL;
/** "pass" when the proxy lets the request through, else the status it answers with. */
const px = async (path: string, method = "POST", cookie?: string): Promise<"pass" | number> => {
  const r = await proxy(new NextRequest(`https://app.test${path}`, { method, headers: cookie ? { cookie } : {} }));
  return r.headers.get("x-middleware-next") === "1" ? "pass" : r.status;
};
const CLAIMED_NO_KEY = await sheetClaimed({ supabaseServiceKey: "", supabaseUrl: "" } as never);
const PX = {
  shareNoCookie: await px("/api/share"),
  shareSession: await px("/api/share", "POST", `${SESSION_COOKIE}=${liveSession}`),
  shareGuestCookie: await px("/api/share", "POST", `${SHARE_COOKIE}=${live.token}`),
  guestTxPost: await px("/api/transactions", "POST", `${SHARE_COOKIE}=${live.token}`),
  guestAccountsPut: await px("/api/accounts", "PUT", `${SHARE_COOKIE}=${live.token}`),
  guestPushPrefsGet: await px("/api/push/prefs", "GET", `${SHARE_COOKIE}=${live.token}`),
  guestPilot: await px("/api/pilot", "GET", `${SHARE_COOKIE}=${live.token}`),
  pilotNoCookie: await px("/api/pilot", "GET"),
  recurring: await px("/api/splits/recurring"),
  groups: await px("/api/groups"),
  pushPrefs: await px("/api/push/prefs"),
  txGet: await px("/api/transactions", "GET"),
  txPost: await px("/api/transactions", "POST"),
  pushConfigGet: await px("/api/push/config", "GET"),
  sessionPost: await px("/api/session", "POST"),
  shareSuffix: await px("/api/share/extra"),
  sharePrefix: await px("/api/sharex"),
  trailingSlash: await px("/api/share/", "DELETE"),
  oldPass: await px("/api/share", "POST", `${SESSION_COOKIE}=${oldPassSession}`),
  expiredSession: await px("/api/share", "POST", `${SESSION_COOKIE}=${await signSession(KEY, Date.now() - SESSION_TTL_MS - 1000)}`),
  accountsPut: await px("/api/accounts", "PUT"),
};
delete process.env.SESSION_SECRET;
const PX_UNCONF = await px("/api/share");
if (savedEnv.s === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = savedEnv.s;
if (savedEnv.p === undefined) delete process.env.DASHBOARD_PASSCODE; else process.env.DASHBOARD_PASSCODE = savedEnv.p;
if (savedEnv.u !== undefined) process.env.SUPABASE_URL = savedEnv.u;

/* ------------------------------------------------------------------ typed balances */

const acct = (o: Partial<Account>): Account => ({ id: "hdfc", name: "HDFC Savings", kind: "bank", balanceP: 100_00, asOf: "2026-11-20", source: "manual", ...o });
const ord = (key: string, asOf: string, row: number) => ({ key, asOf, sheet: "out" as const, row, after: true, at: "" });
const ST: AccountsState = {
  version: 1,
  updatedAt: "",
  accounts: [acct({}), acct({ id: "axis", name: "Axis Card", kind: "credit", balanceP: 5_00 })],
  orderings: [ord("hdfcsavings", "2026-11-20", 10), ord("hdfcsavings", "2026-11-18", 11), ord("axiscard", "2026-11-20", 12)],
};
const removed = removeTyped(ST, "hdfc", new Date(NOW));
const removedUnknown = removeTyped(ST, "nope", new Date(NOW));
const noOrd: AccountsState = { version: 1, updatedAt: "", accounts: [acct({})] };
const ok = (s: unknown) => AccountsStateSchema.safeParse(s).success;
const many = (n: number) => Array.from({ length: n }, (_, i) => acct({ id: `a${i}`, name: `Acc ${i}` }));

/* ------------------------------------------------------------------ cases */

export const ACCESS_CASES: EvalCase[] = [
  /* ---------------------------------------------------------------- Share link: token */
  { point: "Share link", kind: "deep valid", input: "Fresh 24 h link, checked 1 s later", expected: "Valid; expiry = issued + 24 h", assertion: "A genuine link opens the read-only view until its own expiry", severity: "high", assert: "hard",
    run: () => SHARE.fresh === NOW + 24 * H && L24.until === NOW + 24 * H },
  { point: "Share link", kind: "deep valid", input: "168 h link checked at hour 167", expected: "Valid", assertion: "The longest allowed link still works near its end", severity: "high", assert: "hard",
    run: () => SHARE.day7 === NOW + 168 * H },
  { point: "Share link", kind: "deep valid", input: "Every duration in SHARE_HOURS", expected: "until = now + hours × 3600 s", assertion: "Expiry is computed in hours, not minutes or days", severity: "high", assert: "hard",
    run: () => allHours.every(Boolean) },
  { point: "Share link", kind: "boundary high", input: "SHARE_HOURS", expected: "[24, 72, 168] only", assertion: "No link lasts longer than a week", severity: "high", assert: "hard",
    run: () => JSON.stringify(SHARE_HOURS) === "[24,72,168]" },
  { point: "Share link", kind: "deep invalid", input: "Expiry pushed +999 h, signature kept", expected: "Rejected", assertion: "Expiry is covered by the signature; a guest can't extend their own access", severity: "critical", assert: "hard",
    run: () => SHARE.longer === null },
  { point: "Share link", kind: "deep invalid", input: "Issued time moved after 'Stop sharing', signature kept", expected: "Rejected", assertion: "Issue time is signed; a revoked link can't be revived by editing it", severity: "critical", assert: "hard",
    run: () => SHARE.laterIssued === null },
  { point: "Share link", kind: "deep invalid", input: "Link checked after the passcode changed (different key)", expected: "Rejected", assertion: "Changing the passcode ends every link", severity: "critical", assert: "hard",
    run: () => SHARE.wrongSecret === null },
  { point: "Share link", kind: "deep invalid", input: "Last hex digit of the HMAC flipped", expected: "Rejected", assertion: "A forged signature never opens the owner's data", severity: "critical", assert: "hard",
    run: () => SHARE.flipped === null },
  { point: "Share link", kind: "boundary high", input: "Checked at exactly the expiry ms, and 1 ms before", expected: "Expired at the ms; valid 1 ms before", assertion: "Expiry is exclusive, no grace period", severity: "high", assert: "hard",
    run: () => SHARE.atExpiry === null && SHARE.justBefore === L24.until },
  { point: "Share link", kind: "boundary low", input: "revokedAt = issued ms; revokedAt = issued − 1", expected: "Rejected; valid", assertion: "'Stop sharing' ends links issued at or before it", severity: "critical", assert: "hard",
    run: () => SHARE.revokedSameMs === null && SHARE.revokedMsBefore === L24.until },
  { point: "Share link", kind: "boundary high", input: "Link issued 61 s in the future; 60 s in the future", expected: "Rejected; valid", assertion: "Clock skew allowance is 60 s, no more", severity: "high", assert: "hard",
    run: () => SHARE.future61 === null && SHARE.future60 === future60.until },
  { point: "Share link", kind: "deep valid", input: "Store: no revoke yet → link works; revokeShares → same link; then a new link", expected: "Valid; rejected; new link valid", assertion: "Stop sharing kills old links but sharing again works", severity: "critical", assert: "hard",
    run: () => revDefault === 0 && beforeRevoke === L168.until && afterRevoke === null && reissuedOk === reissued.until },
  { point: "Share link", kind: "garbage", input: "Passcode session token (v1.…) offered as a share link", expected: "Rejected", assertion: "Tokens are not interchangeable across purposes", severity: "critical", assert: "hard",
    run: () => SHARE.sessionAsShare === null },
  { point: "Share link", kind: "garbage", input: "Share link (s1.…) offered as the passcode session cookie", expected: "Rejected", assertion: "A guest link never becomes an owner session", severity: "critical", assert: "hard",
    run: () => SHARE.shareAsSession === false },
  { point: "Share link", kind: "garbage", input: "'', null, undefined, 's1.1.2.abc', 's1...', non-numeric times", expected: "All rejected, no throw", assertion: "Malformed links fail closed", severity: "critical", assert: "hard",
    run: () => SHARE.garbage.every((x) => x === null) },
  { point: "Share link", kind: "garbage", input: "Server secret empty: verify; and sign", expected: "Verify rejects; sign throws", assertion: "Unconfigured secret never issues or accepts links", severity: "critical", assert: "hard",
    run: () => SHARE.emptySecret === null && signEmptyThrows },
  { point: "Share link", kind: "garbage", input: "Signature upper-cased", expected: "Rejected", assertion: "Only the exact lowercase-hex form is accepted", severity: "low", assert: "hard",
    run: () => SHARE.upper === null },
  { point: "Share link", kind: "garbage", input: "Valid link + '.00' appended; valid link wrapped in spaces", expected: "Both rejected", assertion: "Token format is anchored at both ends", severity: "high", assert: "hard",
    run: () => SHARE.extraSeg === null && SHARE.spaced === null },

  /* ---------------------------------------------------------------- Share link: cookie */
  { point: "Share cookie", kind: "deep valid", input: "Cookie for a link with 1 h left (secure)", expected: "HttpOnly; SameSite=Lax; Max-Age=3600; Secure", assertion: "Script can't read the guest token; cookie dies with the link", severity: "critical", assert: "hard",
    run: () => shareCookie("t", NOW + H, true, NOW) === "bm_share=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure" },
  { point: "Share cookie", kind: "boundary low", input: "Cookie for a link that expired 1 h ago", expected: "Max-Age=0", assertion: "Never a negative or lingering cookie", severity: "high", assert: "hard",
    run: () => shareCookie("t", NOW - H, true, NOW).includes("Max-Age=0;") },
  { point: "Share cookie", kind: "garbage", input: "Cookie 'xbm_share=forged; bm_share=real'", expected: "'real'", assertion: "Cookie name matched exactly, not by suffix", severity: "high", assert: "hard",
    run: () => shareTokenOf(new Request("https://app.test/", { headers: { cookie: "xbm_share=forged; bm_share=real" } })) === "real" },

  /* ---------------------------------------------------------------- Owner check (isSheetOwner) */
  { point: "Owner check", kind: "deep valid", input: "Sheet viewer unlocked with the passcode", expected: "Owner", assertion: "Passcode session may change the sheet", severity: "critical", assert: "hard",
    run: () => isSheetOwner(ownerPass) },
  { point: "Owner check", kind: "deep valid", input: "Signed-in account linked to the sheet, no passcode", expected: "Owner", assertion: "The linked owner doesn't re-enter the passcode", severity: "critical", assert: "hard",
    run: () => isSheetOwner(ownerAccount) },
  { point: "Owner check", kind: "deep invalid", input: "Share-link guest (sheet, no passcode, no profile, shared)", expected: "Not owner", assertion: "A guest can view but never write", severity: "critical", assert: "hard",
    run: () => !isSheetOwner(guest) },
  { point: "Owner check", kind: "deep invalid", input: "Another signed-in account (kind app)", expected: "Not owner", assertion: "Another account can never change the owner's sheet", severity: "critical", assert: "hard",
    run: () => !isSheetOwner(appUser) },
  { point: "Owner check", kind: "boundary low", input: "Sheet viewer with passcode false, profile null, no share", expected: "Not owner", assertion: "Being a sheet viewer alone grants nothing", severity: "critical", assert: "hard",
    run: () => !isSheetOwner(bareSheet) },
  { point: "Owner check", kind: "garbage", input: "needs_profile, demo, anon", expected: "Not owner (all three)", assertion: "No half-signed-in or sample viewer can write", severity: "critical", assert: "hard",
    run: () => [needsProfile, demo, anon].every((v) => !isSheetOwner(v)) },

  /* ---------------------------------------------------------------- Who can view (canViewSheet) */
  { point: "View sheet", kind: "deep valid", input: "Share-link guest, accounts on", expected: "Can view", assertion: "Anyone with a live link sees the dashboard", severity: "high", assert: "hard",
    run: () => canViewSheet(guest, ACC_ON) },
  { point: "View sheet", kind: "deep invalid", input: "Another account (app), accounts on", expected: "Cannot view", assertion: "Other accounts see only their own data", severity: "critical", assert: "hard",
    run: () => !canViewSheet(appUser, ACC_ON) },
  { point: "View sheet", kind: "deep invalid", input: "Signed out, accounts on", expected: "Cannot view", assertion: "With accounts on, a stranger sees nothing", severity: "critical", assert: "hard",
    run: () => !canViewSheet(anon, ACC_ON) },
  { point: "View sheet", kind: "boundary low", input: "Signed out, accounts off (single-owner mode)", expected: "Can view", assertion: "Owner's 14 Nov choice: viewing stays public without accounts", severity: "high", assert: "hard",
    run: () => canViewSheet(anon, ACC_OFF) },
  { point: "View sheet", kind: "garbage", input: "demo and needs_profile, accounts on", expected: "Cannot view (both)", assertion: "Demo gets sample data, never the owner's", severity: "critical", assert: "hard",
    run: () => !canViewSheet(demo, ACC_ON) && !canViewSheet(needsProfile, ACC_ON) },

  /* ---------------------------------------------------------------- requireOwner (route gate) */
  { point: "Owner gate", kind: "deep valid", input: "POST with passcode owner; with linked-account owner", expected: "Allowed (null) for both", assertion: "Both owner forms may change the sheet", severity: "critical", assert: "hard",
    run: () => RO.owner === null && RO.linked === null },
  { point: "Owner gate", kind: "deep invalid", input: "POST /api/share as a share-link guest", expected: "401", assertion: "Guests can't make or stop links", severity: "critical", assert: "hard",
    run: () => RO.guest === 401 },
  { point: "Owner gate", kind: "deep invalid", input: "POST /api/groups as another account", expected: "401", assertion: "Another account can't change groups", severity: "critical", assert: "hard",
    run: () => RO.appUser === 401 },
  { point: "Owner gate", kind: "garbage", input: "Viewer lookup throws", expected: "401", assertion: "An error while resolving the viewer fails closed", severity: "critical", assert: "hard",
    run: () => RO.throws === 401 },
  { point: "Owner gate", kind: "boundary low", input: "Passcode not configured, owner viewer", expected: "500 not_configured", assertion: "Gate refuses everything when not configured", severity: "high", assert: "hard",
    run: () => RO.unconfigured === 500 },
  { point: "Owner gate", kind: "deep invalid", input: "Real request with a live bm_share cookie to /api/splits/action", expected: "401", assertion: "End to end, a share cookie never authorises a write", severity: "critical", assert: "hard",
    run: () => RO.realShareCookie === 401 },
  { point: "Owner gate", kind: "deep valid", input: "Real request with a live passcode cookie (accounts off)", expected: "Allowed", assertion: "End to end, the passcode session may write", severity: "critical", assert: "hard",
    run: () => RO.realPassCookie === null },

  /* ---------------------------------------------------------------- resolveViewer (accounts off) */
  { point: "Viewer", kind: "deep valid", input: "Only a live bm_share cookie", expected: "sheet, passcode false, shared.until set, not owner", assertion: "A link opens the dashboard read-only", severity: "critical", assert: "hard",
    run: () => RV.shareGuest.kind === "sheet" && !RV.shareGuest.passcode && RV.shareGuest.shared?.until === live.until && !isSheetOwner(RV.shareGuest) },
  { point: "Viewer", kind: "deep valid", input: "Only a live passcode cookie", expected: "sheet, passcode true", assertion: "The unlocked device is the owner", severity: "critical", assert: "hard",
    run: () => RV.passcode.kind === "sheet" && RV.passcode.passcode === true },
  { point: "Viewer", kind: "deep invalid", input: "Passcode cookie signed before the passcode changed", expected: "anon", assertion: "Old unlocks stop working", severity: "critical", assert: "hard",
    run: () => RV.oldPass.kind === "anon" },
  { point: "Viewer", kind: "boundary high", input: "bm_share cookie from a link that expired a day ago", expected: "anon", assertion: "Expired links show nothing", severity: "high", assert: "hard",
    run: () => RV.expiredShare.kind === "anon" },
  { point: "Viewer", kind: "deep valid", input: "Only bm_demo=1", expected: "demo", assertion: "Demo is offered to a signed-out device", severity: "low", assert: "hard",
    run: () => RV.demoOnly.kind === "demo" },
  { point: "Viewer", kind: "boundary low", input: "bm_demo=1 plus a live passcode cookie", expected: "sheet owner, not demo", assertion: "Demo only when nobody is signed in", severity: "high", assert: "hard",
    run: () => RV.demoPlusPass.kind === "sheet" && isSheetOwner(RV.demoPlusPass) },

  /* ---------------------------------------------------------------- Passcode off once the sheet is linked */
  { point: "Sheet claimed", kind: "garbage", input: "Accounts DB unreachable during the 'is the sheet linked?' lookup", expected: "true (treated as linked)", assertion: "Can't tell → passcode stays off (fail closed)", severity: "critical", assert: "hard",
    run: () => CLAIMED.unreachable === true },

  /* ---------------------------------------------------------------- Proxy route lists (accounts off, no Supabase) */
  { point: "Proxy", kind: "deep invalid", input: "POST /api/share, no cookie", expected: "401", assertion: "Making a share link is owner-only", severity: "critical", assert: "hard",
    run: () => PX.shareNoCookie === 401 },
  { point: "Proxy", kind: "deep valid", input: "POST /api/share with a live passcode cookie", expected: "Passes", assertion: "The owner reaches the handler", severity: "critical", assert: "hard",
    run: () => PX.shareSession === "pass" },
  { point: "Proxy", kind: "deep invalid", input: "POST /api/share with only a live bm_share cookie", expected: "401", assertion: "A guest link is not a passcode session", severity: "critical", assert: "hard",
    run: () => PX.shareGuestCookie === 401 },
  { point: "Proxy", kind: "deep invalid", input: "POST /api/splits/recurring, /api/groups, /api/push/prefs with no cookie", expected: "401 each", assertion: "Owner-only routes are closed to strangers", severity: "critical", assert: "hard",
    run: () => PX.recurring === 401 && PX.groups === 401 && PX.pushPrefs === 401 },
  { point: "Proxy", kind: "deep valid", input: "GET /api/transactions, GET /api/push/config, POST /api/session, no cookie", expected: "Pass", assertion: "Public reads and the unlock route are reachable; handlers decide the viewer", severity: "high", assert: "hard",
    run: () => PX.txGet === "pass" && PX.pushConfigGet === "pass" && PX.sessionPost === "pass" },
  { point: "Proxy", kind: "deep invalid", input: "POST /api/transactions, PUT /api/accounts, no cookie", expected: "401", assertion: "Public-read routes are public for GET only; writes need a session", severity: "critical", assert: "hard",
    run: () => PX.txPost === 401 && PX.accountsPut === 401 },
  { point: "Proxy", kind: "boundary high", input: "/api/share/extra, /api/sharex, DELETE /api/share/ (no cookie)", expected: "401 each", assertion: "Route patterns are anchored; look-alike paths fail closed", severity: "high", assert: "hard",
    run: () => PX.shareSuffix === 401 && PX.sharePrefix === 401 && PX.trailingSlash === 401 },
  { point: "Proxy", kind: "deep invalid", input: "POST /api/share with a cookie signed under the old passcode", expected: "401", assertion: "Changing the passcode locks every device out of owner routes", severity: "critical", assert: "hard",
    run: () => PX.oldPass === 401 },
  { point: "Proxy", kind: "boundary high", input: "POST /api/share with a session cookie past its 90-day expiry", expected: "401", assertion: "Expired sessions can't write", severity: "high", assert: "hard",
    run: () => PX.expiredSession === 401 },
  { point: "Proxy", kind: "garbage", input: "SESSION_SECRET unset, POST /api/share", expected: "500 not_configured", assertion: "An unconfigured gate refuses rather than opens", severity: "high", assert: "hard",
    run: () => PX_UNCONF === 500 },

  /* ---------------------------------------------------------------- Session cookie (only what cases-security doesn't cover) */
  { point: "Session cookie", kind: "boundary low", input: "Sign-out cookie (secure)", expected: "bm_session empty, Max-Age=0, HttpOnly, SameSite=Lax, Secure", assertion: "Sign-out really clears the unlock", severity: "high", assert: "hard",
    run: () => clearSessionCookie(true) === "bm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure" },
  { point: "Session cookie", kind: "boundary high", input: "Session cookie lifetime", expected: "Max-Age = 7,776,000 s (90 days)", assertion: "Unlock lasts exactly 90 days", severity: "high", assert: "hard",
    run: () => SESSION_TTL_MS === 90 * 24 * H && sessionCookie("t", true).includes("Max-Age=7776000;") },

  /* ---------------------------------------------------------------- Deleting a typed balance */
  { point: "Delete typed balance", kind: "deep valid", input: "Delete 'HDFC Savings' (as of 20 Nov) with answers for 20 Nov, 18 Nov and Axis", expected: "Account gone; only its 20 Nov answer dropped", assertion: "A deleted balance takes its own same-day answers and nothing else", severity: "high", assert: "hard",
    run: () => removed.accounts.map((a) => a.id).join() === "axis" && JSON.stringify(removed.orderings!.map((o) => o.row)) === "[11,12]" },
  { point: "Delete typed balance", kind: "deep invalid", input: "Delete an id that doesn't exist", expected: "Accounts and answers unchanged", assertion: "A wrong id never removes someone else's balance", severity: "high", assert: "hard",
    run: () => removedUnknown.accounts.length === 2 && removedUnknown.orderings!.length === 3 },
  { point: "Delete typed balance", kind: "boundary low", input: "Delete from a state that has no answers", expected: "No 'orderings' key added", assertion: "Shape stays as saved", severity: "low", assert: "hard",
    run: () => { const r = removeTyped(noOrd, "hdfc", new Date(NOW)); return r.accounts.length === 0 && !("orderings" in r) && ok(r); } },
  { point: "Delete typed balance", kind: "deep valid", input: "Result of a delete", expected: "Passes AccountsStateSchema; updatedAt = now", assertion: "What is saved after a delete is valid", severity: "high", assert: "hard",
    run: () => ok(removed) && removed.updatedAt === new Date(NOW).toISOString() },

  /* ---------------------------------------------------------------- Saved balances schema (strict) */
  { point: "Balances schema", kind: "deep invalid", input: "Top-level extra key { owner: 'u2' }", expected: "Rejected", assertion: "Strict object: no smuggled fields", severity: "high", assert: "hard",
    run: () => !ok({ ...ST, owner: "u2" }) },
  { point: "Balances schema", kind: "deep invalid", input: "Account with extra key { userId: 'u2' }", expected: "Rejected", assertion: "Strict account rows", severity: "high", assert: "hard",
    run: () => !ok({ ...ST, accounts: [{ ...acct({}), userId: "u2" }] }) },
  { point: "Balances schema", kind: "deep invalid", input: "Two accounts with the same id", expected: "Rejected", assertion: "One row per id, so a delete can't hit two", severity: "high", assert: "hard",
    run: () => !ok({ ...ST, accounts: [acct({}), acct({ name: "Other" })] }) },
  { point: "Balances schema", kind: "boundary high", input: "30 accounts; 31 accounts", expected: "Accepted; rejected", assertion: "Max 30 balances", severity: "high", assert: "hard",
    run: () => ok({ version: 1, updatedAt: "", accounts: many(30) }) && !ok({ version: 1, updatedAt: "", accounts: many(31) }) },
  { point: "Balances schema", kind: "boundary high", input: "300 answers; 301 answers", expected: "Accepted; rejected", assertion: "Max 300 same-day answers", severity: "high", assert: "hard",
    run: () => { const o = (n: number) => Array.from({ length: n }, (_, i) => ord("k", "2026-11-20", i + 1)); return ok({ ...noOrd, orderings: o(300) }) && !ok({ ...noOrd, orderings: o(301) }); } },
  { point: "Balances schema", kind: "boundary low", input: "Credit card due −1 paise", expected: "Rejected", assertion: "Card dues can't be negative", severity: "high", assert: "hard",
    run: () => !ok({ ...noOrd, accounts: [acct({ kind: "credit", balanceP: -1 })] }) && ok({ ...noOrd, accounts: [acct({ kind: "credit", balanceP: 0 })] }) },
  { point: "Balances schema", kind: "garbage", input: "null; 'x'; version 2; answer with extra key", expected: "All rejected", assertion: "Garbage never parses as saved balances", severity: "high", assert: "hard",
    run: () => !ok(null) && !ok("x") && !ok({ ...noOrd, version: 2 }) && !ok({ ...noOrd, orderings: [{ ...ord("k", "2026-11-20", 1), who: "x" }] }) },

  /* ---------------------------------------------------------------- Checker gaps (25 Nov) */
  { point: "Proxy", kind: "deep invalid", input: "Live bm_share guest cookie on POST /api/transactions, PUT /api/accounts, GET /api/push/prefs", expected: "401 each", assertion: "A view-only link never writes or reads owner settings", severity: "critical", assert: "hard",
    run: () => PX.guestTxPost === 401 && PX.guestAccountsPut === 401 && PX.guestPushPrefsGet === 401 },
  { point: "Proxy", kind: "deep invalid", input: "GET /api/pilot with no cookie, and with a guest cookie", expected: "401 both", assertion: "Pilot numbers are owner-only", severity: "critical", assert: "hard",
    run: () => PX.pilotNoCookie === 401 && PX.guestPilot === 401 },
  { point: "Passcode off", kind: "boundary low", input: "sheetClaimed with no service key (single-owner setup)", expected: "false (passcode still works there)", assertion: "Without accounts there is no account to sign in with, so the passcode stays the only key", severity: "high", assert: "hard",
    run: () => CLAIMED_NO_KEY === false },
];
