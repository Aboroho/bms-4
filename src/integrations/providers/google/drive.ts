import type {
  StorageFile,
  StorageListRequest,
  StorageService,
  StorageUploadRequest,
} from '@/features/integrations/domain/service-contracts';
import { GoogleApiClient } from './http';

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,mimeType,size,parents,createdTime,modifiedTime,webViewLink';

type DriveFileJson = {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
};

function toStorageFile(file: DriveFileJson): StorageFile {
  const size = file.size ? Number(file.size) : null;
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType ?? null,
    sizeBytes: Number.isFinite(size) ? size : null,
    folderId: file.parents?.[0] ?? null,
    isFolder: file.mimeType === FOLDER_MIME,
    createdAt: file.createdTime ?? null,
    modifiedAt: file.modifiedTime ?? null,
    webViewLink: file.webViewLink ?? null,
  };
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export type GoogleServiceDeps = {
  client: GoogleApiClient;
};

const SPREADSHEET_MIME = 'application/vnd.google-apps.spreadsheet';
const SPREADSHEET_LIST_FIELDS = 'nextPageToken,incompleteSearch,files(id,name,modifiedTime)';

export type GoogleSpreadsheetListRequest = {
  search?: string | null;
  pageToken?: string | null;
  pageSize?: number;
};

export type GoogleSpreadsheetListResult = {
  spreadsheets: Array<{ spreadsheetId: string; name: string; modifiedAt: string | null }>;
  nextPageToken: string | null;
  incomplete: boolean;
};

/**
 * Drive `files.list` filtered to Google Sheets files only, excluding
 * trashed items, including Shared Drives (`supportsAllDrives` +
 * `includeItemsFromAllDrives`). Requests metadata fields only — never
 * contents. Google reports `incompleteSearch: true` when it could not
 * apply the query to every corpus it normally searches (e.g. some Shared
 * Drives); that flag is surfaced instead of silently claiming complete
 * results. Metadata listing requires the read-only
 * `drive.metadata.readonly` grant; callers enforce that scope check
 * before this adapter runs.
 */
export async function listGoogleSpreadsheetFiles(
  client: GoogleApiClient,
  request: GoogleSpreadsheetListRequest,
): Promise<GoogleSpreadsheetListResult> {
  const clauses = [`mimeType = '${SPREADSHEET_MIME}'`, 'trashed = false'];
  const search = request.search?.trim();
  if (search) clauses.push(`name contains '${escapeQueryValue(search)}'`);
  const params = new URLSearchParams({
    q: clauses.join(' and '),
    fields: SPREADSHEET_LIST_FIELDS,
    pageSize: String(Math.min(Math.max(request.pageSize ?? 20, 1), 100)),
    orderBy: 'modifiedTime desc, name',
    // Shared Drives: search every drive the account can access, not just My Drive.
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (request.pageToken) params.set('pageToken', request.pageToken);
  const result = await client.requestJson<{
    files?: Array<{ id?: string; name?: string; modifiedTime?: string }>;
    nextPageToken?: string;
    incompleteSearch?: boolean;
  }>({
    method: 'GET',
    url: `${DRIVE_FILES_URL}?${params.toString()}`,
  });
  return {
    spreadsheets: (result.files ?? [])
      .filter((file): file is { id: string; name?: string; modifiedTime?: string } => Boolean(file.id))
      .map((file) => ({
        spreadsheetId: file.id,
        name: file.name ?? file.id,
        modifiedAt: file.modifiedTime ?? null,
      })),
    nextPageToken: result.nextPageToken ?? null,
    incomplete: result.incompleteSearch === true,
  };
}

export function createGoogleDriveService({ client }: GoogleServiceDeps): StorageService {
  const fetchMetadata = async (fileId: string): Promise<DriveFileJson> =>
    client.requestJson<DriveFileJson>({
      method: 'GET',
      url: `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}`,
    });

  return {
    async listFiles(request: StorageListRequest) {
      const clauses = ['trashed = false'];
      if (request.folderId) clauses.push(`'${escapeQueryValue(request.folderId)}' in parents`);
      const params = new URLSearchParams({
        q: clauses.join(' and '),
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: String(Math.min(Math.max(request.pageSize ?? 100, 1), 1000)),
        orderBy: 'folder,name',
      });
      if (request.pageToken) params.set('pageToken', request.pageToken);
      const result = await client.requestJson<{ files?: DriveFileJson[]; nextPageToken?: string }>({
        method: 'GET',
        url: `${DRIVE_FILES_URL}?${params.toString()}`,
      });
      return {
        files: (result.files ?? []).map(toStorageFile),
        nextPageToken: result.nextPageToken ?? null,
      };
    },

    async getFileMetadata(fileId) {
      return toStorageFile(await fetchMetadata(fileId));
    },

    async downloadFile(fileId) {
      const metadata = await fetchMetadata(fileId);
      const content = await client.requestBytes({
        method: 'GET',
        url: `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media`,
      });
      return { name: metadata.name, mimeType: metadata.mimeType ?? null, content };
    },

    async uploadFile(request: StorageUploadRequest) {
      const boundary = `bms-integration-boundary-${Date.now().toString(36)}`;
      const metadata: Record<string, unknown> = { name: request.name };
      if (request.folderId) metadata.parents = [request.folderId];
      const head = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${request.mimeType}\r\n\r\n`,
        'utf8',
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const body = Buffer.concat([head, Buffer.from(request.content), tail]);
      const created = await client.requestJson<DriveFileJson>({
        method: 'POST',
        url: `${DRIVE_UPLOAD_URL}?uploadType=multipart&fields=${FILE_FIELDS}`,
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      });
      return toStorageFile(created);
    },

    async createFolder(request) {
      const body: Record<string, unknown> = { name: request.name, mimeType: FOLDER_MIME };
      if (request.parentId) body.parents = [request.parentId];
      const created = await client.requestJson<DriveFileJson>({
        method: 'POST',
        url: `${DRIVE_FILES_URL}?fields=${FILE_FIELDS}`,
        body: JSON.stringify(body),
      });
      return toStorageFile(created);
    },

    async moveFile(request) {
      const current = await fetchMetadata(request.fileId);
      const params = new URLSearchParams({ fields: FILE_FIELDS });
      if (request.newParentId) params.set('addParents', request.newParentId);
      const previous = current.parents?.[0];
      if (previous && previous !== request.newParentId) params.set('removeParents', previous);
      const moved = await client.requestJson<DriveFileJson>({
        method: 'PATCH',
        url: `${DRIVE_FILES_URL}/${encodeURIComponent(request.fileId)}?${params.toString()}`,
        body: '{}',
      });
      return toStorageFile(moved);
    },

    async deleteFile(fileId) {
      // Trash instead of permanent delete: recoverable, and works under the
      // least-privilege drive.file scope for files this app did not create.
      await client.requestJson<unknown>({
        method: 'PATCH',
        url: `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`,
        body: JSON.stringify({ trashed: true }),
      });
    },
  };
}
