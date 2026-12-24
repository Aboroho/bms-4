/**
 * Shared types for the in-house XLSX reader/writer.
 *
 * This module is deliberately dependency-free beyond `fflate` (already a
 * dependency of this repository) for ZIP compression. See `./README.md`-style
 * notes in `./index.ts` for why the workbook format is written by hand.
 */

/** A single cell. Numbers stay numbers so a re-import keeps full precision. */
export type XlsxCell = string | number | boolean | null | undefined;

export type XlsxSheet = {
  name: string;
  rows: XlsxCell[][];
  /** Column widths in characters, optional. */
  columnWidths?: number[];
};

export type XlsxImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';

/** An image anchored to a cell on a sheet. */
export type XlsxImage = {
  /** Zero-based sheet index the image belongs to. */
  sheetIndex: number;
  /** Zero-based row index the image is anchored to (0 = first row). */
  row: number;
  /** Zero-based column index the image is anchored to. */
  column: number;
  data: Uint8Array;
  format: XlsxImageFormat;
  /** Optional alt text / description stored with the drawing. */
  description?: string;
  /** Display size in pixels; the cell it covers is sized to match. */
  widthPx?: number;
  heightPx?: number;
};

export type XlsxWorkbook = {
  sheets: XlsxSheet[];
  images?: XlsxImage[];
};

/** A cell as read back from a workbook. Formulas are returned as their text. */
export type XlsxReadCell = string | number | boolean | null;

export type XlsxReadSheet = {
  name: string;
  rows: XlsxReadCell[][];
};

/** An image extracted from a workbook, with the cell it was anchored to. */
export type XlsxReadImage = {
  sheetName: string;
  /** Zero-based row/column of the anchor cell, when it could be resolved. */
  row: number | null;
  column: number | null;
  /** The ZIP-internal media path, e.g. `xl/media/image1.png`. */
  path: string;
  format: XlsxImageFormat | 'unknown';
  data: Uint8Array;
  /** Alt text / description stored with the drawing, when present. */
  description: string | null;
};

export type XlsxReadWorkbook = {
  sheets: XlsxReadSheet[];
  images: XlsxReadImage[];
};

/** Raised for every malformed / unsupported workbook. Never leaks stack detail. */
export class XlsxError extends Error {
  readonly code: string;
  constructor(message: string, code = 'XLSX_INVALID') {
    super(message);
    this.name = 'XlsxError';
    this.code = code;
  }
}
