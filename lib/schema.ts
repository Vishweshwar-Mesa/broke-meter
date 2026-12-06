/** Shape of the Apps Script doGet response (validated server-side in /api/transactions). */
import { z } from "zod";

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const row = z.object({ row: z.number().int().min(2), v: z.array(cell) });

export const SheetResponseSchema = z.object({
  ok: z.literal(true),
  fetchedAt: z.string(),
  writesEnabled: z.boolean(),
  transactions: z.array(row),
  income: z.object({ header: z.array(cell), rows: z.array(row) }),
  splits: z.array(
    row.extend({ f: z.object({ B: z.boolean(), E: z.boolean().optional(), F: z.boolean(), G: z.boolean(), I: z.boolean().optional(), K: z.boolean() }) }),
  ),
  pendingMirror: z.array(z.object({ row: z.number().int(), at: z.string(), F: z.number() })),
  /** The app's own write log (Apps Script AUDIT), newest first. Present once the updated script is deployed. */
  activity: z.array(z.record(z.string(), z.unknown())).optional(),
  /** Optional Balances tab (Instinct): Account | Type | Balance | As of | Source | Last 4. */
  balances: z.object({ header: z.array(cell), rows: z.array(row).max(60) }).optional(),
  transactionsMissing: z.boolean().optional(),
  incomeMissing: z.boolean().optional(),
  splitsMissing: z.boolean().optional(),
});

export type SheetResponse = z.infer<typeof SheetResponseSchema>;

/** Rows as the parser accepts them (cells may also be Date objects in tests / other sources). */
export type RawRow = { row: number; v: unknown[] };
export type RawSplitRow = RawRow & { f?: { B: boolean; F: boolean; G: boolean; K: boolean } };
export type RawSheet = {
  fetchedAt: string;
  writesEnabled: boolean;
  transactions: RawRow[];
  income: { header: unknown[]; rows: RawRow[] };
  splits: RawSplitRow[];
  pendingMirror: Array<{ row: number; at: string; F: number }>;
  balances?: { header: unknown[]; rows: RawRow[] };
  transactionsMissing?: boolean;
  incomeMissing?: boolean;
  splitsMissing?: boolean;
};
