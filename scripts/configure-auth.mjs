// Applies Broke Meter's sign-in settings to Supabase via the Management API (needs SUPABASE_ACCESS_TOKEN).
// Sets: site + redirect URLs, 6-digit codes, code emails (new and returning users), Google sign-in and a Gmail
// sender when their keys are present. Prints only setting names, never values.
// Usage: node --env-file=.env.local scripts/configure-auth.mjs [--redirects-only]
const APP = "https://expense-dashboard-self.vercel.app";
const e = process.env;
const ref = (e.SUPABASE_URL ?? "").match(/https:\/\/([^.]+)\.supabase\.co/)?.[1];
if (!e.SUPABASE_ACCESS_TOKEN || !ref) throw new Error("Need SUPABASE_ACCESS_TOKEN and SUPABASE_URL in .env.local");

const body = (title, intro) => `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px">
<h2 style="margin:0 0 8px">${title}</h2>
<p style="color:#555;margin:0 0 16px">${intro}</p>
<p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 16px">{{ .Token }}</p>
<p style="color:#555;margin:0 0 8px">Type this code in the Broke Meter app. It expires in 10 minutes.</p>
<p style="color:#555;margin:0">Or <a href="{{ .ConfirmationURL }}">tap here to sign in</a> on this device.</p>
<p style="color:#999;font-size:12px;margin-top:24px">Didn't ask for this? You can ignore this email.</p></div>`;

const cfg = {
  site_url: APP,
  // Only the exact callback pages (audit P2: no wildcard, so a sign-in link can't be sent anywhere else).
  uri_allow_list: `${APP}/auth/callback,http://localhost:3000/auth/callback`,
  mailer_otp_length: 6,
  mailer_otp_exp: 600,
};
// Supabase's free tier only allows custom email wording once a custom email sender (SMTP) is set.
const templates = {
  mailer_subjects_magic_link: "{{ .Token }} is your Broke Meter code",
  mailer_templates_magic_link_content: body("Your Broke Meter code", "Use this code to sign in."),
  mailer_subjects_confirmation: "{{ .Token }} is your Broke Meter code",
  mailer_templates_confirmation_content: body("Welcome to Broke Meter", "Use this code to finish creating your account."),
};
if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) Object.assign(cfg, { external_google_enabled: true, external_google_client_id: e.GOOGLE_CLIENT_ID, external_google_secret: e.GOOGLE_CLIENT_SECRET });
if (e.SMTP_USER && e.SMTP_PASS) {
  Object.assign(cfg, {
    smtp_host: "smtp.gmail.com",
    smtp_port: "465",
    smtp_user: e.SMTP_USER,
    smtp_pass: e.SMTP_PASS,
    smtp_admin_email: e.SMTP_USER,
    smtp_sender_name: "Broke Meter",
    rate_limit_email_sent: 100,
  });
  Object.assign(cfg, templates);
} else console.log("note: email wording not changed yet (needs the Gmail sender, step 3)");
const api = (method, b) =>
  fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, { method, headers: { Authorization: `Bearer ${e.SUPABASE_ACCESS_TOKEN}`, "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
if (process.argv.includes("--redirects-only")) for (const k of Object.keys(cfg)) if (k !== "uri_allow_list" && k !== "site_url") delete cfg[k];
const r = await api("PATCH", cfg);
if (!r.ok) {
  console.error("Supabase refused:", r.status, (await r.text()).slice(0, 300));
  process.exit(1);
}
const now = await (await api("GET")).json();
console.log("applied:", Object.keys(cfg).filter((k) => !/pass|secret/.test(k)).join(", "));
console.log("check: site_url ok:", now.site_url === APP, "| redirects:", now.uri_allow_list === cfg.uri_allow_list || now.uri_allow_list, "| otp length:", now.mailer_otp_length, "| google:", !!now.external_google_enabled, "| custom email sender:", !!now.smtp_host, "| email limit/hr:", now.rate_limit_email_sent);
