/**
 * /api/expenses for accounts whose data lives in Supabase (data_source 'app'). RLS limits every query to
 * the signed-in user's rows; the sheet owner's data never goes through here (the sheet is read-only to
 * accounts and written only by Instinct + the Splits actions). Every change is appended to action_log.
 */
import { z } from "zod";
import { toPaise } from "../money";
import { merchantKey } from "../importParse";
import { BROTHERS, TRANSFERS, isKnownCategory } from "../categories";
import { getEnv, type ServerEnv } from "./env";
import { deviceOf, errorJson, json, sameOrigin } from "./http";
import { sharedRateLimit } from "./rateLimit";
import { resolveViewer, type ViewerResolver } from "./viewer";
import { markActive } from "./pilotHandlers";

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const clean = (max: number) => z.string().trim().max(max).refine((s) => !/[\u0000-\u0008\u000b-\u001f]/.test(s), "Remove special characters");

export const ExpenseInput = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  /** Rupees as typed ("1,250.50"); or a foreign amount kept as text ("USD 23.60"), never converted. */
  amount: z.string().trim().min(1, "Enter an amount").max(40),
  merchant: clean(120).pipe(z.string().min(1, "Where did you spend?")),
  category: z.string().trim().toLowerCase().max(60),
  payment: clean(80).default(""),
  notes: clean(400).default(""),
  /** Optional time the payment happened (24-hour IST); stored as a verified [time HH:MM transaction IST] token. */
  time: z.string().regex(TIME, "Use 24-hour time like 13:05").optional().or(z.literal("").transform(() => undefined)),
  excluded: z.enum(["transfer", "not_mine"]).nullable().default(null),
});

type Parsed = z.infer<typeof ExpenseInput>;

/** Input → DB columns. Exported for tests. */
/** Removes typed [time …] tags, repeating until none are left (a nested tag can't survive one pass). */
export function stripTimeTokens(notes: string): string {
  let prev: string, out = notes;
  do {
    prev = out;
    out = out.replace(/\[\s*time(?![a-z])[^\]]*\]/gi, "");
  } while (out !== prev);
  return out.trim();
}

export function toRow(x: Parsed, opts: { keepTimeTokens?: boolean } = {}): Record<string, unknown> | { error: string } {
  const [y, m, d] = x.date.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) return { error: "Pick a real date" };
  let amount_paise: number | null = toPaise(x.amount);
  let amount_text: string | null = null;
  if (Number.isNaN(amount_paise)) {
    // Foreign text: a currency code or symbol, then a number with normal digit grouping, above zero.
    if (!/^(?:[A-Z]{3} ?|[$€£¥] ?)\d{1,3}(?:,?\d{2,3})*(?:\.\d+)?$/i.test(x.amount) || !(Number(x.amount.replace(/^[^\d]+/, "").replace(/,/g, "")) > 0)) return { error: "Enter the amount in rupees, like 250 or 1,250.50" };
    amount_paise = null;
    amount_text = x.amount.toUpperCase();
  } else if (amount_paise <= 0) return { error: "The amount must be more than zero" };
  else if (amount_paise > 1_00_00_000_00) return { error: "That amount looks too large" };
  // Transfers / brother's are expressed through `excluded`, not as spending categories.
  const category = isKnownCategory(x.category) && x.category !== TRANSFERS && x.category !== BROTHERS ? x.category : "other";
  // Strip any time token the user typed into notes; the time field is the only source.
  // (Imports from a Broke Meter sheet keep their verified tokens; Trends only trusts the strict form anyway.)
  let notes = opts.keepTimeTokens && !x.time ? x.notes.trim() : stripTimeTokens(x.notes);
  if (x.time) notes = `${notes} [time ${x.time} transaction IST]`.trim();
  return { spent_on: x.date, amount_paise, amount_text, merchant: x.merchant, category, payment: x.payment, notes, excluded: x.excluded };
}

async function appViewer(req: Request, env: ServerEnv, resolve: ViewerResolver) {
  const v = await resolve(req, env);
  if (v.kind === "app") return v;
  return null;
}

/** POST {expense} create · PATCH {row, expense} update · DELETE {row} */
export async function handleExpenses(req: Request, env: ServerEnv = getEnv(), resolve: ViewerResolver = resolveViewer): Promise<Response> {
  if (!sameOrigin(req)) return errorJson(403, "csrf", "Request blocked");
  const v = await appViewer(req, env, resolve);
  if (!v) return errorJson(403, "not_app_account", "Expenses in this account come from the Google Sheet.");
  const rl = await sharedRateLimit(`expenses:${v.userId}`, 60, 60_000, env); // per account (carrier NAT)
  if (!rl.ok) return errorJson(429, "rate_limited", "Slow down a little.", { retryAfterS: rl.retryAfterS });
  const body = await req.json().catch(() => null);
  const device = deviceOf(req);
  const log = (action: string, ok: boolean, summary: string, detail?: unknown) =>
    v.db.from("action_log").insert({ owner_id: v.userId, action, ok, summary, detail: detail ?? null, device }).then(() => undefined, () => undefined);

  if (req.method === "DELETE") {
    const p = z.strictObject({ row: z.number().int().min(2) }).safeParse(body);
    if (!p.success) return errorJson(400, "invalid_request");
    const { data, error } = await v.db.from("expenses").delete().eq("row_no", p.data.row).select("merchant, amount_paise, amount_text, spent_on");
    if (error || !data?.length) return errorJson(404, "not_found", "That expense wasn't found.");
    await log("expense_delete", true, `Deleted ${data[0]!.merchant}`, { row: p.data.row, before: data[0] });
    return json({ ok: true });
  }

  const p =
    req.method === "PATCH"
      ? z.strictObject({ row: z.number().int().min(2), expense: ExpenseInput }).safeParse(body)
      : z.strictObject({ expense: ExpenseInput }).safeParse(body);
  if (!p.success) return errorJson(400, "invalid_expense", p.error.issues[0]?.message ?? "Check the expense.");
  const row = toRow(p.data.expense);
  if ("error" in row) return errorJson(400, "invalid_expense", row.error as string);

  if (req.method === "PATCH") {
    const rowNo = (p.data as unknown as { row: number }).row;
    const { data: before } = await v.db.from("expenses").select("spent_on, amount_paise, amount_text, merchant, category, payment, notes, excluded").eq("row_no", rowNo).maybeSingle();
    if (!before) return errorJson(404, "not_found", "That expense wasn't found.");
    const { error } = await v.db.from("expenses").update(row).eq("row_no", rowNo);
    if (error) return errorJson(502, "save_failed", "Couldn't save. Try again.");
    // Feedback loop: a category change teaches this user's next import (merchant → category).
    if (before.category !== row.category && row.category !== "other") {
      const key = merchantKey(String(row.merchant));
      if (key.length >= 2) {
        const { data: prev } = await v.db.from("category_rules").select("hits").eq("merchant_key", key).maybeSingle();
        await v.db.from("category_rules").upsert({ owner_id: v.userId, merchant_key: key, category: row.category, hits: (prev?.hits ?? 0) + 1, updated_at: new Date().toISOString() });
        await log("rule_learned", true, `Learned: ${row.merchant} → ${row.category}`, { key, from: before.category, to: row.category });
      }
    }
    await log("expense_update", true, `Edited ${row.merchant}`, { row: rowNo, before, after: row });
    return json({ ok: true, row: rowNo });
  }
  const { data, error } = await v.db.from("expenses").insert(row).select("row_no").single();
  if (error || !data) return errorJson(502, "save_failed", "Couldn't save. Try again.");
  await log("expense_add", true, `Added ${row.merchant}`, { row: data.row_no, after: row });
  await markActive(env, v.userId);
  return json({ ok: true, row: data.row_no });
}
