/**
 * In-house, dependency-light XLSX reader/writer.
 *
 * The product import/export feature needs to write a workbook *and* extract
 * embedded images together with the cell each one is anchored to. The small
 * pure-JS spreadsheet libraries either cannot write drawings or cannot report
 * their anchors, and the repository already ships `fflate` for ZIP work, so the
 * SpreadsheetML subset this application needs is implemented here instead of
 * adding a dependency. `writeXlsx`/`readXlsx` are a matched pair, and
 * `readXlsx` also accepts workbooks produced by spreadsheet applications.
 */
export { writeXlsx, normalizeSheetName } from './writer';
export { readXlsx, detectImageFormat, DEFAULT_XLSX_LIMITS, referenceFor, type XlsxReadLimits } from './reader';
export {
  XlsxError,
  type XlsxCell,
  type XlsxImage,
  type XlsxImageFormat,
  type XlsxReadCell,
  type XlsxReadImage,
  type XlsxReadSheet,
  type XlsxReadWorkbook,
  type XlsxSheet,
  type XlsxWorkbook,
} from './types';
