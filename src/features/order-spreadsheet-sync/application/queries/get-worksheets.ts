import 'server-only';

import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { getSpreadsheetService } from '@/features/integrations/server';
import type { SpreadsheetCommandDeps } from '../commands/save-destination';

export type WorkbookWorksheetView = {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
  /** First-row cell text when readable (the editor re-reads at the configured header row). */
  headers: string[];
};

export type WorkbookWorksheetsView = {
  spreadsheetId: string;
  title: string;
  worksheets: WorkbookWorksheetView[];
};

function quoteTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** Loads a workbook's worksheets (with first-row headers) through the selected connection. */
export async function getWorkbookWorksheets(
  user: SessionUser,
  input: { storeId: string; connectionId: string; spreadsheetId: string; headerRow?: number },
  deps: SpreadsheetCommandDeps = {},
): Promise<WorkbookWorksheetsView> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  const service =
    deps.service ??
    (await getSpreadsheetService(user, { connectionId: input.connectionId, storeId: input.storeId }));
  const metadata = await service.getSpreadsheetMetadata(input.spreadsheetId);

  let headerRows: string[][] = [];
  if (metadata.worksheets.length > 0) {
    try {
      const results = await service.readRanges({
        spreadsheetId: input.spreadsheetId,
        ranges: metadata.worksheets.map((w) => `${quoteTitle(w.title)}!${input.headerRow ?? 1}:${input.headerRow ?? 1}`),
      });
      headerRows = results.map((r) => (r.values[0] ?? []).map((cell) => (cell === null ? '' : String(cell))));
    } catch {
      headerRows = [];
    }
  }

  return {
    spreadsheetId: metadata.spreadsheetId,
    title: metadata.title,
    worksheets: metadata.worksheets.map((worksheet, index) => ({
      sheetId: worksheet.sheetId,
      title: worksheet.title,
      index: worksheet.index,
      rowCount: worksheet.rowCount,
      columnCount: worksheet.columnCount,
      headers: headerRows[index] ?? [],
    })),
  };
}
