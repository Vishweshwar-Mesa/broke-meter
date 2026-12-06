import { sessionKeyOf } from "./session";
/** Server-side configuration, read lazily per request (never at import, never sent to the client). */
export type ServerEnv = {
  appsScriptUrl: string;
  apiToken: string;
  writeToken: string;
  notifySecret: string;
  passcode: string;
  sessionSecret: string;
  userName: string;
  writesEnabled: boolean;
  mirrorGraceMinutes: number;
  quietStart: string;
  quietEnd: string;
  useFixture: boolean;
  production: boolean;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  kvUrl: string;
  kvToken: string;
  /** Supabase (accounts). Empty = single-owner mode (sheet only, viewing public), as before accounts existed. */
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceKey: string;
  /** Encrypts stored secrets such as a user's sheet read key (base64, 32 bytes). */
  dataKey: string;
};

export function getEnv(e: Record<string, string | undefined> = process.env): ServerEnv {
  const grace = Number(e.MIRROR_GRACE_MINUTES);
  return {
    appsScriptUrl: e.APPS_SCRIPT_URL ?? "",
    apiToken: e.API_TOKEN ?? "",
    writeToken: e.WRITE_TOKEN ?? "",
    notifySecret: e.NOTIFY_SECRET ?? "",
    passcode: e.DASHBOARD_PASSCODE ?? "",
    sessionSecret: sessionKeyOf(e.SESSION_SECRET, e.DASHBOARD_PASSCODE),
    userName: (e.USER_NAME ?? "").trim() || "Vishu",
    writesEnabled: e.WRITES_ENABLED === "true",
    mirrorGraceMinutes: Number.isFinite(grace) && grace > 0 ? grace : 45,
    quietStart: e.QUIET_START || "22:00",
    quietEnd: e.QUIET_END || "08:00",
    useFixture: e.USE_FIXTURE === "true",
    production: e.NODE_ENV === "production",
    vapidPublicKey: e.VAPID_PUBLIC_KEY ?? "",
    vapidPrivateKey: e.VAPID_PRIVATE_KEY ?? "",
    vapidSubject: e.VAPID_SUBJECT ?? "",
    kvUrl: e.KV_REST_API_URL ?? "",
    kvToken: e.KV_REST_API_TOKEN ?? "",
    supabaseUrl: e.SUPABASE_URL ?? "",
    supabaseAnonKey: e.SUPABASE_ANON_KEY || e.SUPABASE_PUBLISHABLE_KEY || "",
    supabaseServiceKey: e.SUPABASE_SERVICE_ROLE_KEY || e.SUPABASE_SECRET_KEY || "",
    dataKey: e.DATA_KEY ?? "",
  };
}
