import type {
  CellRow,
  CellValue,
  SpreadsheetService,
} from '@/features/integrations/domain/service-contracts';
import { GoogleApiClient } from './http';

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

  const listWorksheets = async (spreadsheetId: string) => {
    const spreadsheet = await fetchSpreadsheet(spreadsheetId);
    return (spreadsheet.sheets ?? [])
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
  };

  return {
    listWorksheets,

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
