import type {
  CellRow,
  CellValue,
  SpreadsheetBatchMutation,
  SpreadsheetService,
  WorksheetInfo,
} from '@/features/integrations/domain/service-contracts';
import { GoogleApiClient } from './http';
import { listGoogleSpreadsheetFiles } from './drive';

const SHEETS_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';

type SheetProperties = {
  sheetId?: number;
  title?: string;
  index?: number;
  gridProperties?: { rowCount?: number; columnCount?: number };
};

type SpreadsheetJson = {
  spreadsheetId?: string;
  properties?: { title?: string };
  sheets?: { properties?: SheetProperties }[];
};

function normalizeValues(values: unknown): CellRow[] {
  if (!Array.isArray(values)) return [];
  return values.map((row) =>
    Array.isArray(row)
      ? row.map((cell): CellValue =>
          typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean' ? cell : null,
        )
      : [],
  );
}

function encodeRange(range: string): string {
  return encodeURIComponent(range);
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** 0-based column index → A1 column letters (0 → A, 25 → Z, 26 → AA). */
function columnLetter(zeroBasedIndex: number): string {
  let remaining = zeroBasedIndex + 1;
  let letters = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return letters;
}

export function createGoogleSheetsService({ client }: { client: GoogleApiClient }): SpreadsheetService {
  const fetchSpreadsheet = (spreadsheetId: string) =>
    client.requestJson<SpreadsheetJson>({
      method: 'GET',
      url: `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties`,
    });

  const readValues = async (spreadsheetId: string, range: string): Promise<CellRow[]> => {
    const result = await client.requestJson<{ values?: unknown }>({
      method: 'GET',
      url: `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}/values/${encodeRange(range)}`,
    });
    return normalizeValues(result.values);
  };

  const toWorksheetInfos = (spreadsheet: SpreadsheetJson): WorksheetInfo[] =>
    (spreadsheet.sheets ?? [])
      .map((sheet) => sheet.properties)
      .filter((props): props is SheetProperties => Boolean(props?.title))
      .map((props) => ({
        sheetId: props.sheetId ?? 0,
        title: props.title as string,
        index: props.index ?? 0,
        rowCount: props.gridProperties?.rowCount ?? 0,
        columnCount: props.gridProperties?.columnCount ?? 0,
      }))
      .sort((a, b) => a.index - b.index);

  const listWorksheets = async (spreadsheetId: string) => {
    const spreadsheet = await fetchSpreadsheet(spreadsheetId);
    return toWorksheetInfos(spreadsheet);
  };

  /**
   * Groups cell updates into adjacent-column runs per (worksheet, row) so a
   * workbook update costs one values.batchUpdate call with narrow ranges —
   * unmapped columns between mapped ones are never sent (and never cleared).
   */
  const buildUpdateData = (mutations: SpreadsheetBatchMutation[]) => {
    const rows = new Map<string, { title: string; row: number; cells: Array<{ columnIndex: number; value: CellValue }> }>();
    for (const mutation of mutations) {
      if (mutation.type !== 'updateRow') continue;
      const key = `${mutation.worksheetId}\u0000${mutation.row}`;
      const existing = rows.get(key) ?? { title: mutation.worksheetTitle, row: mutation.row, cells: [] };
      existing.cells.push(...mutation.cells);
      rows.set(key, existing);
    }
    const data: Array<{ range: string; majorDimension: string; values: CellValue[][] }> = [];
    for (const { title, row, cells } of rows.values()) {
      const sorted = [...cells].sort((a, b) => a.columnIndex - b.columnIndex);
      let runStart = 0;
      while (runStart < sorted.length) {
        let runEnd = runStart;
        while (
          runEnd + 1 < sorted.length &&
          sorted[runEnd + 1]!.columnIndex === sorted[runEnd]!.columnIndex + 1
        ) {
          runEnd += 1;
        }
        const start = columnLetter(sorted[runStart]!.columnIndex);
        const end = columnLetter(sorted[runEnd]!.columnIndex);
        data.push({
          range: `${quoteSheetTitle(title)}!${start}${row}:${end}${row}`,
          majorDimension: 'ROWS',
          values: [sorted.slice(runStart, runEnd + 1).map((cell) => cell.value)],
        });
        runStart = runEnd + 1;
      }
    }
    return data;
  };

  /** One spreadsheet-level batchUpdate for structural grid operations. */
  const applyGridBatch = (
    spreadsheetId: string,
    gridRequests: Array<Record<string, unknown>>,
  ): Promise<unknown> =>
    client.requestJson<unknown>({
      method: 'POST',
      url: `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      body: JSON.stringify({ requests: gridRequests }),
    });

  return {
    listWorksheets,

    async listSpreadsheets(request) {
      // Drive `files.list` under the same authenticated client — Google
      // details stay inside this provider (metadata only, never contents).
      return listGoogleSpreadsheetFiles(client, request);
    },

    async getSpreadsheetMetadata(spreadsheetId) {
      const spreadsheet = await fetchSpreadsheet(spreadsheetId);
      return {
        spreadsheetId: spreadsheet.spreadsheetId ?? spreadsheetId,
        title: spreadsheet.properties?.title ?? '',
        worksheets: toWorksheetInfos(spreadsheet),
      };
    },

    async createSpreadsheet(request) {
      const created = await client.requestJson<SpreadsheetJson>({
        method: 'POST',
        url: SHEETS_BASE_URL,
        body: JSON.stringify({ properties: { title: request.title } }),
      });
      return {
        spreadsheetId: created.spreadsheetId ?? '',
        title: created.properties?.title ?? request.title,
      };
    },

    async readRange(request) {
      const values = await readValues(request.spreadsheetId, request.range);
      return { range: request.range, values };
    },

    async readRanges(request) {
      if (request.ranges.length === 0) return [];
      const query = request.ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join('&');
      const result = await client.requestJson<{
        valueRanges?: Array<{ range?: string; values?: unknown }>;
      }>({
        method: 'GET',
        url: `${SHEETS_BASE_URL}/${encodeURIComponent(request.spreadsheetId)}/values:batchGet?majorDimension=ROWS&${query}`,
      });
      const byRange = new Map((result.valueRanges ?? []).map((entry) => [entry.range ?? '', entry]));
      // Preserve request order; Google echoes ranges in a normalized form,
      // so fall back to positional matching when the echoed range differs.
      return request.ranges.map((range, index) => {
        const entry = byRange.get(range) ?? (result.valueRanges ?? [])[index];
        return { range, values: normalizeValues(entry?.values) };
      });
    },

    async writeRange(request) {
      await client.requestJson<unknown>({
        method: 'PUT',
        url: `${SHEETS_BASE_URL}/${encodeURIComponent(request.spreadsheetId)}/values/${encodeRange(request.range)}?valueInputOption=RAW`,
        body: JSON.stringify({ range: request.range, majorDimension: 'ROWS', values: request.values }),
      });
    },

    async appendRows(request) {
      await client.requestJson<unknown>({
        method: 'POST',
        url: `${SHEETS_BASE_URL}/${encodeURIComponent(request.spreadsheetId)}/values/${encodeRange(request.range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        body: JSON.stringify({ range: request.range, majorDimension: 'ROWS', values: request.values }),
      });
    },

    async applyBatchMutations(request) {
      if (request.mutations.length === 0) return;
      const base = `${SHEETS_BASE_URL}/${encodeURIComponent(request.spreadsheetId)}`;

      const updateData = buildUpdateData(request.mutations);
      if (updateData.length > 0) {
        await client.requestJson<unknown>({
          method: 'POST',
          url: `${base}/values:batchUpdate?valueInputOption=RAW`,
          body: JSON.stringify({ valueInputOption: 'RAW', data: updateData }),
        });
      }

      const appends = request.mutations.filter(
        (mutation): mutation is Extract<SpreadsheetBatchMutation, { type: 'appendRow' }> =>
          mutation.type === 'appendRow',
      );
      // Sheets API v4 has no values:batchAppend endpoint. The supported
      // spreadsheets.values.append searches for the table starting at the
      // range's top-left cell and appends after it server-side, so
      // concurrent workers cannot collide on a computed last row and an
      // empty table appends exactly at the anchored first data row. One
      // call per append mutation (bounded by the destinations per order).
      for (const mutation of appends) {
        const range = `${quoteSheetTitle(mutation.worksheetTitle)}!${columnLetter(mutation.startColumnIndex)}${mutation.startRow ?? 1}`;
        await client.requestJson<unknown>({
          method: 'POST',
          url: `${base}/values/${encodeRange(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
          body: JSON.stringify({
            range,
            majorDimension: 'ROWS',
            values: [mutation.values],
          }),
        });
      }
    },

    async insertRows(request) {
      // All insertions of one workbook go out as ONE spreadsheet-level
      // batchUpdate (requests ordered as given; Google executes them in
      // order, so callers plan indices against the pre-call grid).
      if (request.insertions.length === 0) return;
      await applyGridBatch(request.spreadsheetId, request.insertions.map((insertion) => ({
        insertDimension: {
          range: {
            sheetId: insertion.worksheetId,
            dimension: 'ROWS',
            startIndex: insertion.startRowIndex,
            endIndex: insertion.startRowIndex + insertion.rowCount,
          },
        },
      })));
    },

    async deleteRows(request) {
      if (request.deletions.length === 0) return;
      await applyGridBatch(request.spreadsheetId, request.deletions.map((deletion) => ({
        deleteDimension: {
          range: {
            sheetId: deletion.worksheetId,
            dimension: 'ROWS',
            startIndex: deletion.rowIndex,
            endIndex: deletion.rowIndex + deletion.rowCount,
          },
        },
      })));
    },

    async clearRange(request) {
      await client.requestJson<unknown>({
        method: 'POST',
        url: `${SHEETS_BASE_URL}/${encodeURIComponent(request.spreadsheetId)}/values/${encodeRange(request.range)}:clear`,
        body: '{}',
      });
    },

    async exportSpreadsheet(spreadsheetId) {
      const worksheets = await listWorksheets(spreadsheetId);
      const sheets: { title: string; values: CellRow[] }[] = [];
      for (const sheet of worksheets) {
        const quoted = `'${sheet.title.replace(/'/g, "''")}'`;
        sheets.push({ title: sheet.title, values: await readValues(spreadsheetId, quoted) });
      }
      return { spreadsheetId, sheets };
    },
  };
}
