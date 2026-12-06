"use client";
/**
 * Two sheets from one component: "inbox" (the bell) has Alerts (notifications sent to you) and To review
 * (data that needs a check); "settings" (the profile avatar) holds your account, data, feedback, appearance
 * and push settings.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Card, PrimaryButton, SegmentedControl, Switch } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/Toast";
import { UnlockPrompt } from "@/components/ui/Unlock";
import { NOTIFY_TYPES, NOTIFY_TYPE_LABELS, type NotifyPrefs } from "@/lib/notify";
import { AccountCard } from "@/components/account/AccountCard";
import { ShareCard } from "@/components/account/ShareCard";
import { PilotCard } from "@/components/account/PilotCard";
import { CurrencyCard } from "@/components/account/CurrencyCard";
import type { FxTable } from "@/lib/currency";
import { FeedbackCard } from "@/components/account/FeedbackCard";
import type { Account } from "@/components/data/useDashboard";

export type PushConfig = {
  vapidPublicKey: string | null;
  configured: { vapid: boolean; storage: "upstash" | "memory" };
  prefs: NotifyPrefs;
  recent: Array<{ at: string; type: number; title: string; body: string; url: string }>;
  subscriptions: number;
  authenticated: boolean;
};

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const timeFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

export async function fetchPushConfig(): Promise<PushConfig | null> {
  try {
    const r = await fetch("/api/push/config", { cache: "no-store" });
    return r.ok ? ((await r.json()) as PushConfig) : null;
  } catch {
    return null;
  }
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

type Device = { supported: boolean; ios: boolean; standalone: boolean; permission: NotificationPermission | "unsupported"; subscribed: boolean };

async function deviceState(): Promise<Device> {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!supported) return { supported, ios, standalone, permission: "unsupported", subscribed: false };
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  return { supported, ios, standalone, permission: Notification.permission, subscribed: !!sub };
}

type Theme = "system" | "light" | "dark";

/** Appearance is per device (localStorage), so it needs no passcode. */
function AppearanceCard() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try {
      const t = localStorage.getItem("bm.theme");
      setTheme(t === "light" || t === "dark" ? t : "system");
    } catch {
      /* storage unavailable */
    }
  }, []);
  function pick(t: Theme) {
    setTheme(t);
    const d = document.documentElement;
    if (t === "system") d.removeAttribute("data-theme");
    else d.setAttribute("data-theme", t);
    try {
      if (t === "system") localStorage.removeItem("bm.theme");
      else localStorage.setItem("bm.theme", t);
    } catch {
      /* storage unavailable: applies until the app is closed */
    }
  }
  return (
    <Card title="Appearance">
      <SegmentedControl
        label="Appearance"
        value={theme}
        onChange={pick}
        options={[
          { value: "system", label: "Automatic" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />
      <p className="mt-2 text-t12 text-muted">Automatic follows your phone. The top status bar updates the next time you open the app.</p>
    </Card>
  );
}

export type SheetMode = "inbox" | "settings" | "profile" | "pilot" | "feedback";
const TITLES: Record<SheetMode, string> = { inbox: "Inbox", settings: "Settings", profile: "Profile", pilot: "Pilot", feedback: "Requests & feedback" };

export function NotificationsSheet({
  open,
  mode,
  onClose,
  onMode,
  config,
  onConfig,
  account = null,
  dataMode = "sheet",
  ownerSheetLinked = true,
  inboxView = "alerts",
  feedbackKind = "feedback",
  fx = null,
  onInboxView,
  review = null,
  reviewCount = 0,
}: {
  inboxView?: "alerts" | "review";
  onInboxView?: (v: "alerts" | "review") => void;
  review?: ReactNode;
  reviewCount?: number;
  ownerSheetLinked?: boolean;
  open: boolean;
  /** inbox = alerts; the others are pages of the side menu. */
  mode: SheetMode;
  feedbackKind?: "feedback" | "request" | "problem";
  fx?: FxTable | null;
  onClose: () => void;
  onMode: (m: "inbox" | "settings") => void;
  config: PushConfig | null;
  onConfig: (c: PushConfig) => void;
  account?: Account;
  dataMode?: "sheet" | "app" | "own_sheet" | "demo";
}) {
  const toast = useToast();
  const [device, setDevice] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const c = await fetchPushConfig();
    if (c) onConfig(c);
    setDevice(await deviceState().catch(() => null));
  }, [onConfig]);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  async function turnOn() {
    if (!config?.vapidPublicKey) return toast("Push keys aren't set on the server yet.", "error");
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        toast("Notifications are blocked for this app. Allow them in settings.", "error");
        return;
      }
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const sub = await Promise.race([
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(config.vapidPublicKey) }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 20000)),
      ]);
      const r = await fetch("/api/push/subscribe", { method: "POST", headers: H, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!r.ok) throw new Error("subscribe failed");
      toast("Push is on for this device.");
    } catch {
      toast("Couldn't turn on push on this device.", "error");
    } finally {
      setBusy(false);
      void reload();
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/unsubscribe", { method: "POST", headers: H, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      toast("Push is off for this device.");
    } finally {
      setBusy(false);
      void reload();
    }
  }

  async function sendTest() {
    setBusy(true);
    try {
      const r = await fetch("/api/push/test", { method: "POST", headers: H, body: "{}" });
      const b = (await r.json().catch(() => ({}))) as { message?: string };
      toast(r.ok ? "Test sent. It should arrive in a few seconds." : b.message ?? "Couldn't send the test.", r.ok ? "default" : "error");
    } finally {
      setBusy(false);
      void reload();
    }
  }

  async function savePrefs(next: NotifyPrefs) {
    if (!config) return;
    onConfig({ ...config, prefs: next }); // optimistic
    const r = await fetch("/api/push/prefs", { method: "POST", headers: H, body: JSON.stringify({ prefs: next }) }).catch(() => null);
    if (!r?.ok) {
      toast("Couldn't save that setting.", "error");
      void reload();
    }
  }

  const prefs = config?.prefs;
  const locked = !config?.authenticated; // changes need the passcode; viewing doesn't
  return (
    <BottomSheet open={open} onClose={onClose} title={TITLES[mode]}>
      {mode === "inbox" ? (
        <div className="flex flex-col gap-3">
          <SegmentedControl
            label="Inbox"
            value={inboxView}
            onChange={(v) => onInboxView?.(v)}
            options={[
              { value: "alerts", label: "Alerts" },
              { value: "review", label: reviewCount ? `To review (${reviewCount})` : "To review" },
            ]}
          />
          {inboxView === "review" ? (
            review ?? <p className="text-t13 text-muted">Nothing to review.</p>
          ) : (
          <>
          <p className="text-t13 text-muted">Messages Broke Meter sent you: renewals, budget limits, money owed and weekly summaries.</p>
          <Card>
            {!config?.recent.length ? (
              <p className="text-t13 text-muted">No notifications yet.</p>
            ) : (
              <ul>
                {config.recent.map((r, i) => (
                  <li key={i} className="border-t border-border py-2.5 first:border-t-0">
                    <a href={r.url} className="block">
                      <p className="text-t14">{r.title}</p>
                      {r.body && <p className="text-t12 text-muted">{r.body}</p>}
                      <p className="text-t11 text-muted">{timeFmt.format(new Date(r.at))}</p>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <button type="button" onClick={() => onMode("settings")} className="min-h-[44px] text-t13 text-muted underline-offset-2 active:underline">
            Notification settings
          </button>
          </>
          )}
        </div>
      ) : (
      mode === "profile" ? (
        <div className="flex flex-col gap-3">
          <AccountCard account={account} dataMode={dataMode} ownerSheetLinked={ownerSheetLinked} />
        </div>
      ) : mode === "pilot" ? (
        <div className="flex flex-col gap-3">{dataMode === "sheet" && account?.mode === "sheet" ? <PilotCard /> : <p className="text-t14 text-muted">Only the owner can see pilot numbers.</p>}</div>
      ) : mode === "feedback" ? (
        <div className="flex flex-col gap-3">
          <FeedbackCard key={feedbackKind} initialKind={feedbackKind} isOwner={dataMode === "sheet" && account?.mode === "sheet"} signedIn={!!account && account.mode !== "unlinked"} />
          {!(account && account.mode !== "unlinked") && <p className="text-t14 text-muted">Sign in to your account to send requests and feedback.</p>}
        </div>
      ) : (
      <div className="flex flex-col gap-3">
        <AppearanceCard />
        <CurrencyCard fx={fx} />
        {dataMode === "sheet" && config?.authenticated && <ShareCard />}
        {dataMode !== "sheet" ? (
          <Card title="Notifications">
            <p className="text-t13 text-muted">Push notifications for your account are coming soon.</p>
          </Card>
        ) : (
        <>
        {config && locked && <UnlockPrompt onUnlocked={() => void reload()} reason="Enter the passcode to change notification settings." />}
        <Card>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-t15 font-medium">Push on this device</p>
              <p className="text-t12 text-muted">
                {!device
                  ? "Checking…"
                  : !device.supported
                    ? device.ios
                      ? "Add this app to your Home Screen and open it from there (iOS 16.4 or later)."
                      : "This browser doesn't support push."
                    : device.permission === "denied"
                      ? "Blocked. Allow notifications for this app in settings."
                      : device.subscribed
                        ? "On"
                        : "Off"}
              </p>
            </div>
            <Switch
              checked={!!device?.subscribed}
              disabled={locked || busy || !device?.supported || device.permission === "denied" || !config?.configured.vapid}
              onChange={(v) => (v ? turnOn() : turnOff())}
              label="Push on this device"
            />
          </div>
          {device?.ios && !device.standalone && <p className="mt-2 text-t12 text-flag">iPhone: push only works when the app is opened from the Home Screen icon (iOS 16.4+).</p>}
          {config && !config.configured.vapid && <p className="mt-2 text-t12 text-flag">Push isn&apos;t configured on the server (VAPID keys).</p>}
          {config?.configured.storage === "memory" && <p className="mt-2 text-t12 text-muted">Using temporary memory storage. Connect Upstash Redis so subscriptions persist.</p>}
          <div className="mt-3">
            <PrimaryButton tone="neutral" onClick={sendTest} disabled={locked || busy || !device?.subscribed}>
              Send a test notification
            </PrimaryButton>
          </div>
        </Card>

        {prefs && (
          <>
            <Card title="Notify me about">
              <ul>
                {NOTIFY_TYPES.map((t) => (
                  <li key={t} className="flex min-h-[48px] items-center justify-between gap-3 border-t border-border first:border-t-0">
                    <span className="text-t14">{NOTIFY_TYPE_LABELS[t]}</span>
                    <Switch disabled={locked} checked={!!prefs.enabled[t]} onChange={(v) => savePrefs({ ...prefs, enabled: { ...prefs.enabled, [t]: v } })} label={NOTIFY_TYPE_LABELS[t]} />
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Privacy and quiet hours">
              <div className="flex min-h-[48px] items-center justify-between gap-3">
                <div>
                  <p className="text-t14">Hide amounts and names</p>
                  <p className="text-t12 text-muted">Lock-screen text shows counts only.</p>
                </div>
                <Switch disabled={locked} checked={prefs.hideDetails} onChange={(v) => savePrefs({ ...prefs, hideDetails: v })} label="Hide amounts and names" />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                {(["quietStart", "quietEnd"] as const).map((k) => (
                  <label key={k} className="flex flex-col gap-1 text-t12 text-muted">
                    {k === "quietStart" ? "Quiet from" : "Quiet until"} (IST)
                    <input
                      type="time"
                      disabled={locked}
                      value={prefs[k]}
                      onChange={(e) => e.target.value && savePrefs({ ...prefs, [k]: e.target.value })}
                      className="h-11 rounded-[12px] border border-border bg-card px-3 text-t15 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                  </label>
                ))}
              </div>
              <p className="mt-2 text-t12 text-muted">Messages during quiet hours are held and sent when they end.</p>
            </Card>
          </>
        )}

        </>
        )}
      </div>
      ))}
    </BottomSheet>
  );
}
