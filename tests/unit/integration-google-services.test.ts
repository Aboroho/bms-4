import { describe, expect, it, vi } from 'vitest';

import { IntegrationProviderError } from '@/features/integrations/domain/errors';
import {
  GOOGLE_SPREADSHEET_SCOPES,
  GOOGLE_STORAGE_SCOPES,
  GoogleApiClient,
  buildGoogleAuthorizeUrl,
  createGoogleDriveService,
  createGoogleSheetsService,
  exchangeGoogleCode,
  fetchGoogleIdentity,
  listGoogleSpreadsheetFiles,
  refreshGoogleAccessToken,
  testGoogleServiceAccess,
  type GoogleHttpClient,
  type GoogleHttpRequest,
  type GoogleHttpResponse,
} from '@/integrations/providers/google';

function jsonResponse(status: number, body: unknown): GoogleHttpResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, bodyText: text, bodyBytes: new TextEncoder().encode(text) };
}

/** Scripted HTTP double: records requests, answers via the given handler. */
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

function apiClient(http: GoogleHttpClient, overrides?: { getAccessToken?: () => Promise<string>; refreshAccessToken?: () => Promise<string> }) {
  return new GoogleApiClient(http, {
    getAccessToken: overrides?.getAccessToken ?? (async () => 'access-token-1'),
    refreshAccessToken: overrides?.refreshAccessToken ?? (async () => 'access-token-2'),
  });
}

describe('Google OAuth protocol', () => {
  it('builds the authorize URL with offline access and consent', () => {
    const url = new URL(buildGoogleAuthorizeUrl({
      clientId: 'client-123',
      redirectUri: 'https://bms.example.com/api/integrations/google/callback',
      scopes: GOOGLE_STORAGE_SCOPES,
      state: 'raw-state-value',
    }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('redirect_uri')).toBe('https://bms.example.com/api/integrations/google/callback');
    expect(url.searchParams.get('state')).toBe('raw-state-value');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    const scopes = (url.searchParams.get('scope') ?? '').split(' ');
    expect(scopes).toEqual(expect.arrayContaining(['openid', 'email', 'profile']));
    expect(scopes).toContain('https://www.googleapis.com/auth/drive.file');
    // Service-specific authorization: Drive connections never request the
    // Sheets scope (and vice versa below); no unrestricted `auth/drive`.
    expect(scopes).not.toContain('https://www.googleapis.com/auth/spreadsheets');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive');
  });

  it('requests only the Sheets API scope for spreadsheet connections', () => {
    const url = new URL(buildGoogleAuthorizeUrl({
      clientId: 'client-123',
      redirectUri: 'https://bms.example.com/api/integrations/google/callback',
      scopes: GOOGLE_SPREADSHEET_SCOPES,
      state: 'raw-state-value',
    }));
    const scopes = (url.searchParams.get('scope') ?? '').split(' ');
    expect(scopes).toContain('https://www.googleapis.com/auth/spreadsheets');
    // `drive.file` was only needed by the removed Google Picker flow: new
    // Sheets authorizations must NOT request it again (the sync writes
    // through the `spreadsheets` scope; listing needs metadata only).
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive.file');
    // Native listing support: read-only account-wide metadata (a RESTRICTED
    // scope — requested deliberately, documented in the sync docs).
    expect(scopes).toContain('https://www.googleapis.com/auth/drive.metadata.readonly');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive.readonly');
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive.metadata');
    expect(scopes).toContain('openid');
  });

  it('probes Drive with the Drive API and Sheets with the Sheets API', async () => {
    const drive = fakeHttp(() => jsonResponse(200, { files: [] }));
    await expect(testGoogleServiceAccess(drive.http, 'at', 'storage')).resolves.toBeUndefined();
    expect(drive.requests[0]!.url).toContain('drive/v3/files');

    // Sheets probe: Google answers 404 for the deliberately nonexistent id
    // when the Sheets grant is present — authorized, no side effects.
    const sheets = fakeHttp(() => jsonResponse(404, { error: { message: 'Requested entity was not found.' } }));
    await expect(testGoogleServiceAccess(sheets.http, 'at', 'spreadsheet')).resolves.toBeUndefined();
    expect(sheets.requests[0]!.url).toContain('sheets.googleapis.com/v4/spreadsheets/bms-connection-probe');

    // A missing grant (401/403) must fail the test for that service.
    const denied = fakeHttp(() => jsonResponse(403, { error: { message: 'insufficientPermissions' } }));
    await expect(testGoogleServiceAccess(denied.http, 'at', 'spreadsheet')).rejects.toThrow('insufficientPermissions');
    await expect(testGoogleServiceAccess(denied.http, 'at', 'storage')).rejects.toThrow('insufficientPermissions');
  });

  it('exchanges a code and parses the token bundle', async () => {
    const { http, requests } = fakeHttp(() =>
      jsonResponse(200, { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, scope: 'openid email' }),
    );
    const bundle = await exchangeGoogleCode(http, {
      code: 'auth-code',
      clientId: 'cid',
      clientSecret: 'secret',
      redirectUri: 'https://app.example.com/cb',
    });
    expect(bundle).toEqual({ accessToken: 'at-1', refreshToken: 'rt-1', expiresInSec: 3600, grantedScopes: 'openid email' });
    const body = new URLSearchParams(requests[0]!.body as string);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('auth-code');
  });

  it('maps invalid_grant refresh failures to a provider error code', async () => {
    const { http } = fakeHttp(() => jsonResponse(400, { error: 'invalid_grant', error_description: 'Token has been revoked.' }));
    await expect(
      refreshGoogleAccessToken(http, { refreshToken: 'rt-old', clientId: 'cid', clientSecret: 'secret' }),
    ).rejects.toMatchObject({ providerErrorCode: 'invalid_grant', providerStatus: 400 });
  });

  it('fetches the OIDC identity', async () => {
    const { http } = fakeHttp(() => jsonResponse(200, { sub: 'g-42', email: 'owner@gmail.com', name: 'Owner' }));
    await expect(fetchGoogleIdentity(http, 'at')).resolves.toEqual({
      externalAccountId: 'g-42',
      email: 'owner@gmail.com',
      displayName: 'Owner',
    });
  });
});

describe('Google Drive adapter', () => {
  it('lists files with a parent-scoped query and maps metadata', async () => {
    const { http, requests } = fakeHttp(() =>
      jsonResponse(200, {
        files: [
          { id: 'f1', name: 'report.csv', mimeType: 'text/csv', size: '123', parents: ['folder-9'], modifiedTime: '2026-01-01T00:00:00Z' },
          { id: 'f2', name: 'Archive', mimeType: 'application/vnd.google-apps.folder' },
        ],
        nextPageToken: 'tok-2',
      }),
    );
    const drive = createGoogleDriveService({ client: apiClient(http) });
    const result = await drive.listFiles({ folderId: 'folder-9' });
    expect(result.nextPageToken).toBe('tok-2');
    expect(result.files[0]).toMatchObject({ id: 'f1', name: 'report.csv', sizeBytes: 123, folderId: 'folder-9', isFolder: false });
    expect(result.files[1]).toMatchObject({ isFolder: true, sizeBytes: null });
    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get('q')).toContain("'folder-9' in parents");
    expect(requests[0]!.headers?.Authorization).toBe('Bearer access-token-1');
  });

  it('uploads via multipart and creates folders', async () => {
    const { http, requests } = fakeHttp((req) =>
      req.url.includes('/upload/')
        ? jsonResponse(200, { id: 'new-1', name: 'data.csv', mimeType: 'text/csv', parents: ['folder-9'] })
        : jsonResponse(200, { id: 'folder-1', name: 'Docs', mimeType: 'application/vnd.google-apps.folder' }),
    );
    const drive = createGoogleDriveService({ client: apiClient(http) });

    const uploaded = await drive.uploadFile({
      name: 'data.csv',
      content: new TextEncoder().encode('a,b\n1,2'),
      mimeType: 'text/csv',
      folderId: 'folder-9',
    });
    expect(uploaded.id).toBe('new-1');
    const uploadReq = requests.find((r) => r.url.includes('/upload/'))!;
    expect(uploadReq.headers?.['Content-Type']).toContain('multipart/related');
    const bodyText = Buffer.from(uploadReq.body as Uint8Array).toString('utf8');
    expect(bodyText).toContain('data.csv');
    expect(bodyText).toContain('a,b\n1,2');

    const folder = await drive.createFolder({ name: 'Docs', parentId: 'folder-9' });
    expect(folder).toMatchObject({ id: 'folder-1', isFolder: true });
  });

  it('moves files via parents patch and trashes on delete', async () => {
    const { http, requests } = fakeHttp((req) => {
      if (req.method === 'GET') return jsonResponse(200, { id: 'f1', name: 'a.txt', parents: ['old-parent'] });
      return jsonResponse(200, { id: 'f1', name: 'a.txt', parents: ['new-parent'] });
    });
    const drive = createGoogleDriveService({ client: apiClient(http) });
    const moved = await drive.moveFile({ fileId: 'f1', newParentId: 'new-parent' });
    expect(moved.folderId).toBe('new-parent');
    const patch = requests.find((r) => r.method === 'PATCH' && r.url.includes('f1'))!;
    const patchUrl = new URL(patch.url);
    expect(patchUrl.searchParams.get('addParents')).toBe('new-parent');
    expect(patchUrl.searchParams.get('removeParents')).toBe('old-parent');

    await drive.deleteFile('f1');
    const trash = requests.filter((r) => r.method === 'PATCH').at(-1)!;
    expect(JSON.parse(trash.body as string)).toEqual({ trashed: true });
  });

  it('refreshes once on 401 and retries', async () => {
    const refresh = vi.fn(async () => 'access-token-2');
    let calls = 0;
    const { http, requests } = fakeHttp(() => {
      calls += 1;
      return calls === 1 ? jsonResponse(401, { error: { message: 'stale token' } }) : jsonResponse(200, { files: [] });
    });
    const drive = createGoogleDriveService({
      client: apiClient(http, { refreshAccessToken: refresh }),
    });
    await expect(drive.listFiles({})).resolves.toMatchObject({ files: [] });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(requests[1]!.headers?.Authorization).toBe('Bearer access-token-2');
  });

  it('normalizes provider errors without leaking request details', async () => {
    const { http } = fakeHttp(() => jsonResponse(404, { error: { message: 'File not found: SECRET-TOKEN-VALUE' } }));
    const drive = createGoogleDriveService({ client: apiClient(http) });
    await expect(drive.getFileMetadata('missing')).rejects.toBeInstanceOf(IntegrationProviderError);
  });
});

describe('Google spreadsheet listing (native selector)', () => {
  it('lists Google Sheets files only, excluding trashed items, with Shared Drives and metadata fields', async () => {
    const { http, requests } = fakeHttp(() =>
      jsonResponse(200, {
        files: [
          { id: 'sheet-1', name: 'Orders 2026', modifiedTime: '2026-12-01T10:00:00Z' },
          { id: 'sheet-2', name: 'Archive' },
          { id: undefined, name: 'skipped — no id' },
        ],
      }),
    );
    const result = await listGoogleSpreadsheetFiles(apiClient(http), { pageSize: 20 });
    expect(requests[0]!.url).toContain('drive/v3/files?');
    const params = new URL(requests[0]!.url).searchParams;
    expect(params.get('q')).toBe(
      "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
    );
    expect(params.get('fields')).toBe('nextPageToken,incompleteSearch,files(id,name,modifiedTime)');
    expect(params.get('pageSize')).toBe('20');
    expect(params.get('supportsAllDrives')).toBe('true');
    expect(params.get('includeItemsFromAllDrives')).toBe('true');
    expect(params.get('orderBy')).toBe('modifiedTime desc, name');
    expect(result.spreadsheets).toEqual([
      { spreadsheetId: 'sheet-1', name: 'Orders 2026', modifiedAt: '2026-12-01T10:00:00Z' },
      { spreadsheetId: 'sheet-2', name: 'Archive', modifiedAt: null },
    ]);
    expect(result.nextPageToken).toBeNull();
    expect(result.incomplete).toBe(false);
  });

  it('escapes search text into the name filter and passes the cursor page token', async () => {
    const { http, requests } = fakeHttp(() => jsonResponse(200, { files: [], nextPageToken: 'cursor-9', incompleteSearch: true }));
    const result = await listGoogleSpreadsheetFiles(apiClient(http), {
      search: "O'Brien \u0026 Co",
      pageToken: 'cursor-4',
      pageSize: 999,
    });
    const params = new URL(requests[0]!.url).searchParams;
    expect(params.get('q')).toContain("name contains 'O\\'Brien & Co'");
    expect(params.get('pageToken')).toBe('cursor-4');
    // Clamped to the Drive maximum of 100.
    expect(params.get('pageSize')).toBe('100');
    // incompleteSearch must surface as `incomplete`, never silently ignored.
    expect(result.incomplete).toBe(true);
    expect(result.nextPageToken).toBe('cursor-9');
  });

  it('normalizes provider failures for the listing call', async () => {
    const { http } = fakeHttp(() => jsonResponse(403, { error: { message: 'insufficientPermissions' } }));
    await expect(listGoogleSpreadsheetFiles(apiClient(http), {})).rejects.toBeInstanceOf(IntegrationProviderError);
  });
});

describe('Google Sheets adapter', () => {
  it('exposes listSpreadsheets through the SpreadsheetService contract (Drive files.list)', async () => {
    const { http, requests } = fakeHttp(() => jsonResponse(200, { files: [{ id: 'ws-1', name: 'Workbook' }] }));
    const service = createGoogleSheetsService({ client: apiClient(http) });
    const result = await service.listSpreadsheets({ search: 'work' });
    expect(requests[0]!.url).toContain('drive/v3/files?');
    expect(new URL(requests[0]!.url).searchParams.get('q')).toContain('name contains');
    expect(result.spreadsheets[0]).toEqual({ spreadsheetId: 'ws-1', name: 'Workbook', modifiedAt: null });
  });

  it('creates spreadsheets and lists worksheets', async () => {
    const { http } = fakeHttp((req) =>
      req.method === 'POST'
        ? jsonResponse(200, { spreadsheetId: 'ss-1', properties: { title: 'Budget' } })
        : jsonResponse(200, {
            spreadsheetId: 'ss-1',
            sheets: [
              { properties: { sheetId: 7, title: 'January', index: 0, gridProperties: { rowCount: 100, columnCount: 5 } } },
              { properties: { sheetId: 8, title: 'February', index: 1, gridProperties: { rowCount: 50, columnCount: 3 } } },
            ],
          }),
    );
    const sheets = createGoogleSheetsService({ client: apiClient(http) });
    await expect(sheets.createSpreadsheet({ title: 'Budget' })).resolves.toEqual({ spreadsheetId: 'ss-1', title: 'Budget' });
    await expect(sheets.listWorksheets('ss-1')).resolves.toEqual([
      { sheetId: 7, title: 'January', index: 0, rowCount: 100, columnCount: 5 },
      { sheetId: 8, title: 'February', index: 1, rowCount: 50, columnCount: 3 },
    ]);
  });

  it('reads, writes, appends, clears and exports ranges', async () => {
    const { http, requests } = fakeHttp((req) => {
      if (req.url.includes(':append')) return jsonResponse(200, {});
      if (req.url.includes(':clear')) return jsonResponse(200, {});
      if (req.method === 'PUT') return jsonResponse(200, {});
      if (req.url.includes('/values/')) return jsonResponse(200, { range: 'Sheet1!A1:B2', values: [['a', 1], ['b', true]] });
      return jsonResponse(200, { sheets: [{ properties: { sheetId: 1, title: 'Sheet1', index: 0 } }] });
    });
    const sheets = createGoogleSheetsService({ client: apiClient(http) });

    await expect(sheets.readRange({ spreadsheetId: 'ss-1', range: 'Sheet1!A1:B2' })).resolves.toEqual({
      range: 'Sheet1!A1:B2',
      values: [['a', 1], ['b', true]],
    });
    await sheets.writeRange({ spreadsheetId: 'ss-1', range: 'Sheet1!A1:B2', values: [['x', 2]] });
    await sheets.appendRows({ spreadsheetId: 'ss-1', range: 'Sheet1!A:B', values: [['y', 3]] });
    await sheets.clearRange({ spreadsheetId: 'ss-1', range: 'Sheet1!A1:B2' });
    await expect(sheets.exportSpreadsheet('ss-1')).resolves.toEqual({
      spreadsheetId: 'ss-1',
      sheets: [{ title: 'Sheet1', values: [['a', 1], ['b', true]] }],
    });

    const appendReq = requests.find((r) => r.url.includes(':append'))!;
    expect(appendReq.method).toBe('POST');
    const writeReq = requests.find((r) => r.method === 'PUT')!;
    expect(JSON.parse(writeReq.body as string)).toMatchObject({ values: [['x', 2]] });
  });
});
