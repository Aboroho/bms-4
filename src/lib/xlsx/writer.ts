/**
 * XLSX writer.
 *
 * Writes a real Office Open XML workbook: `[Content_Types].xml`, relationships,
 * a workbook, one worksheet per sheet, an inline string table (cells are written
 * as `inlineStr` so no shared-string part is needed), and — when the caller asks
 * for it — embedded images anchored to cells through a DrawingML drawing part.
 *
 * Why hand-written rather than a library: this repository already depends on
 * `fflate` for ZIP work and has no spreadsheet dependency. The product
 * import/export requirement needs *both* writing and extracting embedded images
 * with cell anchors, which the small pure-JS writers do not support and the
 * small readers do not expose. Keeping it here means the export format is
 * entirely under this codebase's control and adds no dependency.
 */

import { zipSync } from 'fflate';
import { XlsxError, type XlsxCell, type XlsxImage, type XlsxSheet, type XlsxWorkbook } from './types';
import { cellReference, escapeXmlAttribute, escapeXmlText } from './xml';

/** Excel limits a worksheet name to 31 characters and forbids these. */
const SHEET_NAME_INVALID = /[[\]:*?/\\]/g;
const MAX_SHEET_NAME_LENGTH = 31;

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const IMAGE_EXTENSIONS: Record<string, string> = { jpeg: 'jpeg', jpg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp' };

/** Column width used when a sheet does not declare one, in characters. */
const DEFAULT_COLUMN_WIDTH = 18;

export function normalizeSheetName(name: string, index: number, taken: Set<string>): string {
  const base = name.replace(SHEET_NAME_INVALID, ' ').trim().slice(0, MAX_SHEET_NAME_LENGTH) || `Sheet ${index + 1}`;
  let candidate = base;
  let counter = 2;
  const lower = (value: string) => value.toLowerCase();
  while (taken.has(lower(candidate))) {
    const suffix = ` (${counter})`;
    candidate = `${base.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
    counter += 1;
  }
  taken.add(lower(candidate));
  return candidate;
}

function cellXml(cell: XlsxCell, row: number, column: number): string {
  if (cell === null || cell === undefined) return '';
  const reference = cellReference(row, column);
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return '';
    return `<c r="${reference}"><v>${cell}</v></c>`;
  }
  if (typeof cell === 'boolean') {
    return `<c r="${reference}" t="b"><v>${cell ? 1 : 0}</v></c>`;
  }
  const text = String(cell);
  // Leading/trailing whitespace is significant in exported data; ask the
  // consumer to preserve it rather than silently trimming on round-trip.
  const preserve = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
  return `<c r="${reference}" t="inlineStr"><is><t${preserve}>${escapeXmlText(text)}</t></is></c>`;
}

function columnCount(sheet: XlsxSheet): number {
  let max = sheet.columnWidths?.length ?? 0;
  for (const row of sheet.rows) if (row.length > max) max = row.length;
  return max;
}

function worksheetXml(sheet: XlsxSheet, images: XlsxImage[], drawingRelId: string | null): string {
  const columns = columnCount(sheet);
  const widths: string[] = [];
  // Widen any column that carries an embedded image so the picture is visible.
  const imageColumns = new Map<number, number>();
  for (const image of images) {
    const current = imageColumns.get(image.column) ?? 0;
    imageColumns.set(image.column, Math.max(current, image.widthPx ?? 96));
  }
  for (let column = 0; column < columns; column += 1) {
    const declared = sheet.columnWidths?.[column];
    const fromImage = imageColumns.get(column);
    // ~7px per character column in the default font.
    const width = fromImage ? Math.max(declared ?? DEFAULT_COLUMN_WIDTH, Math.round(fromImage / 7) + 2) : (declared ?? undefined);
    if (width !== undefined) widths.push(`<col min="${column + 1}" max="${column + 1}" width="${width}" customWidth="1"/>`);
  }

  const rowHeights = new Map<number, number>();
  for (const image of images) {
    const current = rowHeights.get(image.row) ?? 0;
    // Pixels -> points (1px = 0.75pt), with a little breathing room.
    rowHeights.set(image.row, Math.max(current, Math.round(((image.heightPx ?? 96) + 6) * 0.75)));
  }

  const rows = sheet.rows
    .map((row, rowIndex) => {
      const height = rowHeights.get(rowIndex);
      const attributes = height ? ` ht="${height}" customHeight="1"` : '';
      const cells = row.map((cell, columnIndex) => cellXml(cell, rowIndex, columnIndex)).join('');
      return `<row r="${rowIndex + 1}"${attributes}>${cells}</row>`;
    })
    .join('');

  const sheetViews = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
  const cols = widths.length > 0 ? `<cols>${widths.join('')}</cols>` : '';
  const drawing = drawingRelId ? `<drawing r:id="${drawingRelId}"/>` : '';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    sheetViews +
    cols +
    `<sheetData>${rows}</sheetData>` +
    drawing +
    '</worksheet>'
  );
}

const EMU_PER_PIXEL = 9525;

function drawingXml(images: XlsxImage[], imageRelIds: string[]): string {
  const anchors = images
    .map((image, index) => {
      const widthEmu = Math.round((image.widthPx ?? 96) * EMU_PER_PIXEL);
      const heightEmu = Math.round((image.heightPx ?? 96) * EMU_PER_PIXEL);
      const name = escapeXmlAttribute(image.description ?? `Image ${index + 1}`);
      return (
        '<xdr:oneCellAnchor>' +
        `<xdr:from><xdr:col>${image.column}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${image.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:ext cx="${widthEmu}" cy="${heightEmu}"/>` +
        '<xdr:pic>' +
        '<xdr:nvPicPr>' +
        `<xdr:cNvPr id="${index + 1}" name="${name}" descr="${name}"/>` +
        '<xdr:cNvPicPr/>' +
        '</xdr:nvPicPr>' +
        '<xdr:blipFill>' +
        `<a:blip r:embed="${imageRelIds[index]}"/>` +
        '<a:stretch><a:fillRect/></a:stretch>' +
        '</xdr:blipFill>' +
        '<xdr:spPr>' +
        `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm>` +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
        '</xdr:spPr>' +
        '</xdr:pic>' +
        '<xdr:clientData/>' +
        '</xdr:oneCellAnchor>'
      );
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    anchors +
    '</xdr:wsDr>'
  );
}

function relationshipsXml(entries: Array<{ id: string; type: string; target: string }>): string {
  const body = entries
    .map((entry) => `<Relationship Id="${entry.id}" Type="${entry.type}" Target="${escapeXmlAttribute(entry.target)}"/>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

const REL = {
  officeDocument: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  worksheet: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet',
  drawing: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
};

/** Serialises a workbook to `.xlsx` bytes. */
export function writeXlsx(workbook: XlsxWorkbook): Uint8Array {
  if (!workbook || !Array.isArray(workbook.sheets) || workbook.sheets.length === 0) {
    throw new XlsxError('A workbook must contain at least one worksheet.');
  }
  if (workbook.sheets.length > 200) throw new XlsxError('A workbook may not contain more than 200 worksheets.');

  const files: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  const put = (path: string, content: string) => {
    files[path] = encoder.encode(content);
  };

  const takenNames = new Set<string>();
  const sheetNames = workbook.sheets.map((sheet, index) => normalizeSheetName(sheet.name, index, takenNames));

  // Group images per sheet so each sheet owns at most one drawing part.
  const imagesBySheet = new Map<number, XlsxImage[]>();
  for (const image of workbook.images ?? []) {
    if (!Number.isInteger(image.sheetIndex) || image.sheetIndex < 0 || image.sheetIndex >= workbook.sheets.length) continue;
    if (!(image.data instanceof Uint8Array) || image.data.byteLength === 0) continue;
    const list = imagesBySheet.get(image.sheetIndex) ?? [];
    list.push(image);
    imagesBySheet.set(image.sheetIndex, list);
  }

  const mediaTypes = new Set<string>();
  const sheetRelEntries: Array<{ id: string; type: string; target: string }> = [];
  const contentTypeOverrides: string[] = [];

  workbook.sheets.forEach((sheet, sheetIndex) => {
    const sheetNumber = sheetIndex + 1;
    const sheetImages = imagesBySheet.get(sheetIndex) ?? [];
    let drawingRelId: string | null = null;

    if (sheetImages.length > 0) {
      const drawingNumber = sheetNumber;
      const imageRelEntries: Array<{ id: string; type: string; target: string }> = [];
      const imageRelIds: string[] = [];
      sheetImages.forEach((image, imageIndex) => {
        const extension = IMAGE_EXTENSIONS[image.format] ?? 'png';
        const mediaIndex = `${sheetNumber}_${imageIndex + 1}`;
        const mediaPath = `xl/media/image${mediaIndex}.${extension}`;
        files[mediaPath] = image.data;
        mediaTypes.add(IMAGE_CONTENT_TYPES[extension] ?? 'image/png');
        const relId = `rId${imageIndex + 1}`;
        imageRelIds.push(relId);
        imageRelEntries.push({ id: relId, type: REL.image, target: `../media/image${mediaIndex}.${extension}` });
      });
      put(`xl/drawings/drawing${drawingNumber}.xml`, drawingXml(sheetImages, imageRelIds));
      put(`xl/drawings/_rels/drawing${drawingNumber}.xml.rels`, relationshipsXml(imageRelEntries));
      contentTypeOverrides.push(
        `<Override PartName="/xl/drawings/drawing${drawingNumber}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`,
      );
      put(
        `xl/worksheets/_rels/sheet${sheetNumber}.xml.rels`,
        relationshipsXml([{ id: 'rId1', type: REL.drawing, target: `../drawings/drawing${drawingNumber}.xml` }]),
      );
      drawingRelId = 'rId1';
    }

    put(`xl/worksheets/sheet${sheetNumber}.xml`, worksheetXml(sheet, sheetImages, drawingRelId));
    contentTypeOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${sheetNumber}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
    sheetRelEntries.push({ id: `rId${sheetNumber}`, type: REL.worksheet, target: `worksheets/sheet${sheetNumber}.xml` });
  });

  put(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<workbookPr/>' +
      '<bookViews><workbookView/></bookViews>' +
      '<sheets>' +
      sheetNames.map((name, index) => `<sheet name="${escapeXmlAttribute(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('') +
      '</sheets>' +
      '</workbook>',
  );
  put('xl/_rels/workbook.xml.rels', relationshipsXml(sheetRelEntries));

  const defaults = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    ...[...mediaTypes].map((contentType) => `<Default Extension="${contentType.split('/')[1].replace('jpeg', 'jpg')}" ContentType="${contentType}"/>`),
  ];
  put(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      defaults.join('') +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      contentTypeOverrides.join('') +
      '</Types>',
  );
  put('_rels/.rels', relationshipsXml([{ id: 'rId1', type: REL.officeDocument, target: 'xl/workbook.xml' }]));

  // `mtime` is fixed so the same data always produces byte-identical output.
  return zipSync(files, { level: 6, mtime: new Date('2000-01-01T00:00:00Z') });
}
