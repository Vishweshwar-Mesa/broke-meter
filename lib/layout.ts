/**
 * Column positions (read by position, never by header name). Spec §5.
 * Splits A, C, H, I are NOT described by the spec: the values below are ASSUMPTIONS used by the
 * synthetic fixture until step 8 reads the live header (read-only) and records the real layout in
 * CONTEXT.md. Change them here only; every rule reads columns through these constants.
 */
export const TX = {
  date: 0, // A
  amount: 1, // B (positive = out)
  merchant: 2, // C (normalised)
  category: 3, // D
  payment: 4, // E
  sourceEmail: 5, // F
  notes: 6, // G
  split: 7, // H (Y/N/blank)
  splitWith: 8, // I
  hisShare: 9, // J (my actual share on a split)
  recoverable: 10, // K
  recovered: 11, // L
  recoveryStatus: 12, // M
  rawMerchant: 13, // N
  attribution: 14, // O
} as const;

export const SP = {
  date: 0, // A — verified live: expense date
  name: 1, // B — person name (app-editable)
  description: 2, // C — verified live: event description
  direction: 3, // D — "i owe" or anything else (owed to me)
  share: 4, // E — this person's share
  settled: 5, // F — settled so far (app-editable)
  balance: 6, // G — balance (app-editable unless a formula)
  link: 7, // H — verified live: Transactions sheet row number of the original bill
  note: 8, // I — verified live 2026-11-14: free-text note per share (e.g. "1 of 8 strips others kept; Rs 100/strip")
  paidBy: 9, // J — original payer
  status: 10, // K — pending / partially paid / paid (app-editable)
} as const;

export const SPLITS_COLS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"] as const;
export type SplitsCol = (typeof SPLITS_COLS)[number];
