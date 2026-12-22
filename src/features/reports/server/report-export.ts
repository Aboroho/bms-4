import 'server-only';

import { zipSync, strToU8 } from 'fflate';
import type { ReportResult } from '@/features/reports/application/report-engine';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

/**
 * Exports (spec 3: CSV or Excel, respecting the current filters).
 *
 * Everything here is pure: it turns a finished ReportResult into bytes, so the
 * same code serves the synchronous route and a background job. Excel is a real
 * .xlsx (an OOXML zip), not a CSV with a different extension, and the printing
 * sheets can also come out as a paginated PDF.
 */

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

/** Values as they should be written to a spreadsheet: money stays numeric. */
function rowValues(result: ReportResult, row: Record<string, string | number | null>): Array<string | number | null> {
  return result.table.columns.map((column) => {
    const value = row[column.key];
    if (value === null || value === undefined) return null;
    if (column.money) return Number(value);
    return value;
  });
}

export function reportFileName(result: ReportResult, range: { from: string; to: string }, format: ExportFormat): string {
  return `${result.definition.slug}-${range.from}-to-${range.to}.${format}`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function toCsv(result: ReportResult, range: { from: string; to: string }): string {
  const lines: string[] = [];
  lines.push(csvEscape(result.definition.title));
  lines.push(csvEscape(`Period: ${range.from} to ${range.to}`));
  lines.push('');
  lines.push(result.table.columns.map((column) => csvEscape(column.label)).join(','));
  for (const row of result.table.rows) {
    lines.push(
      result.table.columns
        .map((column) => {
          const value = row[column.key];
          if (value === null || value === undefined) return '';
          const text = column.money && typeof value === 'string' ? formatMoney(value) : String(value);
          return csvEscape(text);
        })
        .join(','),
    );
  }
  if (result.table.totals && result.table.showTotals !== false) {
    lines.push(
      result.table.columns
        .map((column) => {
          const value = result.table.totals?.[column.key];
          if (value === null || value === undefined) return '';
          const text = column.money && typeof value === 'string' ? formatMoney(value) : String(value);
          return csvEscape(text);
        })
        .join(','),
    );
  }
  if (result.table.note) {
    lines.push('');
    lines.push(csvEscape(result.table.note));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// XLSX (minimal OOXML writer: one sheet, a header row, an optional totals row)
// ---------------------------------------------------------------------------

function xmlEscape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function columnLetter(index: number): string {
  let letters = '';
  let n = index + 1;
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

type SheetCell = { value: string | number | null; money?: boolean; bold?: boolean };

function sheetXml(rows: SheetCell[][]): string {
  const body = rows
    .map((cells, rowIndex) => {
      const r = rowIndex + 1;
      const cellsXml = cells
        .map((cell, columnIndex) => {
          if (cell.value === null) return '';
          const ref = `${columnLetter(columnIndex)}${r}`;
          const style = cell.bold ? (cell.money ? ' s="3"' : ' s="1"') : cell.money ? ' s="2"' : '';
          if (typeof cell.value === 'number') {
            return `<c r="${ref}"${style}><v>${cell.value}</v></c>`;
          }
          return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.value)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r}">${cellsXml}</row>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

export function toXlsx(result: ReportResult, range: { from: string; to: string }): Uint8Array {
  const rows: SheetCell[][] = [];
  rows.push([{ value: result.definition.title, bold: true }]);
  rows.push([{ value: `Period: ${range.from} to ${range.to}` }]);
  rows.push([]);
  rows.push(result.table.columns.map((column) => ({ value: column.label, bold: true })));
  for (const row of result.table.rows) {
    const values = rowValues(result, row);
    rows.push(result.table.columns.map((column, index) => ({ value: values[index] ?? null, money: column.money })));
  }
  if (result.table.totals && result.table.showTotals !== false) {
    rows.push(
      result.table.columns.map((column) => {
        const value = result.table.totals?.[column.key];
        return { value: value === null || value === undefined ? null : column.money ? Number(value) : value, money: column.money, bold: true };
      }),
    );
  }
  if (result.table.note) {
    rows.push([]);
    rows.push([{ value: result.table.note }]);
  }

  const sheet = sheetXml(rows);
  const sheetCount = 1;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEscape(result.definition.title.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    'xl/styles.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="4"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1" applyFont="1"/><xf numFmtId="164" fontId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" applyNumberFormat="1" applyFont="1"/></cellXfs></styleSheet>`,
    ),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  };
  void sheetCount;
  return zipSync(files);
}

// ---------------------------------------------------------------------------
// PDF (a small text-only writer for printable sheets)
// ---------------------------------------------------------------------------

/**
 * A minimal PDF: landscape A4, Helvetica, one line per row, clipped to the
 * printable width. Enough for a packing sheet someone can pin to the wall,
 * without pulling in a PDF dependency for the whole app.
 */
export function toPdf(result: ReportResult, range: { from: string; to: string }): Uint8Array {
  const pageWidth = 842;
  const pageHeight = 595;
  const margin = 32;
  const rowHeight = 15;
  const usable = pageWidth - margin * 2;
  const columns = result.table.columns;
  // Give money and numeric columns a fixed width, share the rest evenly.
  const widths = columns.map((column) => (column.numeric ? 74 : Math.max(70, Math.floor((usable - columns.filter((c) => c.numeric).length * 74) / Math.max(1, columns.filter((c) => !c.numeric).length)))));
  const scale = Math.min(1, usable / widths.reduce((sum, width) => sum + width, 0));
  const colWidths = widths.map((width) => width * scale);

  type Line = { text: string; size: number; bold?: boolean };
  const lines: Line[] = [];
  const header: Line = { text: result.definition.title, size: 14, bold: true };
  lines.push(header);
  lines.push({ text: `Period ${range.from} to ${range.to}`, size: 9 });
  lines.push({ text: '', size: 6 });

  const clip = (text: string, width: number, size: number) => {
    // Helvetica averages ~0.52em per character.
    const maxChars = Math.max(3, Math.floor(width / (size * 0.52)));
    return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
  };
  const renderRow = (cells: Array<string | null>, size: number, bold = false) => {
    let x = margin;
    const parts: Array<{ x: number; text: string }> = [];
    cells.forEach((cell, index) => {
      const width = colWidths[index] ?? 70;
      if (cell) parts.push({ x, text: clip(cell, width, size) });
      x += width;
    });
    lines.push({ text: parts.map((part) => `${part.x}:${part.text}`).join('\u0000'), size, bold });
  };

  renderRow(
    columns.map((column) => column.label),
    8,
    true,
  );
  lines.push({ text: '', size: 4 });
  for (const row of result.table.rows) {
    renderRow(
      columns.map((column) => {
        const value = row[column.key];
        if (value === null || value === undefined) return '';
        if (column.money && typeof value === 'string') return formatMoney(value);
        return String(value);
      }),
      8,
    );
  }
  if (result.table.totals && result.table.showTotals !== false) {
    lines.push({ text: '', size: 3 });
    renderRow(
      columns.map((column) => {
        const value = result.table.totals?.[column.key];
        if (value === null || value === undefined) return '';
        if (column.money && typeof value === 'string') return formatMoney(value);
        return String(value);
      }),
      8,
      true,
    );
  }

  const perPage = Math.floor((pageHeight - margin * 2) / rowHeight);
  const pages: Line[][] = [];
  for (let index = 0; index < lines.length; index += perPage) pages.push(lines.slice(index, index + perPage));

  const pdfEscape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const contentFor = (page: Line[]) => {
    let y = pageHeight - margin;
    const body = page
      .map((line) => {
        if (!line.text) {
          y -= line.size + 3;
          return '';
        }
        const font = line.bold ? '/F2' : '/F1';
        const segments = line.text.includes('\u0000') ? line.text.split('\u0000') : [`${margin}:${line.text}`];
        const text = segments
          .map((segment) => {
            const separator = segment.indexOf(':');
            const x = Number(segment.slice(0, separator));
            const value = segment.slice(separator + 1);
            return `1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscape(value)}) Tj`;
          })
          .join('\n');
        y -= rowHeight;
        return `BT ${font} ${line.size} Tf\n${text}\nET`;
      })
      .join('\n');
    return body;
  };

  const objects: string[] = [];
  const pageIds = pages.map((_, index) => 4 + index * 2);
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  pages.forEach((page, index) => {
    const content = contentFor(page);
    const contentId = 5 + index * 2;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  // Byte-safe for the PDF structure above: every character is Latin-1.
  const bytes = new Uint8Array(pdf.length);
  for (let index = 0; index < pdf.length; index += 1) bytes[index] = pdf.charCodeAt(index) & 0xff;
  return bytes;
}

export function contentTypeOf(format: ExportFormat): string {
  if (format === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (format === 'pdf') return 'application/pdf';
  return 'text/csv; charset=utf-8';
}

export function exportBytes(result: ReportResult, range: { from: string; to: string }, format: ExportFormat): Uint8Array | string {
  if (format === 'xlsx') return toXlsx(result, range);
  if (format === 'pdf') return toPdf(result, range);
  return `\uFEFF${toCsv(result, range)}`;
}

/** Exports beyond this many rows are handed to the background worker. */
export const BACKGROUND_EXPORT_ROW_LIMIT = 5000;

export function needsBackgroundExport(result: ReportResult): boolean {
  return result.table.rows.length > BACKGROUND_EXPORT_ROW_LIMIT;
}
