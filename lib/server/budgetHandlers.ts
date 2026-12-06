/**
 * Budgets and income (owner, 17 Nov 2026).
 *  GET/PUT /api/budget  — the monthly plan. Sheet owner: kept in Upstash (needs the owner's linked account or
 *                         passcode session to change). Accounts: Supabase user_state 'budget' (RLS).
 *  POST/DELETE /api/income — accounts add or remove income by hand (salary, pocket money, freelance…).
 *                         The owner's income comes from the Income tab of their sheet.
 */
import { z } from "zod";
import { BudgetPlanSchema, EMPTY_PLAN, INCOME_KINDS, type BudgetPlan } from "../budget";
import { AccountsStateSchema, EMPTY_ACCOUNTS, storedOnly, type AccountsState } from "../accounts";
import { toPaise } from "../money";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { sharedRateLimit } from "./rateLimit";
import { getStore, type Store } from "./store";
import { resolveViewer, type Viewer, type ViewerResolver } from "./viewer";

/** The plan for whoever is looking (null = none yet). */
export async function readPlan(v: Viewer, store: Store): Promise<BudgetPlan | null> {
  if (v.kind === "sheet") return store.budget().catch(() => null);
  if (v.kind === "app") {
    const { data } = await v.db.from("user_state").select("value").eq("key", "budget").maybeSingle();
    const p = BudgetPlanSchema.safeParse(data?.value);
    return p.success ? p.data : null;
  }
  return null;
}

export async function handleBudget(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer, store: Store = getStore(env)): Promise<Response> {
  const v = await resolve(req, env);
  if (req.method === "GET") {
    if (v.kind !== "sheet" && v.kind !== "app") return errorJson(401, "signed_out", "Sign in to see your budget.");
    return json({ ok: true, plan: (await readPlan(v, store)) ?? EMPTY_PLAN });
  }
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const canEdit = v.kind === "app" || (v.kind === "sheet" && (v.passcode || !!v.profile));
  if (!canEdit) return errorJson(401, "unauthorized", "Sign in (or unlock with your passcode) to change the budget.");
  const rl = await sharedRateLimit(`budget:${v.kind === "app" ? v.userId : "owner"}`, 30, 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Slow down a little.");
  const body = await req.json().catch(() => null);
  const p = BudgetPlanSchema.safeParse({ ...(body as object), version: 1, updatedAt: new Date().toISOString() });
  if (!p.success) return errorJson(400, "invalid_plan", "Check the amounts in your budget.");
  if (p.data.savingsGoalP !== null && p.data.savingsGoalPct !== null) return errorJson(400, "invalid_plan", "Set the savings goal as an amount or a percentage, not both.");
  if (v.kind === "sheet") {
    await store.setBudget(p.data);
    await store.logAction({ action: "budget_update", ok: true, summary: "Updated the monthly budget", device: deviceOf(req) }).catch(() => {});
  } else if (v.kind === "app") {
    const { error } = await v.db.from("user_state").upsert({ owner_id: v.userId, key: "budget", value: p.data, updated_at: new Date().toISOString() });
    if (error) return errorJson(502, "save_failed", "Couldn't save your budget. Try again.");
    await v.db.from("action_log").insert({ owner_id: v.userId, action: "budget_update", ok: true, summary: "Updated the monthly budget", device: deviceOf(req) });
  }
  return json({ ok: true, plan: p.data });
}

const IncomeInput = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.string().trim().min(1).max(30),
  kind: z.enum(INCOME_KINDS),
  from: z.string().trim().max(80).default(""),
  note: z.string().trim().max(200).default(""),
});

export async function handleIncome(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const v = await resolve(req, env);
  if (v.kind !== "app") return errorJson(v.kind === "sheet" ? 409 : 401, "not_app_account", v.kind === "sheet" ? "Your income comes from the Income tab of your sheet." : "Sign in first.");
  const rl = await sharedRateLimit(`income:${v.userId}`, 60, 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Slow down a little.");
  const body = await req.json().catch(() => null);
  if (req.method === "DELETE") {
    const p = z.strictObject({ row: z.number().int().min(2) }).safeParse(body);
    if (!p.success) return errorJson(400, "invalid");
    const { data } = await v.db.from("income").delete().eq("row_no", p.data.row).select("row_no");
    if (!data?.length) return errorJson(404, "not_found", "That income wasn't found.");
    await v.db.from("action_log").insert({ owner_id: v.userId, action: "income_delete", ok: true, summary: "Deleted an income entry", device: deviceOf(req) });
    return json({ ok: true });
  }
  const p = IncomeInput.safeParse(body);
  if (!p.success) return errorJson(400, "invalid_income", p.error.issues[0]?.message ?? "Check the income.");
  const amountP = toPaise(p.data.amount);
  if (Number.isNaN(amountP) || amountP <= 0 || amountP > 1e12) return errorJson(400, "invalid_income", "Enter the amount in rupees, like 25000.");
  const { data, error } = await v.db
    .from("income")
    .insert({ received_on: p.data.date, amount_paise: amountP, type: p.data.kind, from_name: p.data.from, note: p.data.note, source: "manual" })
    .select("row_no")
    .single();
  if (error || !data) return errorJson(502, "save_failed", "Couldn't save. Try again.");
  await v.db.from("action_log").insert({ owner_id: v.userId, action: "income_add", ok: true, summary: `Added income: ${p.data.kind}`, device: deviceOf(req) });
  return json({ ok: true, row: data.row_no });
}

/* ------------------------------------------------------------------ Accounts and balances */

/** Balances for whoever is looking (null = none yet). Owner: Upstash; accounts: user_state 'accounts'. */
export async function readAccounts(v: Viewer, store: Store): Promise<AccountsState | null> {
  if (v.kind === "sheet") return storedOnly(await store.accounts().catch(() => null));
  if (v.kind === "app") {
    const { data } = await v.db.from("user_state").select("value").eq("key", "accounts").maybeSingle();
    const p = AccountsStateSchema.safeParse(data?.value);
    return p.success ? storedOnly(p.data) : null;
  }
  return null;
}

/** GET/PUT /api/accounts — the whole list of accounts and balances (same edit rules as the budget). */
export async function handleAccounts(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer, store: Store = getStore(env)): Promise<Response> {
  const v = await resolve(req, env);
  if (req.method === "GET") {
    if (v.kind !== "sheet" && v.kind !== "app") return errorJson(401, "signed_out", "Sign in to see your balances.");
    return json({ ok: true, accounts: (await readAccounts(v, store)) ?? EMPTY_ACCOUNTS });
  }
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const canEdit = v.kind === "app" || (v.kind === "sheet" && (v.passcode || !!v.profile));
  if (!canEdit) return errorJson(401, "unauthorized", "Sign in (or unlock with your passcode) to change balances.");
  const rl = await sharedRateLimit(`accounts:${v.kind === "app" ? v.userId : "owner"}`, 30, 60_000, env);
  if (!rl.ok) return errorJson(429, "rate_limited", "Slow down a little.");
  const body = await req.json().catch(() => null);
  // Sheet balances are read from the sheet every time; only balances you typed (or from a statement) are stored.
  const sent = (body as { accounts?: unknown[] } | null)?.accounts;
  const own = Array.isArray(sent) ? sent.filter((a) => (a as { source?: string } | null)?.source !== "sheet") : sent;
  // Same-day answers you gave are kept when a save doesn't send them (e.g. a statement upload).
  const sentOrderings = (body as { orderings?: unknown } | null)?.orderings;
  // Same for people's currencies (Splits).
  const sentPeople = (body as { people?: unknown } | null)?.people;
  const prev = sentOrderings === undefined || sentPeople === undefined ? await readAccounts(v, store).catch(() => null) : null;
  const orderings = sentOrderings !== undefined ? sentOrderings : prev?.orderings;
  const people = sentPeople !== undefined ? sentPeople : prev?.people;
  const p = AccountsStateSchema.safeParse({ ...(body as object), accounts: own, version: 1, updatedAt: new Date().toISOString(), ...(orderings !== undefined ? { orderings } : {}), ...(people !== undefined ? { people } : {}) });
  if (!p.success) return errorJson(400, "invalid_accounts", p.error.issues[0]?.message ?? "Check the balances.");
  const clean = storedOnly(p.data)!;
  if (v.kind === "sheet") {
    await store.setAccounts(clean);
    await store.logAction({ action: "accounts_update", ok: true, summary: `Updated balances (${p.data.accounts.length} accounts)`, device: deviceOf(req) }).catch(() => {});
  } else if (v.kind === "app") {
    const { error } = await v.db.from("user_state").upsert({ owner_id: v.userId, key: "accounts", value: clean, updated_at: new Date().toISOString() });
    if (error) {
      // 23514 = the database doesn't allow the 'accounts' key yet (migration 0009 not applied).
      if ((error as { code?: string }).code === "23514") return errorJson(503, "accounts_not_ready", "Balances need a one-time update on our side. Try again later.");
      return errorJson(502, "save_failed", "Couldn't save your balances. Try again.");
    }
    await v.db.from("action_log").insert({ owner_id: v.userId, action: "accounts_update", ok: true, summary: `Updated balances (${p.data.accounts.length} accounts)`, device: deviceOf(req) });
  }
  return json({ ok: true, accounts: clean });
}
