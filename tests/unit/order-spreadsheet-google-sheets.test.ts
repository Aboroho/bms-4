import { describe, expect, it } from 'vitest';

import {
  GoogleApiClient,
  createGoogleSheetsService,
  type GoogleHttpClient,
  type GoogleHttpRequest,
  type GoogleHttpResponse,
} from '@/integrations/providers/google';
import type { SpreadsheetBatchMutation } from '@/features/integrations/domain/service-contracts';

/**
 * The Google Sheets adapter's batch behavior, scripted through the same
 * fake-HTTP harness as integration-google-services.test.ts: field masks on
 * metadata reads, one batchGet for many ranges, adjacent-run grouping for
 * batchUpdate (unmapped columns are never sent), server-side appends via
 * values.append (the only append endpoint Sheets API v4 supports),
 * RAW semantics everywhere, and 401 refresh/429 surfacing.
 */

function jsonResponse(status: number, body: unknown): GoogleHttpResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, bodyText: text, bodyBytes: new TextEncoder().encode(text) };
}

function fakeHttp(handler: (req: GoogleHttpRequest) => GoogleHttpResponse | Promise<GoogleHttpResponse>) {
  const requests: GoogleHttpRequest[] = [];
  const http: GoogleHttpClient = {
    async request(req) {
      requests.push(req);
      return handler(req);
    },
  };
  return { http, requests };
}

function apiClient(http: GoogleHttpClient, overrides?: { refreshAccessToken?: () => Promise<string> }) {
  return new GoogleApiClient(http, {
    getAccessToken: async () => 'access-token-1',
    refreshAccessToken: overrides?.refreshAccessToken ?? (async () => 'access-token-2'),
  });
}

function sheetsService(handler: (req: GoogleHttpRequest) => GoogleHttpResponse | Promise<GoogleHttpResponse>) {
  const { http, requests } = fakeHttp(handler);
  return { service: createGoogleSheetsService({ client: apiClient(http) }), requests };
}

const spreadsheetJson = {
  spreadsheetId: 'sheet-123',
  properties: { title: 'Order Log' },
  sheets: [
    { properties: { sheetId: 42, title: 'Orders', index: 1, gridProperties: { rowCount: 100, columnCount: 8 } } },
    { properties: { sheetId: 7, title: "Sam's Orders", index: 0, gridProperties: { rowCount: 50, columnCount: 5 } } },
  ],
};

describe('Google Sheets adapter: metadata and reads', () => {
  it('fetches metadata with a narrow field mask and sorts worksheets by index', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, spreadsheetJson));
    const metadata = await service.getSpreadsheetMetadata('sheet-123');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain('/v4/spreadsheets/sheet-123?');
    expect(requests[0]!.url).toContain('fields=spreadsheetId,properties.title,sheets.properties');
    expect(metadata.title).toBe('Order Log');
    expect(metadata.worksheets.map((w) => w.title)).toEqual(["Sam's Orders", 'Orders']);
    expect(metadata.worksheets[1]).toMatchObject({ sheetId: 42, rowCount: 100, columnCount: 8 });
  });

  it('reads many ranges with one batchGet and preserves request order', async () => {
    const { service, requests } = sheetsService(() =>
      jsonResponse(200, {
        valueRanges: [
          // Google may echo normalized ranges; positional fallback must hold.
          { range: "'Orders'!A2:A99", values: [['ORD-1'], ['ORD-2']] },
          { range: "'Archive'!B2:B99", values: [['ORD-9']] },
        ],
      }),
    );
    const results = await service.readRanges({
      spreadsheetId: 'sheet-123',
      ranges: ["'Orders'!A2:A", "'Archive'!B2:B"],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain('/values:batchGet');
    expect(requests[0]!.url).toContain('ranges=');
    expect(results.map((r) => r.values)).toEqual([[['ORD-1'], ['ORD-2']], [['ORD-9']]]);
    expect(results[0]!.range).toBe("'Orders'!A2:A");
  });

  it('returns [] without a request for an empty readRanges call', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await expect(service.readRanges({ spreadsheetId: 's', ranges: [] })).resolves.toEqual([]);
    expect(requests).toHaveLength(0);
  });
});

describe('Google Sheets adapter: batched writes', () => {
  it('groups adjacent mapped columns into runs and never sends unmapped gaps', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    const mutations: SpreadsheetBatchMutation[] = [
      {
        type: 'updateRow',
        worksheetId: 42,
        worksheetTitle: "Sam's Orders",
        row: 5,
        cells: [
          { columnIndex: 0, value: 'ORD-1' },
          { columnIndex: 1, value: 'Rahim' },
          { columnIndex: 3, value: 1910 },
        ],
      },
    ];
    await service.applyBatchMutations({ spreadsheetId: 'sheet-123', mutations });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toContain('/values:batchUpdate?valueInputOption=RAW');
    const body = JSON.parse(requests[0]!.body as string) as {
      valueInputOption: string;
      data: Array<{ range: string; values: unknown[] }>;
    };
    expect(body.valueInputOption).toBe('RAW');
    // Columns A+B are one run; D is separate. Column C (unmapped) is absent.
    expect(body.data).toEqual([
      { range: "'Sam''s Orders'!A5:B5", majorDimension: 'ROWS', values: [['ORD-1', 'Rahim']] },
      { range: "'Sam''s Orders'!D5:D5", majorDimension: 'ROWS', values: [[1910]] },
    ]);
  });

  it('appends through spreadsheets.values.append anchored at the configured first data row', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.applyBatchMutations({
      spreadsheetId: 'sheet-123',
      mutations: [
        {
          type: 'appendRow',
          worksheetId: 42,
          worksheetTitle: 'Orders',
          startColumnIndex: 1,
          startRow: 3,
          values: ['ORD-2', '', 500],
        },
      ],
    });
    expect(requests).toHaveLength(1);
    // Sheets API v4 has no values:batchAppend; this is the supported
    // spreadsheets.values.append endpoint with the range URL-encoded.
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toContain(`/values/${encodeURIComponent("'Orders'!B3")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`);
    expect(requests[0]!.url).not.toContain('batchAppend');
    const body = JSON.parse(requests[0]!.body as string) as {
      range: string;
      majorDimension: string;
      values: unknown[];
    };
    expect(body).toEqual({ range: "'Orders'!B3", majorDimension: 'ROWS', values: [['ORD-2', '', 500]] });
  });

  it('appends one values.append call per mutation (bounded by destinations per order)', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.applyBatchMutations({
      spreadsheetId: 'sheet-123',
      mutations: [
        { type: 'appendRow', worksheetId: 42, worksheetTitle: 'Orders', startColumnIndex: 0, values: ['ORD-1'] },
        { type: 'appendRow', worksheetId: 7, worksheetTitle: "Sam's Orders", startColumnIndex: 0, startRow: 2, values: ['ORD-1'] },
      ],
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toContain(':append');
    expect(requests[1]!.url).toContain(`/values/${encodeURIComponent("'Sam''s Orders'!A2")}:append`);
  });

  it('does nothing (no HTTP) for an empty mutation list', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.applyBatchMutations({ spreadsheetId: 's', mutations: [] });
    expect(requests).toHaveLength(0);
  });

  it('writes single ranges with RAW semantics', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.writeRange({ spreadsheetId: 's', range: "'Orders'!A2", values: [['=1+1']] });
    expect(requests[0]!.url).toContain('valueInputOption=RAW');
    const body = JSON.parse(requests[0]!.body as string) as { values: unknown[] };
    expect(body.values).toEqual([['=1+1']]);
  });
});

describe('Google Sheets adapter: auth and failures', () => {
  it('refreshes the access token once on 401 and retries with the new token', async () => {
    let attempts = 0;
    const { http, requests } = fakeHttp(() => {
      attempts += 1;
      return attempts === 1
        ? jsonResponse(401, { error: { message: 'Invalid Credentials' } })
        : jsonResponse(200, spreadsheetJson);
    });
    const service = createGoogleSheetsService({ client: apiClient(http) });
    const metadata = await service.getSpreadsheetMetadata('sheet-123');
    expect(metadata.title).toBe('Order Log');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.headers?.Authorization).toBe('Bearer access-token-1');
    expect(requests[1]!.headers?.Authorization).toBe('Bearer access-token-2');
  });

  it('surfaces 429 as a provider error carrying the status for classification', async () => {
    const { service } = sheetsService(() =>
      jsonResponse(429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
    );
    await expect(
      service.applyBatchMutations({
        spreadsheetId: 's',
        mutations: [{ type: 'appendRow', worksheetId: 0, worksheetTitle: 'Orders', startColumnIndex: 0, values: ['ORD-1'] }],
      }),
    ).rejects.toMatchObject({ providerStatus: 429 });
  });

  it('surfaces 404 for a missing spreadsheet', async () => {
    const { service } = sheetsService(() =>
      jsonResponse(404, { error: { message: 'Requested entity was not found.' } }),
    );
    await expect(service.getSpreadsheetMetadata('gone')).rejects.toMatchObject({ providerStatus: 404 });
  });
});

describe('Google Sheets adapter: structural grid rows', () => {
  it('inserts rows as ONE spreadsheet-level batchUpdate with ordered insertDimension requests', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.insertRows({
      spreadsheetId: 'sheet-123',
      insertions: [
        { worksheetId: 42, startRowIndex: 3, rowCount: 2 },
        { worksheetId: 7, startRowIndex: 10, rowCount: 1 },
      ],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toContain('/v4/spreadsheets/sheet-123:batchUpdate');
    const body = JSON.parse(requests[0]!.body as string) as {
      requests: Array<{ insertDimension: { range: { sheetId: number; dimension: string; startIndex: number; endIndex: number } } }>;
    };
    expect(body.requests).toHaveLength(2);
    expect(body.requests[0]!.insertDimension.range).toEqual({ sheetId: 42, dimension: 'ROWS', startIndex: 3, endIndex: 5 });
    expect(body.requests[1]!.insertDimension.range).toEqual({ sheetId: 7, dimension: 'ROWS', startIndex: 10, endIndex: 11 });
  });

  it('deletes rows as ONE batchUpdate with deleteDimension requests', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.deleteRows({
      spreadsheetId: 'sheet-123',
      deletions: [{ worksheetId: 42, rowIndex: 5, rowCount: 3 }],
    });
    expect(requests).toHaveLength(1);
    const body = JSON.parse(requests[0]!.body as string) as {
      requests: Array<{ deleteDimension: { range: { sheetId: number; dimension: string; startIndex: number; endIndex: number } } }>;
    };
    expect(body.requests[0]!.deleteDimension.range).toEqual({ sheetId: 42, dimension: 'ROWS', startIndex: 5, endIndex: 8 });
  });

  it('skips the provider call entirely for empty structural operations', async () => {
    const { service, requests } = sheetsService(() => jsonResponse(200, {}));
    await service.insertRows({ spreadsheetId: 's', insertions: [] });
    await service.deleteRows({ spreadsheetId: 's', deletions: [] });
    expect(requests).toHaveLength(0);
  });
});
