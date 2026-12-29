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

export type SpreadsheetService = {
  createSpreadsheet(request: { title: string }): Promise<SpreadsheetInfo>;
  listWorksheets(spreadsheetId: string): Promise<WorksheetInfo[]>;
  readRange(request: { spreadsheetId: string; range: string }): Promise<SpreadsheetRangeResult>;
  writeRange(request: { spreadsheetId: string; range: string; values: CellRow[] }): Promise<void>;
  appendRows(request: { spreadsheetId: string; range: string; values: CellRow[] }): Promise<void>;
  clearRange(request: { spreadsheetId: string; range: string }): Promise<void>;
  exportSpreadsheet(spreadsheetId: string): Promise<SpreadsheetExport>;
};
