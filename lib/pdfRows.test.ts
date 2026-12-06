import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractPdfItems, guessStatementKind, itemsToRows, PdfPasswordError, type PdfJs } from "./pdfRows";
import { findHeader, guessMapping, toImportRows } from "./importParse";

type Line = Array<[number, string]>; // [x, text]

/** A synthetic bank statement PDF: preamble, a header, rows (one with a wrapped narration), a 2nd page with a repeated header. */
async function statementPdf(pages: Line[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([600, 800]);
    lines.forEach((line, i) => {
      for (const [x, text] of line) {
        // Right-align numbers to their column's right edge, like bank statements do.
        const w = font.widthOfTextAtSize(text, 9);
        const xx = /^[\d,.]+( Cr)?$/.test(text) ? x - w : x;
        page.drawText(text, { x: xx, y: 760 - i * 14, size: 9, font });
      }
    });
  }
  return doc.save();
}

const HEADER: Line = [[40, "Date"], [110, "Narration"], [400, "Withdrawal Amt."], [480, "Deposit Amt."], [560, "Balance"]];
// Right edges for numeric columns: header "Withdrawal Amt." starts at 400 (~65pt wide) → right ≈ 465; deposit ≈ 540; balance ≈ 595.
const R = { wd: 465, dep: 538, bal: 594 };

async function loadPdfjs(): Promise<PdfJs> {
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs;
  return pdfjs;
}

describe("statement PDF → rows → expenses", () => {
  it("rebuilds the table, joins wrapped narrations, skips repeated headers and totals", async () => {
    const bytes = await statementPdf([
      [
        [[40, "HSBC India – Statement of account"]],
        [[40, "Account XXXX1234"]],
        HEADER,
        [[40, "01/11/2026"], [110, "UPI/5334/SWIGGY LIMITED/"], [R.wd, "412.00"], [R.bal, "9,588.00"]],
        [[110, "swiggy@axl/Payment"]],
        [[40, "02/11/2026"], [110, "SALARY NOV 2026"], [R.dep, "85,000.00"], [R.bal, "94,588.00"]],
        [[40, "03/11/2026"], [110, "ATM WDL KORAMANGALA"], [R.wd, "2,000.00"], [R.bal, "92,588.00"]],
      ],
      [
        HEADER,
        [[40, "05/11/2026"], [110, "POS 4111XXXX DECATHLON BLR"], [R.wd, "1,299.00"], [R.bal, "91,289.00"]],
        [[110, "Total"], [R.wd, "3,711.00"], [R.dep, "85,000.00"]],
      ],
    ]);
    const { items, text } = await extractPdfItems(await loadPdfjs(), bytes);
    expect(guessStatementKind(text)).toBe("bank");
    const { rows, headerFound } = itemsToRows(items);
    expect(headerFound).toBe(true);
    expect(rows[0]).toEqual(["Date", "Narration", "Withdrawal Amt.", "Deposit Amt.", "Balance"]);
    expect(rows.slice(1).map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      ["01/11/2026", "UPI/5334/SWIGGY LIMITED/ swiggy@axl/Payment", "412.00", ""],
      ["02/11/2026", "SALARY NOV 2026", "", "85,000.00"],
      ["03/11/2026", "ATM WDL KORAMANGALA", "2,000.00", ""],
      ["05/11/2026", "POS 4111XXXX DECATHLON BLR", "1,299.00", ""],
    ]);
    const h = findHeader(rows);
    const p = toImportRows(rows, h, guessMapping(rows[h]!), { negativeIsSpend: true, kind: "bank" });
    expect(p.rows.map((r) => [r.date, r.amount, r.payment])).toEqual([
      ["2026-11-01", "412.00", "UPI"],
      ["2026-11-05", "1,299.00", "Debit card"],
    ]);
    expect([p.skippedIncoming, p.skippedCash]).toEqual([1, 1]);
  }, 30000);

  it("credit-card statement: Cr lines skipped, the rest are Credit card", async () => {
    const bytes = await statementPdf([
      [
        [[40, "Axis Bank Credit Card Statement"], [400, "Total Amount Due"]],
        [[40, "Date"], [110, "Transaction Details"], [470, "Amount (Rs.)"]],
        [[40, "04/11/2026"], [110, "AMAZON PAY INDIA"], [530, "1,299.00"]],
        [[40, "06/11/2026"], [110, "PAYMENT RECEIVED - THANK YOU"], [530, "5,000.00 Cr"]],
      ],
    ]);
    const { items, text } = await extractPdfItems(await loadPdfjs(), bytes);
    const kind = guessStatementKind(text);
    expect(kind).toBe("credit");
    const { rows } = itemsToRows(items);
    const h = findHeader(rows);
    const p = toImportRows(rows, h, guessMapping(rows[h]!), { negativeIsSpend: false, kind });
    expect(p.rows.map((r) => [r.merchant, r.amount, r.payment, r.category])).toEqual([["AMAZON PAY INDIA", "1,299.00", "Credit card", "shopping"]]);
    expect(p.skippedIncoming).toBe(1);
  }, 30000);

  it("a scanned PDF (no text) finds no header instead of guessing", () => {
    expect(itemsToRows([]).headerFound).toBe(false);
  });

  it("password-locked PDFs ask for the password", async () => {
    const pdfjs: PdfJs = { getDocument: () => ({ promise: Promise.reject(Object.assign(new Error("x"), { name: "PasswordException", code: 1 })) }) };
    await expect(extractPdfItems(pdfjs, new Uint8Array())).rejects.toBeInstanceOf(PdfPasswordError);
    const wrong: PdfJs = { getDocument: () => ({ promise: Promise.reject(Object.assign(new Error("x"), { name: "PasswordException", code: 2 })) }) };
    await expect(extractPdfItems(wrong, new Uint8Array(), "nope")).rejects.toMatchObject({ wrong: true });
  });
});
