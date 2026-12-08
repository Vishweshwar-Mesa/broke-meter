"use client";
/**
 * App shell. Owner (17 Nov): four modules in the bottom bar with tabs under them —
 * Expenses (Overview · Transactions · Budget), Accounts (Balances · Income), Splits, Insights
 * (Categories · Trends · Subscriptions). Header: the bell (Alerts + To review) and a profile avatar.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { G, prefersReducedMotion, useFlip } from "@/components/motion/gsap";
import { PullToRefresh } from "@/components/motion/PullToRefresh";
import { Splash } from "@/components/motion/Splash";
import { presets } from "@/lib/motion";
import { BRAND } from "@/lib/brand";
import { customPeriod, defaultPeriod, flags as computeFlags, listPeriods } from "@/lib/aggregations";
import { addDays } from "@/lib/dates";
import { istDate } from "@/lib/dates";
import { useDashboard } from "@/components/data/useDashboard";
import { useSelfUpdate } from "@/components/data/useSelfUpdate";
import { Banner, ErrorCard, IconButton, SegmentedControl, Skeleton } from "@/components/ui/primitives";
import { ToastProvider, useToast } from "@/components/ui/Toast";
import { UnlockPrompt } from "@/components/ui/Unlock";
import { AssistantInbox } from "@/components/views/AssistantInbox";
import { SearchSheet } from "@/components/ui/SearchSheet";
import { SideMenu, type MenuItem } from "@/components/ui/SideMenu";
import { readDisplayCurrency } from "@/components/account/CurrencyCard";
import { convert, type Cur } from "@/lib/currency";
import { setDisplayCurrency } from "@/lib/money";
import type { Audience, FeatureAction, FeedbackKind } from "@/lib/featureSearch";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { FeedView } from "@/components/views/FeedView";
import { FlagsList } from "@/components/views/FlagsSheet";
import { BalancesView } from "@/components/views/BalancesView";
import { IncomeView } from "@/components/views/IncomeView";
import { fetchPushConfig, NotificationsSheet, type PushConfig } from "@/components/views/NotificationsSheet";
import { OverviewView } from "@/components/views/OverviewView";
import { SplitsView } from "@/components/views/SplitsView";
import { InsightsView, type InsightsSub } from "@/components/views/InsightsView";
import { BudgetView } from "@/components/views/BudgetView";
import { budgetMonth } from "@/lib/budget";
import { ExpenseSheet, type ExpensePrefill } from "@/components/account/ExpenseSheet";
import { VoiceSheet } from "@/components/voice/VoiceSheet";
import type { VoiceCommand, VoiceContext } from "@/lib/voiceCommands";
import type { SplitsCommand } from "@/components/views/SplitsView";
import { afterCountAs, countAsOf, saveCountAs } from "@/components/data/countAs";
import { pushLayer } from "@/components/ui/backStack";
import { formatMoney } from "@/lib/money";
import { EMPTY_PLAN } from "@/lib/budget";
import type { Txn } from "@/lib/model";
import type { PaymentType } from "@/lib/payments";

/** Every screen; each belongs to one module. */
const SCREENS = ["overview", "feed", "budget", "balances", "income", "insights", "splits"] as const;
type Tab = (typeof SCREENS)[number];
const MODULES = [
  { id: "expenses", label: "Expenses", screens: [{ id: "overview", label: "Overview" }, { id: "feed", label: "Transactions" }, { id: "budget", label: "Budget" }] },
  { id: "accounts", label: "Accounts", screens: [{ id: "balances", label: "Balances" }, { id: "income", label: "Money in" }] },
  { id: "splits", label: "Splits", screens: [{ id: "splits", label: "Splits" }] },
  { id: "insights", label: "Insights", screens: [{ id: "insights", label: "Insights" }] },
] as const satisfies ReadonlyArray<{ id: string; label: string; screens: ReadonlyArray<{ id: Tab; label: string }> }>;
type ModuleId = (typeof MODULES)[number]["id"];
const moduleOf = (t: Tab): ModuleId => MODULES.find((m) => m.screens.some((x) => x.id === t))!.id;
/** ?tab= values: a screen, or a module name (opens its first screen). */
const MODULE_START: Record<string, Tab> = { expenses: "overview", accounts: "balances" };
/** Old tab ids (bookmarks, notification links) → the Insights tab and its section. */
const LEGACY_INSIGHTS: Record<string, InsightsSub> = { food: "categories", categories: "categories", trends: "trends", subs: "subs" };
const SUB_KEY = "bm.insights";

const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

export function AppShell() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}

function readParams() {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function Shell() {
  const { state, refreshing, refresh } = useDashboard();
  const checkForUpdate = useSelfUpdate();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("overview");
  /** The last screen opened in each module, so tapping a module returns to it. */
  const [sub, setSubState] = useState<InsightsSub>("categories");
  const [lockDismissed, setLockDismissed] = useState(false);
  const setSub = useCallback((s: InsightsSub) => {
    setSubState(s);
    try {
      localStorage.setItem(SUB_KEY, s);
      window.history.replaceState(window.history.state, "", `/?tab=insights&section=${s}`);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const [periodId, setPeriodId] = useState<string | null>(null);
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [feedCategory, setFeedCategory] = useState<string | null>(null);
  const [feedPayType, setFeedPayType] = useState<PaymentType | null>(null);
  /** A transaction to open in the feed (from Flags). */
  const [feedOpenRow, setFeedOpenRow] = useState<number | null>(null);
  const [sheet, setSheet] = useState<null | "notifications" | "settings" | "profile" | "pilot" | "feedback" | "unlock" | "search" | "menu" | "voice">(null);
  const [feedbackKind, setFeedbackKind] = useState<FeedbackKind>("feedback");
  const [feedQuery, setFeedQuery] = useState<{ q: string; n: number }>({ q: "", n: 0 });
  /** The bell's inbox: alerts (notifications) or the to-review list (data that needs a check). */
  const [inboxView, setInboxView] = useState<"alerts" | "review">("alerts");
  /** App-mode accounts: add (null txn) or edit an expense. undefined = closed. */
  const [expense, setExpense] = useState<Txn | null | undefined>(undefined);
  const [expensePrefill, setExpensePrefill] = useState<ExpensePrefill | undefined>(undefined);
  const [splitsCmd, setSplitsCmd] = useState<SplitsCommand | null>(null);
  const [deep, setDeep] = useState<{ view?: "events" | "people"; section?: "owed" | "owe" }>({});

  // Deep links (?tab=…&view=…&section=…&sheet=flags), e.g. from push notifications.
  useEffect(() => {
    const p = readParams();
    const t = p.get("tab");
    try {
      const saved = localStorage.getItem(SUB_KEY) as InsightsSub | null;
      if (saved && ["categories", "trends", "subs"].includes(saved)) setSubState(saved);
    } catch {
      /* storage unavailable */
    }
    if (t && LEGACY_INSIGHTS[t]) {
      setTab("insights");
      setSubState(LEGACY_INSIGHTS[t]);
    } else if (t === "insights") {
      setTab("insights");
      const sec = p.get("section");
      if (sec && LEGACY_INSIGHTS[sec]) setSubState(LEGACY_INSIGHTS[sec]);
    } else if (t && MODULE_START[t]) setTab(MODULE_START[t]);
    else if (t && (SCREENS as readonly string[]).includes(t)) setTab(t as Tab);
    if (p.get("menu") === "request") {
      setFeedbackKind("request");
      setSheet("feedback");
    }
    if (p.get("sheet") === "flags") {
      setInboxView("review");
      setSheet("notifications");
    }
    setDeep({ view: p.get("view") === "people" ? "people" : p.get("view") === "events" ? "events" : undefined, section: p.get("section") === "i-owe" ? "owe" : undefined });
  }, []);

  const header = useRef<HTMLElement>(null);
  // Large title at the top; once you scroll it settles into a compact frosted bar.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const bell = useRef<HTMLSpanElement>(null);
  const [push, setPush] = useState<PushConfig | null>(null);
  const [lastSeen, setLastSeen] = useState<string>("");
  const unread = !!push?.recent[0] && push.recent[0].at > lastSeen;

  // Bell: unread dot from the recent list; wiggle when a push arrives while the app is open.
  useEffect(() => {
    try {
      setLastSeen(localStorage.getItem("bm.lastSeenNotification") ?? "");
    } catch {
      /* storage unavailable */
    }
    void fetchPushConfig().then((c) => c && setPush(c));
    const onMsg = (e: MessageEvent) => {
      if ((e.data as { type?: string })?.type !== "push") return;
      void fetchPushConfig().then((c) => c && setPush(c));
      if (bell.current && !prefersReducedMotion()) presets.bellWiggle(G, bell.current);
    };
    navigator.serviceWorker?.addEventListener("message", onMsg);
    return () => navigator.serviceWorker?.removeEventListener("message", onMsg);
  }, []);
  const openNotifications = useCallback(() => {
    setSheet("notifications");
    const seen = push?.recent[0]?.at ?? new Date().toISOString();
    setLastSeen(seen);
    try {
      localStorage.setItem("bm.lastSeenNotification", seen);
    } catch {
      /* storage unavailable */
    }
  }, [push]);
  const captureTab = useFlip({ targets: "[data-tab-indicator]" });
  const tabLayer = useRef<(() => void) | null>(null);
  /** Back pressed on another tab: to Overview (its history entry is already gone). */
  const backHome = useCallback(() => {
    tabLayer.current = null;
    setTab("overview");
    try {
      window.history.replaceState(window.history.state, "", "/");
    } catch {
      /* ignore */
    }
    window.scrollTo({ top: 0 });
  }, []);
  const go = useCallback((t: Tab) => {
    captureTab("[data-tab-indicator]"); // the active-tab indicator glides to the new tab (Flip)
    if (t !== "overview" && !tabLayer.current) tabLayer.current = pushLayer(backHome);
    else if (t === "overview" && tabLayer.current) {
      const release = tabLayer.current;
      tabLayer.current = null;
      release();
    }
    setTab(t);
    try {
      window.history.replaceState(window.history.state, "", t === "overview" ? "/" : `/?tab=${t}`); // keep the back-stack tag
    } catch {
      /* ignore */
    }
    window.scrollTo({ top: 0 });
  }, [captureTab]);

  /**
   * A bottom tab always opens its module's first screen (owner, 25 Nov: "Expenses should go to Overview"):
   * Expenses → Overview, Accounts → Balances, Insights → Categories, Splits → its start. Tapping the tab you're
   * already on also takes you back to the top of its first screen.
   */
  const [screenNonce, setScreenNonce] = useState(0);
  const openModule = useCallback(
    (id: ModuleId) => {
      const first = MODULES.find((m) => m.id === id)!.screens[0].id as Tab;
      if (id === "insights") setSub("categories");
      if (id === "splits") setDeep({});
      if (tab === first) {
        // Already there: back to the start of the screen (inner tabs, filters) and the top, like iOS.
        setScreenNonce((n) => n + 1);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else go(first);
    },
    [go, setSub, tab],
  );

  // Offline (UX, 7 Dec): say so instead of failing quietly, and refresh by itself when the connection is back.
  const [offline, setOffline] = useState(false);
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    const back = () => {
      setOffline(false);
      void refreshRef.current();
    };
    update();
    window.addEventListener("offline", update);
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("offline", update);
      window.removeEventListener("online", back);
    };
  }, []);

  // Back from any other tab goes to Overview first (one history entry while away from it; added in go() so it
  // sits under any sheet opened at the same time), then leaves the app. A deep link (?tab=…) gets one on open.
  useEffect(() => {
    if (tab !== "overview" && !tabLayer.current) tabLayer.current = pushLayer(backHome);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on first open
  }, []);

  const hasData = state.status === "ready";
  const doRefresh = useCallback(async () => {
    void checkForUpdate(); // pull-to-refresh / refresh button also picks up a newer app version
    const r = await refresh();
    // Without data the error card already says it; toast only when a refresh fails over good data.
    if (!r.ok && r.message && hasData) toast(r.message, "error");
  }, [refresh, toast, hasData, checkForUpdate]);

  const ready = state.status === "ready" ? state.data : null;
  // Display currency (Settings → Currency): applied before the screens render; data stays in INR.
  const [dispCur, setDispCur] = useState<Cur>("INR");
  useEffect(() => {
    setDispCur(readDisplayCurrency());
    const on = (e: Event) => setDispCur((e as CustomEvent<Cur>).detail);
    window.addEventListener("bm-currency", on);
    return () => window.removeEventListener("bm-currency", on);
  }, []);
  {
    const fx = ready?.fx ?? null;
    const per = dispCur === "INR" ? null : convert(1_000_000, "INR", dispCur, fx, fx?.latest ?? null);
    setDisplayCurrency(per ? { cur: dispCur, perInr: per / 1_000_000, date: fx!.latest! } : null);
  }
  const audience: Audience = !ready || ready.mode === "demo" || ready.shared ? "demo" : ready.mode === "app" ? "app" : ready.mode === "own_sheet" ? "own_sheet" : "owner";
  const runAction = useCallback(
    (a: FeatureAction) => {
      if (a.kind === "tab") {
        go(a.tab);
        if (a.sub) setSub(a.sub);
        if (a.view) setDeep({ view: a.view });
      } else if (a.kind === "sheet") {
        if (a.sheet === "flags") {
          setInboxView("review");
          setSheet("notifications");
        } else setSheet(a.sheet);
      } else if (a.kind === "feedback") {
        setFeedbackKind(a.type);
        setTimeout(() => setSheet("feedback"), 50);
      } else if (a.kind === "href") window.location.href = a.href;
      else if (a.kind === "add_expense") setExpense(null);
      else if (a.kind === "feed_search") {
        setFeedQuery({ q: a.query, n: Date.now() });
        go("feed");
      }
    },
    [go, setSub],
  );
  // Voice / typed commands (lib/voiceCommands.ts). Each opens the normal pre-filled screen or saves after "Do it".
  const canChange = !!ready && (audience === "owner" ? !!ready.account || ready.authenticated : audience === "app" || audience === "own_sheet");
  const voiceCtx = useMemo<VoiceContext>(
    () => ({
      people: ready ? [...new Set(ready.model.splits.map((r) => r.name).filter(Boolean))] : [],
      txns: ready ? ready.model.txns.filter((t) => t.excluded !== "transfer").map((t) => ({ row: t.row, date: t.date, merchant: t.merchant, amountP: t.amountP, category: t.category })) : [],
    }),
    [ready],
  );
  const runVoice = useCallback(
    async (c: VoiceCommand): Promise<string | null> => {
      if (!ready) return "Still loading.";
      const viewOnly = "This is view-only. Sign in to make changes.";
      switch (c.kind) {
        case "open":
          go(c.tab);
          if (c.sub) setSub(c.sub);
          return null;
        case "search":
          setFeedQuery({ q: c.query, n: Date.now() });
          go("feed");
          return null;
        case "split":
        case "settle":
          if (audience === "demo") return viewOnly;
          go("splits");
          setDeep({});
          setSplitsCmd(c.kind === "split" ? { n: Date.now(), kind: "split", totalP: c.totalP, description: c.description, people: c.people.map((x) => x.name) } : { n: Date.now(), kind: "settle", person: c.person, amountP: c.amountP, direction: c.direction });
          return null;
        case "add_expense":
          if (ready.mode !== "app") return "Your expenses come from your Google Sheet, so add it there (or ask your assistant). Broke Meter never writes that tab.";
          setExpensePrefill({ amount: String(c.amountP / 100), merchant: c.merchant, payType: c.payType ?? undefined });
          setExpense(null);
          return null;
        case "change": {
          const t = ready.model.txns.find((x) => x.row === c.row);
          if (!t) return "That payment isn't there any more.";
          if (ready.mode !== "app") {
            // Sheet payments can't be edited here: open it so you can see it and fix it in the sheet.
            setFeedOpenRow(t.row);
            go("feed");
            return null;
          }
          setExpensePrefill(c.field === "category" ? { category: c.category } : { amount: String(c.amountP! / 100) });
          setExpense(t);
          return null;
        }
        case "count_as": {
          if (!canChange) return viewOnly;
          const t = ready.model.txns.find((x) => x.row === c.row);
          if (!t) return "That payment isn't there any more.";
          const before = countAsOf(t);
          if (!(await saveCountAs(t, c.as))) return "Couldn't save. Try again.";
          await refresh();
          toast(c.as === "one_time" ? "Marked one-time" : c.as === "normal" ? "Back to normal" : `Every ${t.merchant} payment is now ${c.as}`, "default", {
            label: "Undo",
            run: () => void saveCountAs(afterCountAs(t, c.as), before).then((ok) => {
              if (ok) void refresh();
              else toast("Couldn't undo. Change it on the payment.", "error");
            }),
          });
          return null;
        }
        case "budget": {
          if (!canChange) return viewOnly;
          const plan = ready.budget ?? EMPTY_PLAN;
          const categories = { ...plan.categories, [c.category]: c.limitP };
          const r = await fetch("/api/budget", {
            method: "PUT",
            headers: { "Content-Type": "application/json", "x-broke-meter": "1" },
            body: JSON.stringify({ expectedIncomeP: plan.expectedIncomeP, savingsGoalP: plan.savingsGoalP, savingsGoalPct: plan.savingsGoalPct, categories, payments: plan.payments, reminders: plan.reminders }),
          }).catch(() => null);
          if (!r?.ok) return "Couldn't save the budget. Try again.";
          await refresh();
          const totalP = Object.values(categories).reduce((a, v) => a + v, 0);
          toast(`Budget saved · total ${formatMoney(totalP)}`);
          go("budget");
          return null;
        }
        default:
          return "Didn't understand that.";
      }
    },
    [ready, audience, canChange, go, setSub, refresh, toast],
  );
  const menuName = ready?.account?.name ?? (ready?.mode === "sheet" && !ready.shared ? ready.userName : ready?.mode === "demo" ? "Demo" : "Guest");
  const menuSub = audience === "owner" ? "Your Google Sheet" : audience === "own_sheet" ? "Your own Google Sheet" : audience === "app" ? (ready?.account?.email ?? "Your account") : ready?.shared ? "View-only link" : "Sample data";
  const openPage = (s: "profile" | "settings" | "pilot" | "feedback") => setTimeout(() => setSheet(s), 220); // after the menu slides out
  const href = (h: string) => () => (window.location.href = h);
  const menuItems: MenuItem[][] = [
    [
      ...(audience !== "demo" ? [{ id: "profile", label: "Profile", hint: "Name, UPI ID, export or delete your data, sign out", icon: "👤", onSelect: () => openPage("profile") }] : []),
      { id: "settings", label: "Settings", hint: "Appearance, notifications" + (audience === "owner" ? ", share link" : ""), icon: "⚙️", onSelect: () => openPage("settings") },
      ...(audience === "app" || audience === "own_sheet" ? [{ id: "data", label: "Your data", hint: "Upload, Google Sheet, assistant setup", icon: "📥", onSelect: href("/setup") }] : []),
      ...(audience === "owner" ? [{ id: "pilot", label: "Pilot", hint: "Sign-ups and who's active", icon: "📈", onSelect: () => openPage("pilot") }] : []),
    ],
    [
      { id: "features", label: "What Broke Meter can do", icon: "✨", onSelect: href("/features") },
      { id: "faq", label: "FAQs", icon: "❓", onSelect: href("/faq") },
      ...(audience !== "demo"
        ? [
            { id: "request", label: "Request a feature", icon: "💡", onSelect: () => (setFeedbackKind("request"), openPage("feedback")) },
            { id: "feedback", label: audience === "owner" ? "Requests & feedback inbox" : "Feedback or a problem", icon: "💬", onSelect: () => (setFeedbackKind("feedback"), openPage("feedback")) },
          ]
        : []),
      { id: "privacy", label: "Privacy", icon: "🔒", onSelect: href("/privacy") },
    ],
  ];


  const today = ready ? istDate(ready.now) : null;
  const periods = useMemo(() => (ready && today ? listPeriods(ready.model.txns, today) : []), [ready, today]);
  // Keep the chosen period chip in view (horizontal only, never scrolls the page).
  const periodRow = useRef<HTMLDivElement>(null);
  const periodKey = periodId ?? "";
  useEffect(() => {
    const row = periodRow.current;
    const on = row?.querySelector<HTMLElement>("[aria-selected=true]");
    if (row && on) row.scrollTo({ left: Math.max(0, on.offsetLeft - row.clientWidth / 2 + on.clientWidth / 2), behavior: "smooth" });
  }, [periodKey, tab]);
  const firstDate = useMemo(() => (ready ? ready.model.txns.reduce<string | null>((m, t) => (t.date && (!m || t.date < m) ? t.date : m), null) : null), [ready]);
  const period =
    periodId === "custom" && range && today
      ? customPeriod(range.start, range.end)
      : periods.find((p) => p.id === periodId) ?? (periods.length ? defaultPeriod(periods) : null);
  const flags = useMemo(() => (ready ? computeFlags(ready.model, ready.now, ready.graceMinutes, new Set()) : null), [ready]);
  const budgetNow = useMemo(() => {
    if (!ready?.budget || !today) return null;
    const b = budgetMonth(ready.model, ready.budget, today.slice(0, 7), today);
    return b.hasPlan && b.total.limitP > 0 ? { leftP: b.total.leftP, limitP: b.total.limitP, perDayP: b.perDayLeftP, status: b.total.status } : null;
  }, [ready, today]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col">
      <Splash ready={state.status !== "loading"} />
      <header ref={header} data-scrolled={scrolled} className="glass sticky top-0 z-20 px-4 pb-3 transition-[background-color,border-color] duration-200" style={{ paddingTop: "calc(env(safe-area-inset-top) + 14px)" }}>
        <div className="flex items-center justify-between gap-2">
          <button type="button" aria-label={tab === "overview" ? "Refresh" : "Home"} className="min-w-0 text-left" onClick={() => (tab !== "overview" ? openModule("expenses") : window.scrollY > 2 ? window.scrollTo({ top: 0, behavior: "smooth" }) : void doRefresh())}>
            <h1 className={`big-title font-display truncate font-bold tracking-[-0.04em] ${scrolled ? "text-t20 leading-tight" : "text-t28 leading-[1.15]"}`}>{BRAND.name}</h1>
            <p className="truncate text-t12 text-muted">
              {/* Short status line (UX, 7 Dec): pull down anywhere to refresh, so no "tap to…" hints. */}
              {refreshing ? "Updating…" : ready ? `Updated ${timeFmt.format(new Date(ready.fetchedAt))}` : state.status === "error" ? "Not connected" : "Loading…"}
            </p>
          </button>
          <div className="flex shrink-0 items-center">
            <IconButton label="Search" onClick={() => setSheet("search")}>
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
                <path d="M16 16l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </IconButton>
            <IconButton label={unread ? "Inbox, unread alerts" : "Inbox"} onClick={() => openNotifications()} dot={unread}>
              <span ref={bell} className="inline-flex">
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                  <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16zM10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                </svg>
              </span>
            </IconButton>
            {/* Profile (market standard): your initials open your account, data, settings, privacy and sign-out. */}
            <button type="button" aria-label="Menu: profile, settings and help" onClick={() => setSheet("menu")} className="ml-1 flex h-11 w-11 items-center justify-center">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent/15 text-t14 font-semibold text-accent">{initials(ready?.account?.name ?? (ready?.mode === "sheet" ? ready.userName : null))}</span>
            </button>
          </div>
        </div>
        <PullToRefresh onRefresh={() => void doRefresh()} />
        {ready && (tab === "overview" || (tab === "insights" && sub !== "subs")) && period && (
          <div className="mt-2">
            {/* Period chips (owner, 7 Dec: "the timeline drop down is not that great"): swipe across, tap one. */}
            <div ref={periodRow} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]" data-no-pull role="tablist" aria-label="Period">
              {[...periods.slice(0, 1), ...periods.filter((p) => p.id === "last30"), ...periods.slice(1).filter((p) => p.id !== "last30"), { id: "custom", label: "Custom", start: "", end: "", partial: false }].map((p, i) => {
                const on = (periodId === "custom" ? "custom" : period.id) === p.id;
                const thisYear = today?.slice(0, 4);
                const short =
                  p.id === "custom" ? (periodId === "custom" ? period.label : "Custom…")
                  : p.id === "last30" ? "Last 30 days"
                  : i === 0 && p.partial ? "This month"
                  : /^\d{4}-\d{2}$/.test(p.id) ? `${p.label.split(" ")[0]}${p.id.slice(0, 4) !== thisYear ? ` ’${p.id.slice(2, 4)}` : ""}`
                  : p.label;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-label={p.id === "custom" ? "Custom range" : p.label + (p.partial ? " so far" : "")}
                    onClick={() => {
                      if (p.id === "custom" && !range && today) setRange({ start: period.start < today ? period.start : addDays(today, -29), end: period.end < today ? period.end : today });
                      setPeriodId(p.id);
                    }}
                    className={`min-h-[38px] shrink-0 rounded-full px-4 text-t13 font-semibold transition-colors active:scale-[0.97] ${on ? "bg-text text-canvas shadow-[0_6px_16px_-8px_rgb(0_0_0/0.5)]" : "surface text-muted"}`}
                  >
                    {short}
                  </button>
                );
              })}
            </div>
            {periodId === "custom" && range && today && (
              <div className="mt-2 grid grid-cols-2 gap-2">
                {(["start", "end"] as const).map((k) => (
                  <label key={k} className="flex flex-col gap-1 text-t12 text-muted">
                    {k === "start" ? "From" : "To"}
                    <input
                      type="date"
                      value={range[k]}
                      min={firstDate ?? undefined}
                      max={today}
                      onChange={(e) => e.target.value && setRange({ ...range, [k]: e.target.value })}
                      className="h-10 rounded-[12px] border border-border bg-card px-3 text-t14 text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </header>

      <main className={`flex flex-1 flex-col gap-3 px-4 pt-3 ${ready?.mode === "app" ? "pb-44" : "pb-32"}`}>
        {offline && (
          <Banner tone="flag">
            <span className="block text-text">You&apos;re offline</span>
            <span className="block text-t12">Showing what was last loaded. It updates by itself when you&apos;re back online.</span>
          </Banner>
        )}
        {ready?.mode === "demo" ? (
          <Banner tone="muted">
            <span className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-text">Demo with sample data</span>
                <span className="block text-t12">Everything works; nothing here is real and nothing can be changed.</span>
              </span>
              <a href="/demo?exit=1" className="flex min-h-[40px] shrink-0 items-center rounded-[10px] bg-accent px-3 text-t13 font-semibold text-canvas">
                Sign up
              </a>
            </span>
          </Banner>
        ) : (
          ready?.source === "fixture" && <Banner tone="muted">Sample data (USE_FIXTURE): nothing here is real, and writes only change an in-memory copy.</Banner>
        )}
        {ready && ready.mode === "sheet" && ready.writes.paused && (
          <Banner tone="flag">Saving changes is switched off in the sheet&apos;s Apps Script (Script Property WRITES_ENABLED). If it switched itself off after a failed check, see the Apps Script log.</Banner>
        )}
        {ready && ready.mode === "app" && ready.model.txns.length === 0 && (
          <section className="surface rounded-[22px] p-5">
            <h2 className="text-t20 font-semibold tracking-[-0.01em]">Hi {ready.account?.name ?? "there"} 👋</h2>
            <p className="mt-1 text-t14 text-muted">Upload last month&apos;s bank statement (the PDF your bank emails you works) to see where your money went in about a minute. Everything is private to your account.</p>
            <a href="/setup" className="mt-4 flex h-12 w-full items-center justify-center rounded-[12px] bg-accent text-t15 font-semibold text-canvas active:scale-[0.98]">
              Upload a statement
            </a>
            <button type="button" onClick={() => setExpense(null)} className="mt-2 h-12 w-full rounded-[12px] border border-border text-t15 font-medium active:scale-[0.98]">
              Add one expense by hand
            </button>
          </section>
        )}
        {ready && ready.mode === "own_sheet" && today && tab === "overview" && <AssistantInbox model={ready.model} today={today} />}
        {ready?.shared && (
          <Banner tone="muted">
            <span className="block text-text">View-only link from {ready.userName}</span>
            <span className="block text-t12">You can look around; nothing can be changed. This link works until {new Date(ready.shared.until).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}.</span>
          </Banner>
        )}
        {ready && !ready.shared && ready.mode === "sheet" && ready.writes.enabled && !ready.authenticated && tab === "splits" && !lockDismissed && (
          <Banner tone="muted">
            <span className="flex items-center justify-between gap-3">
              <span>
                <span className="block text-text">Changes are locked on this phone</span>
                <span className="block text-t12">To record payments or edit splits, unlock once with your passcode (90 days).</span>
              </span>
              <span className="flex shrink-0 flex-col gap-1">
                <button type="button" onClick={() => setSheet("unlock")} className="min-h-[40px] rounded-[10px] bg-accent px-3 text-t13 font-semibold text-canvas active:scale-[0.97]">
                  Unlock
                </button>
                <button type="button" onClick={() => setLockDismissed(true)} className="min-h-[32px] text-t12 text-muted">
                  Not now
                </button>
              </span>
            </span>
          </Banner>
        )}

        {state.status === "loading" && (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
            <Skeleton className="h-36" />
            <Skeleton className="h-56" />
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          </div>
        )}
        {state.status === "error" && <ErrorCard message={state.message} onRetry={doRefresh} />}

        {ready && today && period && MODULES.find((m) => m.id === moduleOf(tab))!.screens.length > 1 && (
          <SegmentedControl
            label={MODULES.find((m) => m.id === moduleOf(tab))!.label}
            value={tab}
            onChange={(t) => go(t)}
            options={MODULES.find((m) => m.id === moduleOf(tab))!.screens.map((x) => ({ value: x.id as Tab, label: x.label }))}
          />
        )}
        {ready && today && period && (
          <TabScreen key={`${tab}:${screenNonce}`}>
            {tab === "overview" && (
              <OverviewView
                model={ready.model}
                period={period}
                periods={periods}
                today={today}
                onCategory={(c) => {
                  setFeedCategory(c);
                  setFeedPayType(null);
                  go("feed");
                }}
                budgetLeft={budgetNow}
                onBudget={() => go("budget")}
                onOpenTxn={(row) => {
                  setFeedCategory(null);
                  setFeedPayType(null);
                  setFeedOpenRow(row);
                  go("feed");
                }}
                onSplits={(section) => {
                  setDeep({ view: "people", section });
                  go("splits");
                }}
                onAllPayments={() => {
                  setFeedCategory(null);
                  setFeedPayType(null);
                  go("feed");
                }}
                onPaymentType={(t) => {
                  setFeedPayType(t);
                  setFeedCategory(null);
                  go("feed");
                }}
              />
            )}
            {tab === "budget" && (
              <BudgetView
                model={ready.model}
                today={today}
                plan={ready.budget}
                isApp={ready.mode === "app"}
                canEdit={ready.mode === "app" || (ready.mode === "sheet" && (ready.authenticated || ready.account?.mode === "sheet"))}
                refresh={refresh}
                onNeedUnlock={() => setSheet("unlock")}
              />
            )}
            {tab === "balances" && (
              <BalancesView
                sheetRows={audience === "owner" || audience === "own_sheet"}
                fx={ready.fx}
                stored={ready.accounts}
                sheet={ready.model.sheetAccounts}
                today={today}
                demo={ready.mode === "demo"}
                payments={ready.model.txns.map((t) => t.payment)}
                ledger={ready.model.ledger}
                canEdit={ready.mode === "app" || (ready.mode === "sheet" && (ready.authenticated || ready.account?.mode === "sheet"))}
                refresh={refresh}
                onNeedUnlock={() => setSheet("unlock")}
              />
            )}
            {tab === "income" && <IncomeView model={ready.model} today={today} isApp={ready.mode === "app"} refresh={refresh} />}
            {tab === "insights" && <InsightsView model={ready.model} period={period} today={today} sub={sub} onSub={setSub} />}
            {tab === "splits" && <SplitsView data={ready} refresh={refresh} initialView={deep.view} initialSection={deep.section} command={splitsCmd} onCommandDone={() => setSplitsCmd(null)} />}
            {tab === "feed" && (
              <FeedView model={ready.model} category={feedCategory} onCategory={setFeedCategory} writesOn={ready.writes.enabled} userName={ready.userName} today={today} refresh={refresh} onEdit={ready.mode === "app" ? (t) => setExpense(t) : undefined} payType={feedPayType} onPayType={setFeedPayType} openRow={feedOpenRow} onOpened={() => setFeedOpenRow(null)} key={feedQuery.n} initialQuery={feedQuery.q} canFlagOneTime={audience === "owner" ? !!ready.account || ready.authenticated : audience === "app" || audience === "own_sheet"} />
            )}
          </TabScreen>
        )}
      </main>
      {ready && ready.mode === "app" && today && (
        <button
          type="button"
          aria-label="Add expense"
          onClick={() => setExpense(null)}
          className="fixed right-4 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-accent text-canvas shadow-lg shadow-black/30 active:scale-95"
          style={{ bottom: "calc(env(safe-area-inset-bottom) + 100px)" }}
        >
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        </button>
      )}
      {expense !== undefined && today && <ExpenseSheet today={today} txn={expense} prefill={expensePrefill} onClose={() => { setExpense(undefined); setExpensePrefill(undefined); }} onSaved={refresh} />}
      <VoiceSheet open={sheet === "voice"} onClose={() => setSheet(null)} ctx={voiceCtx} onRun={runVoice} name={menuName} />

      {/* Floating glass dock (owner, 8 Dec: modernise): detached from the edges, mic raised in the middle. */}
      <nav aria-label="Main" className="dock fixed inset-x-3 z-30 mx-auto grid max-w-md grid-cols-5 rounded-[30px] px-1" style={{ bottom: "calc(max(env(safe-area-inset-bottom) - 8px, 0px) + 10px)" }}>
        {MODULES.map((m, i) => {
          const active = moduleOf(tab) === m.id;
          const tabBtn = (
            <button
              key={m.id}
              type="button"
              data-tab={m.id}
              aria-current={active ? "page" : undefined}
              onClick={() => openModule(m.id)}
              className={`relative isolate flex min-h-[62px] flex-col items-center justify-center gap-0.5 px-0.5 text-t11 font-semibold tracking-[-0.01em] transition-colors ${active ? "text-text" : "text-muted"}`}
            >
              {active && <span data-tab-indicator data-flip-id="tab-indicator" aria-hidden="true" className="absolute inset-x-1 inset-y-1.5 -z-10 rounded-[22px] bg-accent/15" />}
              <span className={active ? "text-accent" : undefined}>
                <ModuleIcon id={m.id} />
              </span>
              {m.label}
            </button>
          );
          // The mic sits in the middle of the tab bar, raised, like a headline feature (owner, 7 Dec).
          return i === Math.floor(MODULES.length / 2) ? [
            <div key="voice" className="relative flex items-start justify-center">
              <button
                type="button"
                aria-label="Say a command"
                onClick={() => setSheet("voice")}
                className="voice-fab absolute -top-5 grid h-[58px] w-[58px] place-items-center rounded-full text-[#0b0b10] shadow-[0_8px_24px_-6px_var(--accent)] ring-[5px] ring-[color-mix(in_srgb,var(--canvas)_85%,transparent)] transition-transform active:scale-95"
              >
                <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
                  <rect x="9" y="3" width="6" height="11.5" rx="3" fill="currentColor" />
                  <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                </svg>
              </button>
              <span className="mt-[40px] text-t11 font-semibold text-muted">Say it</span>
            </div>,
            tabBtn,
          ] : tabBtn;
        })}
      </nav>

      <SideMenu open={sheet === "menu"} onClose={() => setSheet((s) => (s === "menu" ? null : s))} name={menuName} sub={menuSub} initials={initials(menuName)} items={menuItems} />
      <SearchSheet open={sheet === "search"} onClose={() => setSheet(null)} audience={audience} model={ready?.model ?? null} onAction={runAction} />
      <BottomSheet open={sheet === "unlock"} onClose={() => setSheet(null)} title="Unlock changes">
        <UnlockPrompt
          onUnlocked={() => {
            setSheet(null);
            toast("Unlocked on this device for 90 days.");
            void refresh();
          }}
        />
      </BottomSheet>
      <NotificationsSheet
        inboxView={inboxView}
        onInboxView={setInboxView}
        reviewCount={flags?.count ?? 0}
        review={
          flags ? (
            <FlagsList
              flags={flags}
              sheetMode={ready?.mode === "sheet"}
              onOpen={(t, row) => {
                setSheet(null);
                if (t === "Transactions") {
                  setFeedCategory(null);
                  setFeedPayType(null);
                  setFeedOpenRow(row);
                  go("feed");
                } else go("splits");
              }}
            />
          ) : null
        }
        feedbackKind={feedbackKind}
        fx={ready?.fx ?? null}
        open={sheet === "notifications" || sheet === "settings" || sheet === "profile" || sheet === "pilot" || sheet === "feedback"} mode={sheet === "notifications" || sheet === null || sheet === "unlock" || sheet === "search" || sheet === "menu" || sheet === "voice" ? "inbox" : sheet} onMode={(m) => setSheet(m === "settings" ? "settings" : "notifications")} onClose={() => setSheet(null)} config={push} onConfig={setPush} account={ready?.account ?? null} dataMode={ready?.mode ?? "sheet"} ownerSheetLinked={ready?.ownerSheetLinked ?? true} />
    </div>
  );
}

/** Incoming screen fades in and rises 8px; the content is rendered (and usable) immediately. */
function TabScreen({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current && !prefersReducedMotion()) presets.screenIn(G, ref.current);
  }, []);
  return <div ref={ref}>{children}</div>;
}

function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Me";
  return ((parts[0]![0] ?? "") + (parts.length > 1 ? parts[parts.length - 1]![0] ?? "" : "")).toUpperCase();
}

/** Simple line icons for the four modules (drawn here; no icon library). */
function ModuleIcon({ id }: { id: ModuleId }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      {id === "expenses" && <path {...common} d="M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6" />}
      {id === "accounts" && <path {...common} d="M3 10l9-6 9 6M5 10v8M19 10v8M9 10v8M15 10v8M3 20h18" />}
      {id === "splits" && <path {...common} d="M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20a6 6 0 0 1 12 0M16 11a3 3 0 1 0 0-6M22 20a6 6 0 0 0-5-5.9" />}
      {id === "insights" && <path {...common} d="M4 20V10M10 20V4M16 20v-7M22 20H2" />}
    </svg>
  );
}
