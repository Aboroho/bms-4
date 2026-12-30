import type { IntegrationConnection } from '@prisma/client';

import { ValidationError } from '@/lib/errors';
import { canGlobal, canInStore } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { IntegrationDomainError } from '../domain/errors';
import type { IntegrationServiceId } from '../domain/types';
import type {
  SpreadsheetListResult,
  SpreadsheetService,
  StorageService,
} from '../domain/service-contracts';
import { isConnectionUsableInStore } from '../domain/scope-policy';
import {
  getProviderRegistration,
  providerSupportsService,
  type ProviderServiceContext,
} from '../infrastructure/provider-registry';
import { loadConnection } from './connection-store';
import { assertCanUseConnection } from './authorize-connection';
import { createTokenProvider } from './token-service';
import { decryptConnectionBundle, readConnectionEmail } from './credential-bundles';
import { loadPlatformCredentialBundle } from './credentials';
import { fetchGoogleHttp, type GoogleHttpClient } from '@/integrations/providers/google';

/**
 * Public resolution API for consuming features. Given an explicit connection
 * (or a listing of the usable ones), verifies existence, active status,
 * provider service support, scope compatibility and `use` permission, then
 * hands back a standardized service adapter. Token refresh and provider
 * mechanics never leak to the caller.
 */

export type AvailableConnection = {
  id: string;
  provider: string;
  /** The service this connection authorizes — always the requested one here. */
  serviceId: IntegrationServiceId;
  displayName: string;
  email: string | null;
  scopeType: IntegrationConnection['scopeType'];
  storeId: string | null;
};

export type ListAvailableInput = {
  service: IntegrationServiceId;
  /** Store context the results must be usable from (null = business-level). */
  storeId: string | null;
};

function canUse(user: SessionUser, row: IntegrationConnection): boolean {
  if (row.scopeType === 'BUSINESS') return canGlobal(user, 'integrations.business.use');
  return row.storeId !== null && canInStore(user, row.storeId, 'integrations.store.use');
}

export async function listAvailableConnections(
  user: SessionUser,
  input: ListAvailableInput,
): Promise<AvailableConnection[]> {
  const candidates = await prisma.integrationConnection.findMany({
    where: { connectionStatus: 'ACTIVE', disconnectedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  const usable: AvailableConnection[] = [];
  for (const row of candidates) {
    // A connection authorizes exactly one service: Drive connections never
    // appear in a Sheets listing (or vice versa).
    if (row.serviceId !== input.service) continue;
    if (!providerSupportsService(row.provider, input.service)) continue;
    if (!isConnectionUsableInStore(
      { scopeType: row.scopeType, storeId: row.storeId, connectionStatus: row.connectionStatus, disconnectedAt: row.disconnectedAt },
      input.storeId,
    )) continue;
    if (!canUse(user, row)) continue;
    usable.push({
      id: row.id,
      provider: row.provider,
      serviceId: row.serviceId as IntegrationServiceId,
      displayName: row.displayName,
      email: readConnectionEmail(row.encryptedCredentials),
      scopeType: row.scopeType,
      storeId: row.storeId,
    });
  }
  return usable;
}

async function resolveUsableConnection(
  user: SessionUser,
  input: { connectionId: string; service: IntegrationServiceId; storeId: string | null },
): Promise<IntegrationConnection> {
  const connection = await loadConnection(prisma, input.connectionId);
  if (!connection) throw new ValidationError('Connection not found.');
  if (connection.connectionStatus !== 'ACTIVE' || connection.disconnectedAt) {
    throw new IntegrationDomainError('This connection is not active. Reconnect or reauthorize it before use.', 'INTEGRATION_CONNECTION_INACTIVE');
  }
  if (!providerSupportsService(connection.provider, input.service)) {
    throw new IntegrationDomainError(
      `The ${connection.provider} connection does not provide the requested service.`,
      'INTEGRATION_PROVIDER',
    );
  }
  // The connection's own service must match the requested one exactly:
  // storage resolution accepts only storage connections, never spreadsheet.
  if (connection.serviceId !== input.service) {
    throw new IntegrationDomainError(
      `This connection is for ${connection.serviceId}, not for ${input.service}. Connect the ${input.service} service separately.`,
      'INTEGRATION_SERVICE_MISMATCH',
    );
  }
  assertCanUseConnection(user, connection, input.storeId);
  return connection;
}

function serviceContext(connection: IntegrationConnection, http: GoogleHttpClient): ProviderServiceContext {
  const tokens = createTokenProvider(connection, http);
  return {
    http,
    getAccessToken: tokens.getAccessToken,
    refreshAccessToken: tokens.refreshAccessToken,
  };
}

export async function getStorageService(
  user: SessionUser,
  input: { connectionId: string; storeId: string | null; http?: GoogleHttpClient },
): Promise<StorageService> {
  const connection = await resolveUsableConnection(user, { ...input, service: 'storage' });
  const registration = getProviderRegistration(connection.provider);
  if (!registration?.createStorageService) {
    throw new IntegrationDomainError(`Provider "${connection.provider}" has no storage service.`, 'INTEGRATION_PROVIDER');
  }
  return registration.createStorageService(serviceContext(connection, input.http ?? fetchGoogleHttp));
}

export async function getSpreadsheetService(
  user: SessionUser,
  input: { connectionId: string; storeId: string | null; http?: GoogleHttpClient },
): Promise<SpreadsheetService> {
  const connection = await resolveUsableConnection(user, { ...input, service: 'spreadsheet' });
  const registration = getProviderRegistration(connection.provider);
  if (!registration?.createSpreadsheetService) {
    throw new IntegrationDomainError(`Provider "${connection.provider}" has no spreadsheet service.`, 'INTEGRATION_PROVIDER');
  }
  return registration.createSpreadsheetService(serviceContext(connection, input.http ?? fetchGoogleHttp));
}

function buildSpreadsheetService(connection: IntegrationConnection, http?: GoogleHttpClient): SpreadsheetService {
  const registration = getProviderRegistration(connection.provider);
  if (!registration?.createSpreadsheetService) {
    throw new IntegrationDomainError(`Provider "${connection.provider}" has no spreadsheet service.`, 'INTEGRATION_PROVIDER');
  }
  return registration.createSpreadsheetService(serviceContext(connection, http ?? fetchGoogleHttp));
}

/**
 * System (no-user) spreadsheet resolution for durable background workers.
 * Every non-user invariant of `resolveUsableConnection` still applies —
 * the connection must exist, be ACTIVE, provide exactly the spreadsheet
 * service, and be scope-compatible with the store — but no interactive
 * `use` permission is checked because no user is present. Callers must be
 * server-only worker code paths that operate on destinations the user
 * already authorized at configuration time; this function must never be
 * exposed through a client-callable action with a browser-supplied id.
 * Authorization model: Google access is granted interactively while a
 * permissioned administrator configures the destination (the interactive
 * picker/metadata paths apply the normal per-user `use` checks). The
 * durable worker then only drains outbox rows for destinations already
 * saved into a store's enabled profile — it never creates new access,
 * never acts on browser-supplied connection ids, and fails per-row when
 * the connection is missing/inactive/unusable.
 */
export async function getSpreadsheetServiceForSystem(input: {
  connectionId: string;
  storeId: string | null;
  http?: GoogleHttpClient;
}): Promise<SpreadsheetService> {
  const connection = await loadConnection(prisma, input.connectionId);
  if (!connection) throw new ValidationError('Connection not found.');
  if (connection.connectionStatus !== 'ACTIVE' || connection.disconnectedAt) {
    throw new IntegrationDomainError('This connection is not active. Reconnect or reauthorize it before use.', 'INTEGRATION_CONNECTION_INACTIVE');
  }
  if (!providerSupportsService(connection.provider, 'spreadsheet')) {
    throw new IntegrationDomainError(
      `The ${connection.provider} connection does not provide the spreadsheet service.`,
      'INTEGRATION_PROVIDER',
    );
  }
  if (connection.serviceId !== 'spreadsheet') {
    throw new IntegrationDomainError(
      `This connection is for ${connection.serviceId}, not for spreadsheet. Connect the spreadsheet service separately.`,
      'INTEGRATION_SERVICE_MISMATCH',
    );
  }
  const usable = isConnectionUsableInStore(
    { scopeType: connection.scopeType, storeId: connection.storeId, connectionStatus: connection.connectionStatus, disconnectedAt: connection.disconnectedAt },
    input.storeId,
  );
  if (!usable) {
    throw new IntegrationDomainError('This connection cannot be used in this store.', 'INTEGRATION_SCOPE');
  }
  return buildSpreadsheetService(connection, input.http);
}

export const GOOGLE_PICKER_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * Read-only, account-wide Drive metadata scope required by the native
 * spreadsheet listing. Google classifies it as a RESTRICTED scope (see the
 * provider scope constants and the order-spreadsheet-sync docs).
 */
export const GOOGLE_DRIVE_METADATA_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';

export type ConnectionSpreadsheetsInput = {
  connectionId: string;
  storeId: string | null;
  search?: string | null;
  pageToken?: string | null;
  pageSize?: number;
  /** Test injection: a custom Google HTTP client (production uses fetchGoogleHttp). */
  http?: GoogleHttpClient;
};

/** Scope a connection must hold for native account-wide listing to work. */
function connectionHoldsScope(connection: IntegrationConnection, scope: string): boolean {
  const granted = new Set((connection.grantedScopes ?? '').split(/\s+/).filter(Boolean));
  try {
    const bundleScopes = decryptConnectionBundle(connection.encryptedCredentials).grantedScopes ?? '';
    for (const entry of bundleScopes.split(/\s+/).filter(Boolean)) granted.add(entry);
  } catch {
    // A malformed bundle fails closed below via the token call; scope
    // inference from the row alone is enough to decide reauthorization.
  }
  return granted.has(scope);
}

/**
 * Server-side spreadsheet listing for the native selector (Method B of the
 * order spreadsheet destination editor). Resolves the connection exactly
 * like service resolution (provider/service/active/store-scope/`use`
 * permission), additionally requires the read-only
 * `drive.metadata.readonly` grant — connections authorized before that
 * scope existed get a reauthorization-required error, never a silent
 * broadening — and then lists spreadsheets through the SAME provider
 * adapter used for everything else. Returns only safe metadata (id, name,
 * modified date); no contents, no storage paths, no tokens.
 */
export async function listConnectionSpreadsheets(
  user: SessionUser,
  input: ConnectionSpreadsheetsInput,
): Promise<SpreadsheetListResult> {
  const connection = await resolveUsableConnection(user, { ...input, service: 'spreadsheet' });
  if (!connectionHoldsScope(connection, GOOGLE_DRIVE_METADATA_READONLY_SCOPE)) {
    throw new IntegrationDomainError(
      'This Google Sheets connection was authorized before account-wide spreadsheet listing was enabled. Reauthorize the connection (Integrations) to grant read-only metadata access, or use “Browse Google Drive” instead.',
      'METADATA_SCOPE_REAUTHORIZATION_REQUIRED',
    );
  }
  const service = await getSpreadsheetService(user, {
    connectionId: input.connectionId,
    storeId: input.storeId,
    http: input.http,
  });
  return service.listSpreadsheets({
    search: input.search ?? null,
    pageToken: input.pageToken ?? null,
    pageSize: input.pageSize,
  });
}

export type SpreadsheetPickerSession = {
  /** Short-lived OAuth access token for the Picker; never a refresh token. */
  accessToken: string;
  /** Public browser developer key when configured (not an OAuth secret). */
  apiKey: string | null;
  /** Numeric Google Cloud project number for PickerBuilder.setAppId, or null when unconfigured/invalid. */
  projectNumber: string | null;
  email: string | null;
};

/**
 * Narrow, authenticated Picker session for ONE already-authorized Sheets
 * connection. Re-validates provider/service/active/scope/`use` permission
 * exactly like service resolution, additionally requires the narrow
 * `drive.file` grant (existing connections authorized before Picker support
 * are told to reauthorize), and returns only a short-lived access token
 * (through the existing refresh lifecycle) plus the optional public API
 * key. Refresh tokens and OAuth secrets never leave the server.
 */
export async function getSpreadsheetPickerSession(
  user: SessionUser,
  input: { connectionId: string; storeId: string | null; http?: GoogleHttpClient },
): Promise<SpreadsheetPickerSession> {
  const connection = await resolveUsableConnection(user, { ...input, service: 'spreadsheet' });
  const granted = new Set((connection.grantedScopes ?? '').split(/\s+/).filter(Boolean));
  try {
    const bundleScopes = decryptConnectionBundle(connection.encryptedCredentials).grantedScopes ?? '';
    for (const scope of bundleScopes.split(/\s+/).filter(Boolean)) granted.add(scope);
  } catch {
    // A malformed bundle fails closed below via the token call; scope
    // inference from the row alone is enough to decide reauthorization.
  }
  if (!granted.has(GOOGLE_PICKER_DRIVE_FILE_SCOPE)) {
    throw new IntegrationDomainError(
      'This Google Sheets connection was authorized before spreadsheet picking was enabled. Reauthorize the connection (Integrations) to grant file-selection access, then try again.',
      'PICKER_REAUTHORIZATION_REQUIRED',
    );
  }
  const http = input.http ?? fetchGoogleHttp;
  const tokens = createTokenProvider(connection, http);
  const accessToken = await tokens.getAccessToken();
  let apiKey: string | null = null;
  let projectNumber: string | null = null;
  try {
    const platform = await loadPlatformCredentialBundle(connection.provider);
    apiKey = platform.apiKey?.trim() ? platform.apiKey.trim() : null;
    const configuredProjectNumber = platform.projectNumber?.trim() ?? '';
    // setAppId requires the numeric project number; anything else (blank,
    // a project ID slug) is reported as missing so the UI can say so clearly.
    projectNumber = /^\d+$/.test(configuredProjectNumber) ? configuredProjectNumber : null;
  } catch {
    apiKey = null;
    projectNumber = null;
  }
  return {
    accessToken,
    apiKey,
    projectNumber,
    email: readConnectionEmail(connection.encryptedCredentials),
  };
}
