/**
 * Provider-agnostic service contracts. Consuming features depend only on
 * these interfaces — never on a provider SDK, its HTTP endpoints, or its
 * authentication mechanics. All operations run server-side.
 */

// ---------------------------------------------------------------------------
// Storage service
// ---------------------------------------------------------------------------

export type StorageFile = {
  id: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Parent folder id, or null for the provider root. */
  folderId: string | null;
  isFolder: boolean;
  createdAt: string | null;
  modifiedAt: string | null;
  webViewLink: string | null;
};

export type StorageListRequest = {
  folderId?: string | null;
  pageSize?: number;
  pageToken?: string | null;
};

export type StorageListResult = {
  files: StorageFile[];
  nextPageToken: string | null;
};

export type StorageUploadRequest = {
  name: string;
  content: Uint8Array;
  mimeType: string;
  folderId?: string | null;
};

export type StorageDownloadResult = {
  name: string;
  mimeType: string | null;
  content: Uint8Array;
};

export type StorageService = {
  listFiles(request: StorageListRequest): Promise<StorageListResult>;
  getFileMetadata(fileId: string): Promise<StorageFile>;
  downloadFile(fileId: string): Promise<StorageDownloadResult>;
  uploadFile(request: StorageUploadRequest): Promise<StorageFile>;
  createFolder(request: { name: string; parentId?: string | null }): Promise<StorageFile>;
  moveFile(request: { fileId: string; newParentId: string | null }): Promise<StorageFile>;
  /**
   * Deletes a file. Providers may implement this as trash/move-to-bin where
   * that is the safe reversible primitive (Google Drive does).
   */
  deleteFile(fileId: string): Promise<void>;
};

// ---------------------------------------------------------------------------
// Spreadsheet service
// ---------------------------------------------------------------------------

export type CellValue = string | number | boolean | null;
export type CellRow = CellValue[];

export type SpreadsheetInfo = {
  spreadsheetId: string;
  title: string;
};

export type WorksheetInfo = {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
};

export type SpreadsheetRangeResult = {
  range: string;
  values: CellRow[];
};

export type SpreadsheetExport = {
  spreadsheetId: string;
  sheets: { title: string; values: CellRow[] }[];
};

export type SpreadsheetMetadata = {
  spreadsheetId: string;
  title: string;
  worksheets: WorksheetInfo[];
};

export type SpreadsheetListRequest = {
  /** Free-text search by spreadsheet name; null/empty = browse (most recently modified first). */
  search?: string | null;
  /** Opaque provider cursor returned by a previous call. */
  pageToken?: string | null;
  /** Desired page size; providers clamp to their own bounds. */
  pageSize?: number;
};

export type SpreadsheetListItem = {
  spreadsheetId: string;
  name: string;
  /** ISO-8601 last-modified timestamp, when the provider reports one. */
  modifiedAt: string | null;
};

export type SpreadsheetListResult = {
  spreadsheets: SpreadsheetListItem[];
  nextPageToken: string | null;
  /**
   * True when the provider could not search every location it normally
   * would (e.g. some Shared Drives refused the query) and the returned
   * page may be incomplete. Callers must surface this, never claim the
   * list was exhaustive.
   */
  incomplete: boolean;
};

/**
 * One typed row mutation inside a workbook. Worksheets are identified by
 * their stable numeric `worksheetId`; `worksheetTitle` is the current title
 * resolved from that id (titles can be renamed, ids cannot).
 */
export type SpreadsheetUpdateRowMutation = {
  type: 'updateRow';
  worksheetId: number;
  worksheetTitle: string;
  /** 1-based row number in the worksheet. */
  row: number;
  /** Only these columns are written; every other cell is left untouched. */
  cells: Array<{ columnIndex: number; value: CellValue }>;
};

export type SpreadsheetAppendRowMutation = {
  type: 'appendRow';
  worksheetId: number;
  worksheetTitle: string;
  /** 0-based column the appended row starts at. */
  startColumnIndex: number;
  /**
   * 1-based first data row of the destination worksheet. The append table
   * search is anchored here so a configured data start below the header row
   * is honored (an empty table appends exactly at this row).
   */
  startRow?: number;
  values: CellValue[];
};

export type SpreadsheetBatchMutation = SpreadsheetUpdateRowMutation | SpreadsheetAppendRowMutation;

/**
 * A structural grid-row insertion: `rowCount` empty rows appear at 0-based
 * grid `startRowIndex`, shifting existing rows at/after it down. Values are
 * populated afterwards with ordinary RAW writes — insertion itself never
 * writes cell values, so it cannot bypass the "=" literal safety.
 */
export type SpreadsheetRowInsertion = {
  /** Stable numeric worksheet id (never the title). */
  worksheetId: number;
  startRowIndex: number;
  rowCount: number;
};

/**
 * A structural grid-row deletion. Callers may only request rows they can
 * PROVE they own (the order sync engine proves ownership via its hidden key
 * column before ever planning a deletion); the provider contract stays a
 * generic primitive so no ownership logic lives in provider code.
 */
export type SpreadsheetRowDeletion = {
  worksheetId: number;
  rowIndex: number;
  rowCount: number;
};

export type SpreadsheetService = {
  createSpreadsheet(request: { title: string }): Promise<SpreadsheetInfo>;
  /**
   * Lists spreadsheets visible to the connected account (read-only
   * metadata only — never file contents). Supports name search and
   * cursor pagination; `incomplete` reports partial search coverage
   * instead of silently claiming all results were returned. Google
   * implements this through Drive `files.list` filtered to Google Sheets
   * files, excluding trashed items, including Shared Drives.
   */
  listSpreadsheets(request: SpreadsheetListRequest): Promise<SpreadsheetListResult>;
  listWorksheets(spreadsheetId: string): Promise<WorksheetInfo[]>;
  getSpreadsheetMetadata(spreadsheetId: string): Promise<SpreadsheetMetadata>;
  readRange(request: { spreadsheetId: string; range: string }): Promise<SpreadsheetRangeResult>;
  /** Reads many ranges in one provider call, returned in request order. */
  readRanges(request: { spreadsheetId: string; ranges: string[] }): Promise<SpreadsheetRangeResult[]>;
  writeRange(request: { spreadsheetId: string; range: string; values: CellRow[] }): Promise<void>;
  appendRows(request: { spreadsheetId: string; range: string; values: CellRow[] }): Promise<void>;
  /**
   * Applies a group of row mutations across worksheets of ONE workbook as
   * batched provider calls (never one request per cell): updates are grouped
   * into adjacent-column ranges and appends use the provider's server-side
   * append so concurrent writers cannot compute the same last row. Values
   * are written literally (RAW semantics) — strings are never formulas.
   *
   * Outcome granularity: the call is all-or-nothing from the caller's point
   * of view (it throws on the first failing provider request, and earlier
   * requests in the same call may already have landed). Callers that must
   * record per-destination outcomes after a partial failure should call
   * this once per destination with a single mutation — the order sync
   * worker does exactly that so a successful write is never recorded as
   * failed because a different destination failed.
   */
  applyBatchMutations(request: { spreadsheetId: string; mutations: SpreadsheetBatchMutation[] }): Promise<void>;
  /**
   * Inserts empty grid rows as ONE structural provider call (all insertions
   * in a single spreadsheet-level batch, ordered as given). Rows below each
   * insertion point shift down; no cell values are written. Rows below the
   * inserted range keep their formatting.
   */
  insertRows(request: { spreadsheetId: string; insertions: SpreadsheetRowInsertion[] }): Promise<void>;
  /**
   * Deletes grid rows as ONE structural provider call (all deletions in a
   * single spreadsheet-level batch, ordered as given). Rows below shift up.
   * Only ever called with rows the caller has proven it owns.
   */
  deleteRows(request: { spreadsheetId: string; deletions: SpreadsheetRowDeletion[] }): Promise<void>;
  clearRange(request: { spreadsheetId: string; range: string }): Promise<void>;
  exportSpreadsheet(spreadsheetId: string): Promise<SpreadsheetExport>;
};
