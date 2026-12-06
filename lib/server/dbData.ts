/**
 * An account's Supabase rows → the same SheetResponse shape the Apps Script returns, so the whole
 * app (parseSheet, rules, aggregations, every view) works unchanged for every account.
 * toSheetResponse is pure and tested; readAccountData runs the RLS-bound queries.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fromPaise } from "../money";
import type { SheetResponse } from "../schema";

export type ExpenseRow = {
  row_no: number;
  spent_on: string;
  amount_paise: number | null;
  amount_text: string | null;
  merchant: string;
  category: string;
  payment: string;
  notes: string;
  is_split: boolean;
  split_with: string;
  my_share_paise: number | null;
  excluded: "transfer" | "not_mine" | null;
};
export type IncomeRow = { row_no: number; received_on: string; amount_paise: number; type: string; from_name: string; note: string; expense_row: number | null };
export type SplitDbRow = {
  row_no: number;
  spent_on: string;
  person: string;
  description: string;
  direction: "owes me" | "i owe";
  share_paise: number;
  settled_paise: number;
  note: string;
  expense_row: number | null;
  paid_by: string;
  status: string;
};

export const INCOME_HEADER = ["Date", "Amount", "Type", "From", "Notes", "matched recovery (Transactions row)"];

export function toSheetResponse(d: { expenses: ExpenseRow[]; income: IncomeRow[]; splits: SplitDbRow[] }, now: Date): SheetResponse {
  return {
    ok: true,
    fetchedAt: now.toISOString(),
    writesEnabled: false, // sheet-style Splits writes are the owner's Apps Script path; accounts write via /api/expenses
    transactions: d.expenses.map((e) => ({
      row: e.row_no,
      v: [
        e.spent_on, // A date
        e.amount_paise === null ? (e.amount_text ?? "") : fromPaise(e.amount_paise), // B: rupees, or the foreign text (never converted)
        e.merchant, // C
        e.excluded === "transfer" ? "transfers" : e.category, // D
        e.payment, // E
        "", // F source email
        e.notes, // G (may carry [time HH:MM kind IST])
        e.is_split ? "Y" : "", // H
        e.split_with, // I
        e.my_share_paise === null ? "" : fromPaise(e.my_share_paise), // J my share
        "", "", "", // K L M
        "", // N raw merchant
        e.excluded === "not_mine" ? "excluded - not mine" : "", // O attribution
      ],
    })),
    income: {
      header: INCOME_HEADER,
      rows: d.income.map((r) => ({ row: r.row_no, v: [r.received_on, fromPaise(r.amount_paise), r.type, r.from_name, r.note, r.expense_row ?? ""] })),
    },
    splits: d.splits.map((s) => ({
      row: s.row_no,
      v: [s.spent_on, s.person, s.description, s.direction, fromPaise(s.share_paise), fromPaise(s.settled_paise), fromPaise(s.share_paise - s.settled_paise), s.expense_row ?? "", s.note, s.paid_by, s.status],
      f: { B: false, E: false, F: false, G: false, I: false, K: false },
    })),
    pendingMirror: [],
  };
}

const EXPENSE_COLS = "row_no, spent_on, amount_paise, amount_text, merchant, category, payment, notes, is_split, split_with, my_share_paise, excluded";

/** Supabase returns at most 1,000 rows per request: page through until a short page comes back. */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error("db_read_failed");
    out.push(...(data ?? []));
    if (!data || data.length < size) return out;
    if (from > 200_000) throw new Error("db_too_many_rows"); // hard stop, never loop forever
  }
}

export async function readAccountData(db: SupabaseClient, now: Date): Promise<SheetResponse> {
  const [expenses, income, splits] = await Promise.all([
    fetchAll<ExpenseRow>((a, b) => db.from("expenses").select(EXPENSE_COLS).order("row_no").range(a, b) as never),
    fetchAll<IncomeRow>((a, b) => db.from("income").select("row_no, received_on, amount_paise, type, from_name, note, expense_row").order("row_no").range(a, b) as never),
    fetchAll<SplitDbRow>((a, b) => db.from("split_rows").select("row_no, spent_on, person, description, direction, share_paise, settled_paise, note, expense_row, paid_by, status").order("row_no").range(a, b) as never),
  ]);
  return toSheetResponse({ expenses, income, splits }, now);
}
