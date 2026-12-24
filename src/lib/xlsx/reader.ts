/**
 * XLSX reader.
 *
 * Reads back what `./writer.ts` produces, plus the common shapes a spreadsheet
 * application writes instead: shared strings, `str`/`inlineStr`/`b`/`n`/`e`
 * cell types, sparse rows and columns, and both `oneCellAnchor` and
 * `twoCellAnchor` image placements.
 *
 * Everything here treats the file as untrusted input. Size, entry count and
 * decompressed byte limits are enforced before anything is parsed, so a zip
 * bomb cannot exhaust the server. No external relationship is ever followed —
 * only parts already inside the archive are read.
 */

import { unzipSync } from 'fflate';
import { XlsxError, type XlsxImageFormat, type XlsxReadCell, type XlsxReadImage, type XlsxReadSheet, type XlsxReadWorkbook } from './types';
import {
  child,
  childrenNamed,
  columnIndexFromReference,
  descendants,
  deepText,
  parseXml,
  type XmlElement,
} from './xml';

export type XlsxReadLimits = {
  /** Maximum accepted size of the uploaded file. */
  maxBytes?: number;
  /** Maximum number of entries in the archive. */
  maxEntries?: number;
  /** Maximum total decompressed size (zip-bomb protection). */
  maxUncompressedBytes?: number;
  /** Maximum number of sheets. */
  maxSheets?: number;
  /** Maximum number of rows read from a single sheet. */
  maxRowsPerSheet?: number;
  /** Maximum number of columns read from a single row. */
  maxColumns?: number;
  /** Maximum number of embedded images. */
  maxImages?: number;
  /** Maximum size of a single embedded image. */
  maxImageBytes?: number;
};

export const DEFAULT_XLSX_LIMITS: Required<XlsxReadLimits> = {
  maxBytes: 25 * 1024 * 1024,
  maxEntries: 4000,
  maxUncompressedBytes: 160 * 1024 * 1024,
  maxSheets: 40,
  maxRowsPerSheet: 20000,
  maxColumns: 200,
  maxImages: 4000,
  maxImageBytes: 8 * 1024 * 1024,
};

const IMAGE_FORMATS: Record<string, XlsxImageFormat> = {
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  gif: 'gif',
  webp: 'webp',
};

function decodeUtf8(data: Uint8Array | undefined): string {
  if (!data) return '';
  return new TextDecoder('utf-8').decode(data);
}

/** Normalises a relationship target relative to the part that declared it. */
function resolveTarget(basePart: string, target: string): string {
  if (!target) return '';
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  // Absolute and external targets are never followed: only archive-internal
  // parts are readable, which is what prevents this from becoming a fetcher.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return '';
  const stack = basePart.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  return stack.join('/');
}

type Relationship = { id: string; type: string; target: string };

function readRelationships(files: Record<string, Uint8Array>, partPath: string): Relationship[] {
  const slash = partPath.lastIndexOf('/');
  const directory = slash === -1 ? '' : partPath.slice(0, slash + 1);
  const name = slash === -1 ? partPath : partPath.slice(slash + 1);
  const source = decodeUtf8(files[`${directory}_rels/${name}.rels`]);
  if (!source) return [];
  const root = parseXml(source);
  if (!root) return [];
  return childrenNamed(root, 'Relationship').map((element) => ({
    id: element.attributes.Id ?? '',
    type: element.attributes.Type ?? '',
    target: element.attributes.Target ?? '',
  }));
}

/** Fallback format from the part name, used only when the bytes are ambiguous. */
function imageFormatFromPath(path: string): XlsxImageFormat | 'unknown' {
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return IMAGE_FORMATS[extension] ?? 'unknown';
}

/** Detects the real image type from its magic bytes, never from the extension. */
export function detectImageFormat(data: Uint8Array): XlsxImageFormat | 'unknown' {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 4 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'gif';
  if (
    data.length >= 12 &&
    data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
    data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50
  ) {
    return 'webp';
  }
  return 'unknown';
}

function parseSharedStrings(root: XmlElement | null): string[] {
  if (!root) return [];
  return childrenNamed(root, 'si').map((entry) => {
    const direct = child(entry, 't');
    if (direct) return deepText(direct);
    return childrenNamed(entry, 'r')
      .map((run) => deepText(child(run, 't')))
      .join('');
  });
}

function readCell(element: XmlElement, sharedStrings: string[]): XlsxReadCell {
  const type = element.attributes.t ?? 'n';
  if (type === 'inlineStr') {
    const inline = child(element, 'is');
    if (!inline) return '';
    const direct = child(inline, 't');
    if (direct) return deepText(direct);
    return childrenNamed(inline, 'r')
      .map((run) => deepText(child(run, 't')))
      .join('');
  }
  const valueElement = child(element, 'v');
  const raw = valueElement ? valueElement.text : '';
  if (type === 's') {
    const index = Number.parseInt(raw, 10);
    if (!Number.isInteger(index) || index < 0 || index >= sharedStrings.length) return null;
    return sharedStrings[index];
  }
  if (type === 'b') return raw === '1' || raw.toLowerCase() === 'true';
  if (type === 'str' || type === 'e' || type === 'd') return raw;
  if (raw === '') return null;
  // Numbers stay numbers so money and IDs round-trip without a text conversion.
  const asNumber = Number(raw);
  return Number.isFinite(asNumber) && raw.trim() !== '' ? asNumber : raw;
}

function parseSheet(root: XmlElement, sharedStrings: string[], limits: Required<XlsxReadLimits>, sheetName: string): XlsxReadSheet {
  const rows: XlsxReadCell[][] = [];
  const sheetData = child(root, 'sheetData');
  if (!sheetData) return { name: sheetName, rows };

  for (const rowElement of childrenNamed(sheetData, 'row')) {
    if (rows.length >= limits.maxRowsPerSheet) {
      throw new XlsxError(`Worksheet “${sheetName}” has more than ${limits.maxRowsPerSheet} rows.`, 'XLSX_TOO_MANY_ROWS');
    }
    const declared = rowElement.attributes.r ? Number.parseInt(rowElement.attributes.r, 10) - 1 : rows.length;
    const rowIndex = Number.isInteger(declared) && declared >= 0 ? declared : rows.length;
    if (rowIndex > limits.maxRowsPerSheet * 4) {
      throw new XlsxError(`Worksheet “${sheetName}” references a row this importer will not read.`, 'XLSX_ROW_OUT_OF_RANGE');
    }
    while (rows.length < rowIndex) rows.push([]);

    const cells: XlsxReadCell[] = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    let fallbackColumn = 0;
    for (const cellElement of childrenNamed(rowElement, 'c')) {
      const reference = cellElement.attributes.r ?? '';
      const column = reference ? columnIndexFromReference(reference) : null;
      const columnIndex = column ?? fallbackColumn;
      fallbackColumn = columnIndex + 1;
      if (columnIndex < 0) continue;
      if (columnIndex >= limits.maxColumns) {
        throw new XlsxError(`Worksheet “${sheetName}” has more than ${limits.maxColumns} columns.`, 'XLSX_TOO_MANY_COLUMNS');
      }
      while (cells.length < columnIndex) cells.push(null);
      cells[columnIndex] = readCell(cellElement, sharedStrings);
    }
    rows[rowIndex] = cells;
  }
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === null || cell === '')) rows.pop();
  return { name: sheetName, rows };
}

/** Zero-based row/column of an anchor's `from` marker, when the drawing has one. */
function anchorPosition(anchor: XmlElement): { row: number | null; column: number | null } {
  const from = child(anchor, 'from');
  if (!from) return { row: null, column: null };
  const columnText = child(from, 'col')?.text ?? '';
  const rowText = child(from, 'row')?.text ?? '';
  const column = Number.parseInt(columnText, 10);
  const row = Number.parseInt(rowText, 10);
  return {
    column: Number.isInteger(column) && column >= 0 ? column : null,
    row: Number.isInteger(row) && row >= 0 ? row : null,
  };
}

function anchorDescription(anchor: XmlElement): string | null {
  const properties = descendants(anchor, 'cNvPr')[0];
  if (!properties) return null;
  return properties.attributes.descr ?? properties.attributes.name ?? null;
}

export function readXlsx(input: Uint8Array, limits: XlsxReadLimits = {}): XlsxReadWorkbook {
  const limit = { ...DEFAULT_XLSX_LIMITS, ...limits };
  if (!(input instanceof Uint8Array) || input.byteLength === 0) throw new XlsxError('The uploaded file is empty.', 'XLSX_EMPTY');
  if (input.byteLength > limit.maxBytes) {
    throw new XlsxError(`The workbook is larger than the ${Math.round(limit.maxBytes / (1024 * 1024))} MB limit.`, 'XLSX_TOO_LARGE');
  }
  // A .xlsx file is a ZIP archive; the magic bytes are checked before unzipping.
  if (input[0] !== 0x50 || input[1] !== 0x4b) throw new XlsxError('That file is not an .xlsx workbook.', 'XLSX_NOT_A_ZIP');

  let entryCount = 0;
  let uncompressed = 0;
  let oversize = false;
  let tooManyEntries = false;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(input, {
      filter: (file) => {
        entryCount += 1;
        uncompressed += file.originalSize ?? 0;
        if (entryCount > limit.maxEntries) {
          tooManyEntries = true;
          return false;
        }
        if (uncompressed > limit.maxUncompressedBytes) {
          oversize = true;
          return false;
        }
        return true;
      },
    });
  } catch {
    throw new XlsxError('The workbook could not be read. Re-save it as .xlsx and try again.', 'XLSX_CORRUPT');
  }
  if (tooManyEntries) throw new XlsxError('The workbook contains too many internal files.', 'XLSX_TOO_MANY_ENTRIES');
  if (oversize) throw new XlsxError('The workbook expands to more data than this importer accepts.', 'XLSX_TOO_LARGE');

  const workbookPart = 'xl/workbook.xml';
  const workbookRoot = parseXml(decodeUtf8(files[workbookPart]));
  if (!workbookRoot) throw new XlsxError('The workbook is missing its workbook part.', 'XLSX_CORRUPT');

  const sharedStrings = parseSharedStrings(parseXml(decodeUtf8(files['xl/sharedStrings.xml'])));
  const workbookRels = readRelationships(files, workbookPart);
  const sheetElements = descendants(workbookRoot, 'sheet').filter((element) => element.attributes.name);
  if (sheetElements.length === 0) throw new XlsxError('The workbook contains no worksheets.', 'XLSX_NO_SHEETS');
  if (sheetElements.length > limit.maxSheets) {
    throw new XlsxError(`The workbook contains more than ${limit.maxSheets} worksheets.`, 'XLSX_TOO_MANY_SHEETS');
  }

  const sheets: XlsxReadSheet[] = [];
  const images: XlsxReadImage[] = [];

  for (const sheetElement of sheetElements) {
    const name = sheetElement.attributes.name;
    const relationshipId = sheetElement.attributes.id ?? '';
    const relationship = workbookRels.find((entry) => entry.id === relationshipId);
    const sheetPath = relationship ? resolveTarget(workbookPart, relationship.target) : '';
    if (!sheetPath) continue;
    const sheetRoot = parseXml(decodeUtf8(files[sheetPath]));
    if (!sheetRoot) continue;
    sheets.push(parseSheet(sheetRoot, sharedStrings, limit, name));

    // Embedded images: worksheet -> drawing -> media part, all inside the zip.
    const sheetRels = readRelationships(files, sheetPath);
    for (const sheetRel of sheetRels) {
      if (!/\/drawing$/.test(sheetRel.type)) continue;
      const drawingPath = resolveTarget(sheetPath, sheetRel.target);
      const drawingRoot = parseXml(decodeUtf8(files[drawingPath]));
      if (!drawingRoot) continue;
      const drawingRels = readRelationships(files, drawingPath);
      const anchors = [
        ...descendants(drawingRoot, 'oneCellAnchor'),
        ...descendants(drawingRoot, 'twoCellAnchor'),
        ...descendants(drawingRoot, 'absoluteAnchor'),
      ];
      for (const anchor of anchors) {
        if (images.length >= limit.maxImages) {
          throw new XlsxError(`The workbook contains more than ${limit.maxImages} embedded images.`, 'XLSX_TOO_MANY_IMAGES');
        }
        const blip = descendants(anchor, 'blip')[0];
        const embedId = blip?.attributes.embed ?? '';
        const drawingRel = drawingRels.find((entry) => entry.id === embedId);
        if (!drawingRel) continue;
        const mediaPath = resolveTarget(drawingPath, drawingRel.target);
        const data = mediaPath ? files[mediaPath] : undefined;
        if (!data || data.byteLength === 0) continue;
        if (data.byteLength > limit.maxImageBytes) {
          throw new XlsxError('An embedded image in the workbook is larger than the image size limit.', 'XLSX_IMAGE_TOO_LARGE');
        }
        const position = anchorPosition(anchor);
        const detected = detectImageFormat(data);
        images.push({
          sheetName: name,
          row: position.row,
          column: position.column,
          path: mediaPath,
          // The bytes decide the format; the part name is only a fallback.
          format: detected === 'unknown' ? imageFormatFromPath(mediaPath) : detected,
          data,
          description: anchorDescription(anchor),
        });
      }
    }
  }

  return { sheets, images };
}

/** Convenience for tests and callers that want one cell's A1 reference. */
export function referenceFor(row: number, column: number): string {
  return `${String.fromCharCode(65 + column)}${row + 1}`;
}
