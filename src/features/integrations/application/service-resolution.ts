import type { IntegrationConnection } from '@prisma/client';

import { ValidationError } from '@/lib/errors';
import { canGlobal, canInStore } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { IntegrationDomainError } from '../domain/errors';
import type { IntegrationServiceId } from '../domain/types';
import type { SpreadsheetService, StorageService } from '../domain/service-contracts';
import { isConnectionUsableInStore } from '../domain/scope-policy';
import {
  getProviderRegistration,
  providerSupportsService,
  type ProviderServiceContext,
} from '../infrastructure/provider-registry';
import { loadConnection } from './connection-store';
import { assertCanUseConnection } from './authorize-connection';
import { createTokenProvider } from './token-service';
import { readConnectionEmail } from './credential-bundles';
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
