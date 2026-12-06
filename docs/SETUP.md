# Setting up your own Broke Meter

## Local development
```bash
npm install
cp .env.example .env.local   # fill in; USE_FIXTURE=true runs on synthetic data
npm run dev
npm test
```

## Setup

### 1. Paste the Apps Script
Open the sheet → **Extensions → Apps Script**. Replace the contents of `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs). Save.

### 2. Script Properties
Apps Script → **Project Settings (gear) → Script Properties → Add**. Generate each secret on your Mac:
```bash
openssl rand -hex 32   # run once per secret
```
| Property | Value |
|---|---|
| `API_TOKEN` | a fresh random hex (read access) |
| `WRITE_TOKEN` | a **different** random hex (write access) |
| `NOTIFY_SECRET` | a third random hex |
| `WRITES_ENABLED` | **leave unset** (writes stay off until step 7) |
| `APP_URL` | add after the Vercel deploy, e.g. `https://expense-dashboard-xxxx.vercel.app` (no trailing slash) |

### 3. Deploy as a web app
**Deploy → New deployment → gear → Web app.** Description `v1`; **Execute as: Me**; **Who has access: Anyone** (the tokens protect it). **Deploy**, authorize with your Google account (Advanced → Go to project → Allow), copy the **Web app URL** (ends in `/exec`).

### 4. Test the read
```bash
curl -sL "<WEB_APP_URL>?token=<API_TOKEN>" | head -c 600
```
`-L` is required (Google redirects). A good response starts with `{"ok":true,"fetchedAt":"…","writesEnabled":false,"transactions":[{"row":2,"v":[…]}` and also has `income`, `splits` (each with `f` formula flags) and `pendingMirror`. `{"error":"unauthorized"}` means the token doesn't match. An HTML page means the access setting isn't "Anyone" or `-L` is missing.

### 5. After any script edit
**Deploy → Manage deployments → pencil (Edit) → Version: New version → Deploy.** The URL stays the same. Saving alone does not update the live web app.

### 6. Local env
```bash
cp .env.example .env.local
```
Fill in `APPS_SCRIPT_URL` (the `/exec` URL), `API_TOKEN`, `WRITE_TOKEN`, `NOTIFY_SECRET` (same values as the Script Properties), `DASHBOARD_PASSCODE` (your choice; needed only to make changes — viewing is public), `SESSION_SECRET` (`openssl rand -hex 32`), optional `USER_NAME` (default `Vishu`), `WRITES_ENABLED=false`, `MIRROR_GRACE_MINUTES=45`, `QUIET_START=22:00`, `QUIET_END=08:00`, `USE_FIXTURE` (`true` = synthetic data). Push: `npx web-push generate-vapid-keys` → `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`; `VAPID_SUBJECT=mailto:<your email>`; `KV_REST_API_URL` / `KV_REST_API_TOKEN` from Upstash.

### 7. Test writes on a COPY first
1. **File → Make a copy** of the sheet. In the copy: Extensions → Apps Script, paste `Code.gs`, set its **own** `API_TOKEN` / `WRITE_TOKEN`, and set `WRITES_ENABLED` = `true`. Deploy it as a web app (step 3).
2. Point a local `.env.local` (or a Vercel preview env) at the copy's URL and tokens with `WRITES_ENABLED=true`.
3. In the app: name an unnamed row, then on one owed-to-me row and one "i owe" row try Part payment → Paid → Pending. After each, check in the copy that only B/F/G/K of that row changed and G = E − F.
4. Only then enable on the real sheet: Script Property `WRITES_ENABLED` = `true` **and** Vercel env `WRITES_ENABLED=true` (then redeploy, step 8).

If a write ever fails its read-back, the script rolls back and sets its own `WRITES_ENABLED` to `false` ("Writes paused, check the log"). Read the log (below), fix the cause, then set it back to `true` by hand.

### 8. Vercel
The project already exists: **vishu-mesa/expense-dashboard**, live at **https://expense-dashboard-self.vercel.app** (deployed from the CLI with writes off). Still to do in the Vercel dashboard:
1. **Settings → Git → Connect** the `expense-dashboard` GitHub repo (grant the Vercel GitHub app access to it). After that every push to `main` redeploys.
2. **Storage / Marketplace → Upstash → Redis (free)** → connect to the project (adds `KV_REST_API_URL`, `KV_REST_API_TOKEN`). Without it push subscriptions live only in memory.
3. **Settings → Environment Variables (Production, and Preview if you use it):** add `DASHBOARD_PASSCODE` (your choice; needed only to make changes — viewing is public), `APPS_SCRIPT_URL`, `API_TOKEN`, `WRITE_TOKEN`, `NOTIFY_SECRET` (same values as the Script Properties). Already set: `WRITES_ENABLED=false`, `USE_FIXTURE=false`, `MIRROR_GRACE_MINUTES`, `QUIET_START`, `QUIET_END`, `USER_NAME`, `SESSION_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
4. **After changing env vars:** Deployments → latest → ⋯ → **Redeploy** (env changes don't apply to existing builds).
5. On your phone, open the URL (no passcode needed to view) → Share → **Add to Home Screen**. The passcode is asked once per device the first time you change something (a payment, a name, notification settings).

### 9. Notifications
1. Set Script Property `APP_URL` to the Vercel URL. In the Apps Script editor pick **`installNotifyTrigger`** in the function dropdown → **Run** (authorize). That creates one 15-minute `notifyTick` trigger (re-running replaces it).
2. In the app: bell → turn push on → **Send a test notification**.
3. **iPhone:** iOS 16.4 or later, and the app must be opened from the home-screen icon (push doesn't work in a Safari tab).

## Reading the write log (audit)
- **Execution log:** Apps Script → **Executions** → a `doPost` run → lines starting `AUDIT {…}` (timestamp, action, rows, before → after, idempotency key, result).
- **Ring buffer:** the last 50 attempted writes are kept in Script Property `AUDIT`. Select **`showAudit`** in the function dropdown → **Run** → View → Logs.
- `PENDING_MIRROR` (Script Property) lists owed-to-me rows changed in the last 24 h that Instinct hasn't mirrored yet (the app shows them as "Syncing").
