"use client";
/** Fetches /api/transactions (no client persistence), parses with the pure /lib rules, exposes refresh. */
import { useCallback, useEffect, useRef, useState } from "react";
import { parseSheet, type Model } from "@/lib/model";
import type { FxTable } from "@/lib/currency";
import { applyOneTime } from "@/lib/oneTime";
import { applyMerchantTags, type MerchantTags } from "@/lib/spendTags";
import { applyWriteOffs } from "@/lib/writeoffs";
import type { Group } from "@/lib/groups";
import type { SheetResponse } from "@/lib/schema";
import type { BudgetPlan } from "@/lib/budget";
import type { AccountsState } from "@/lib/accounts";
import type { Recurring } from "@/lib/splitwise";

export type Writes = { env: boolean; script: boolean; enabled: boolean; paused: boolean };
/** The signed-in account (null in single-owner mode or on a passcode-only device). */
export type Account = { name: string; handle: string | null; email: string | null; mode: "app" | "sheet" | "own_sheet" | "unlinked"; upi?: string | null } | null;
export type Loaded = {
  model: Model;
  writes: Writes;
  userName: string;
  graceMinutes: number;
  fetchedAt: string;
  source: "live" | "fixture";
  /** Signed in on this device (passcode entered). Viewing never needs it; changes do. */
  authenticated: boolean;
  /** Opened from the owner's view-only share link (read-only until this time, ms). */
  shared: { until: number } | null;
  /** Splitwise-style groups (app state). */
  groups: Group[];
  /** Repeating bills (owner's Splits). */
  recurring: Recurring[];
  /** Wall-clock time of the fetch; all "today"/sync maths use it so a render never shifts them. */
  now: Date;
  /** "sheet" = the owner's Google Sheet; "app" = an account whose data lives in the app's database. */
  mode: "sheet" | "app" | "own_sheet" | "demo";
  account: Account;
  /** The owner's sheet is already linked to an account, so the passcode link isn't offered. */
  ownerSheetLinked: boolean;
  /** The monthly budget plan (null = not set up yet). */
  budget: BudgetPlan | null;
  /** Account balances (null = none added yet). */
  accounts: AccountsState | null;
  /** ECB daily rates for the last ~400 days (null = unavailable): converts foreign amounts and the display. */
  fx: FxTable | null;
};

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: Loaded };

export function useDashboard() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);

  /** Returns {ok:false, message} on failure; keeps showing the last good data on a failed refresh. */
  const load = useCallback(async (): Promise<{ ok: boolean; message?: string }> => {
    if (inFlight.current) return { ok: true };
    inFlight.current = true;
    setRefreshing(true);
    const fail = (message: string) => {
      setState((s) => (s.status === "ready" ? s : { status: "error", message }));
      return { ok: false, message };
    };
    try {
      // Exchange rates load alongside the data (public, cached; failure just means no conversion).
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const from = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
      const fxP = fetch(`/api/fx?from=${from}&to=${today}`).then((r) => r.json()).then((b: { ok?: boolean; fx?: FxTable }) => (b?.ok && b.fx ? b.fx : null)).catch(() => null);
      const res = await fetch("/api/transactions", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as
        | { ok: true; mode?: "sheet" | "app" | "own_sheet" | "demo"; account?: Account; ownerSheetLinked?: boolean; budget?: BudgetPlan | null; accounts?: AccountsState | null; source: "live" | "fixture"; fetchedAt: string; writes: Writes; authenticated: boolean; shared?: { until: number } | null; writeOffs?: string[]; oneTime?: string[]; merchantTags?: MerchantTags; groups?: Group[]; recurring?: Recurring[]; config: { userName: string; mirrorGraceMinutes: number }; data: SheetResponse }
        | { ok: false; error?: string; message?: string }
        | null;
      if (body && !body.ok && body.error === "signed_out") {
        window.location.replace("/signin");
        return { ok: false };
      }
      if (body && !body.ok && body.error === "needs_profile") {
        window.location.replace("/welcome");
        return { ok: false };
      }
      if (!body || !body.ok) return fail((body && "message" in body && body.message) || "Couldn't load your data.");
      setState({
        status: "ready",
        data: {
          model: applyMerchantTags(applyOneTime(applyWriteOffs(parseSheet(body.data, { userName: body.config.userName, fx: await fxP }), new Set(body.writeOffs ?? [])), new Set(body.oneTime ?? [])), body.merchantTags ?? {}),
          fx: await fxP,
          writes: body.writes,
          userName: body.config.userName,
          graceMinutes: body.config.mirrorGraceMinutes,
          fetchedAt: body.fetchedAt,
          source: body.source,
          authenticated: !!body.authenticated,
          shared: body.shared ?? null,
          groups: body.groups ?? [],
          recurring: body.recurring ?? [],
          now: new Date(),
          mode: body.mode ?? "sheet",
          account: body.account ?? null,
          ownerSheetLinked: body.ownerSheetLinked ?? true,
          budget: body.budget ?? null,
          accounts: body.accounts ?? null,
        },
      });
      return { ok: true };
    } catch {
      return fail("You seem to be offline. Try again.");
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { state, refreshing, refresh: load };
}

/** POST a Splits action (W7 preview/confirm). Same-origin + custom header for CSRF. */
export async function postAction(body: Record<string, unknown>): Promise<{ status: number; body: ActionResponse }> {
  const res = await fetch("/api/splits/action", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-broke-meter": "1" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({ ok: false, error: "bad_response", message: "Unexpected response." }))) as ActionResponse;
  return { status: res.status, body: json };
}

export type PlanCellView = { row: number; col: string; before: unknown; after: unknown };
export type ActionResponse = {
  ok: boolean;
  dryRun?: boolean;
  applied?: boolean;
  replayed?: boolean;
  plan?: { action: string; cells: PlanCellView[]; verify: Array<{ row: number; col: string; expect: number }>; warnings: Array<{ code: string; message: string }>; rows: Array<{ row: number | null; direction: "owed_to_me" | "i_owe"; mirror: boolean; F?: number }>; appends?: Array<{ values: unknown[] }> };
  error?: string;
  message?: string;
  writesPaused?: boolean;
};

export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
