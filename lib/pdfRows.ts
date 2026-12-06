/**
 * Bank/card statement PDF → table rows, so PDFs go through the same import pipeline as CSV/Excel
 * (header detection, column mapping, money in vs out, duplicates). Runs in the browser: the file and
 * its password never leave the device.
 *
 * How: read each text item's position (PDF.js), group items into lines by their vertical position,
 * find the header line (Date + Description + Amount/Withdrawal), and use the header's column positions
 * to place every later cell (numbers by their right edge, text by its left edge). Lines with no date
 * and no amount continue the previous line's description (wrapped narrations); repeated headers on
 * later pages are dropped. Scanned (image-only) PDFs have no text: we say so instead of guessing.
 */
import { guessMapping, parseImportDate, type StatementKind } from "./importParse";

export type PdfItem = { str: string; x: number; y: number; w: number; page: number };
type Cell = { text: string; x0: number; x1: number };

const NUMERIC = /^[-(]?(?:₹|rs\.?|inr)?\s?[\d,]+(?:\.\d{1,2})?\)?(?:\s?(?:cr|dr)\.?)?$/i;

/** Items on one line, left to right, merged into cells where they nearly touch. */
function lineCells(items: PdfItem[]): Cell[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const cells: Cell[] = [];
  for (const it of sorted) {
    const s = it.str.replace(/\s+/g, " ");
    if (!s.trim()) continue;
    const last = cells[cells.length - 1];
    const gap = last ? it.x - last.x1 : Infinity;
    if (last && gap < 4) {
      last.text = (last.text + (gap > 0.8 && !last.text.endsWith(" ") && !s.startsWith(" ") ? " " : "") + s).replace(/\s+/g, " ");
      last.x1 = Math.max(last.x1, it.x + it.w);
    } else cells.push({ text: s.trim(), x0: it.x, x1: it.x + it.w });
  }
  for (const c of cells) c.text = c.text.trim();
  return cells.filter((c) => c.text);
}

/** Group items into lines (same page, y within 2.5pt), top to bottom. */
function toLines(items: PdfItem[]): Cell[][] {
  const byPage = new Map<number, PdfItem[]>();
  for (const it of items) byPage.set(it.page, [...(byPage.get(it.page) ?? []), it]);
  const lines: Cell[][] = [];
  for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
    const its = byPage.get(page)!.sort((a, b) => b.y - a.y || a.x - b.x);
    let cur: PdfItem[] = [];
    let y = Infinity;
    for (const it of its) {
      if (cur.length && Math.abs(it.y - y) > 2.5) {
        lines.push(lineCells(cur));
        cur = [];
      }
      if (!cur.length) y = it.y;
      cur.push(it);
    }
    if (cur.length) lines.push(lineCells(cur));
  }
  return lines.filter((l) => l.length);
}

const isHeader = (cells: Cell[]) => {
  const m = guessMapping(cells.map((c) => c.text));
  return m.date !== undefined && m.merchant !== undefined && (m.amount !== undefined || m.debit !== undefined);
};

export function itemsToRows(items: PdfItem[]): { rows: string[][]; headerFound: boolean } {
  const lines = toLines(items);
  const hi = lines.findIndex(isHeader);
  if (hi < 0) return { rows: lines.map((l) => l.map((c) => c.text)), headerFound: false };
  const header = lines[hi]!;
  const headerTexts = header.map((c) => c.text);
  const m = guessMapping(headerTexts);
  const amountCols = new Set([m.amount, m.debit, m.credit].filter((x): x is number => x !== undefined));
  const out: string[][] = [headerTexts];

  for (const line of lines.slice(hi + 1)) {
    if (isHeader(line)) continue; // repeated header on the next page
    const row = headerTexts.map(() => "");
    for (const c of line) {
      const numeric = NUMERIC.test(c.text);
      let best = 0;
      let bestD = Infinity;
      header.forEach((h, i) => {
        const d = numeric ? Math.abs(h.x1 - c.x1) : c.x0 >= h.x0 - 2 && c.x0 < (header[i + 1]?.x0 ?? Infinity) - 2 ? 0 : Math.abs(h.x0 - c.x0);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      row[best] = row[best] ? `${row[best]} ${c.text}` : c.text;
    }
    const hasDate = m.date !== undefined && !!parseImportDate(row[m.date]!);
    const hasAmount = [...amountCols].some((i) => row[i] && NUMERIC.test(row[i]!));
    if (!hasDate) {
      // A wrapped description continues the line above; a dateless line with amounts (totals) is dropped.
      const prev = out[out.length - 1];
      if (!hasAmount && prev && prev !== out[0] && m.merchant !== undefined) {
        const extra = row.filter(Boolean).join(" ");
        if (extra && !/^(page \d|opening balance|closing balance|total|statement summary)/i.test(extra)) prev[m.merchant] = `${prev[m.merchant]} ${extra}`.trim();
      }
      continue;
    }
    out.push(row);
  }
  return { rows: out, headerFound: true };
}

/** A credit-card statement (every line is a card spend) or a bank-account statement. */
export function guessStatementKind(text: string): StatementKind {
  return /credit\s*card|card\s*statement|minimum\s*amount\s*due|total\s*amount\s*due/i.test(text) ? "credit" : "bank";
}

/** Minimal PDF.js surface we use (injected so tests can pass the Node build). */
export type PdfJs = {
  getDocument: (src: { data: Uint8Array; password?: string; isEvalSupported?: boolean }) => { promise: Promise<PdfDoc> };
};
type PdfDoc = { numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: Array<{ str?: string; transform?: number[]; width?: number }> }> }> };

export class PdfPasswordError extends Error {
  constructor(public wrong: boolean) {
    super(wrong ? "wrong_password" : "needs_password");
  }
}

/** Reads every page's text positions. Throws PdfPasswordError when the PDF is locked. */
export async function extractPdfItems(pdfjs: PdfJs, data: Uint8Array, password?: string): Promise<{ items: PdfItem[]; text: string }> {
  let doc: PdfDoc;
  try {
    doc = await pdfjs.getDocument({ data, password, isEvalSupported: false }).promise;
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err?.name === "PasswordException") throw new PdfPasswordError(err.code === 2);
    throw e;
  }
  const items: PdfItem[] = [];
  const texts: string[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, 60); n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    for (const it of content.items) {
      if (typeof it.str !== "string" || !it.transform) continue;
      items.push({ str: it.str, x: it.transform[4]!, y: it.transform[5]!, w: it.width ?? 0, page: n });
      texts.push(it.str);
    }
  }
  return { items, text: texts.join(" ") };
}
