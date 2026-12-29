import type { IntegrationConnection } from '@prisma/client';

import { ValidationError } from '@/lib/errors';
import { getStoresWithPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { IntegrationDomainError, IntegrationProviderError } from '../domain/errors';
import type { IntegrationConnectionStatus, IntegrationScope, IntegrationServiceId } from '../domain/types';
import { getProviderDefinition, getProviderRegistration, listProviderDefinitions } from '../infrastructure/provider-registry';
import { readConnectionEmail } from './credential-bundles';
import { loadConnection, markConnectionDisconnected, markConnectionError, markConnectionVerified } from './connection-store';
import {
  assertCanManageConnection,
  canViewBusinessConnections,
  viewableStoreIds,
} from './authorize-connection';
import { ensureFreshAccessToken } from './token-service';
import { recordIntegrationActivity } from './audit';
import { isProviderConfigured } from './credentials';
import { fetchGoogleHttp, type GoogleHttpClient } from '@/integrations/providers/google';

/**
 * Connected-account reads and lifecycle commands. Views never include
 * credential material — only safe display metadata.
 */

export type ConnectionView = {
  id: string;
  provider: string;
  providerName: string;
  providerLogoPath: string;
  /** The ONE service this connection authorizes (Drive ≠ Sheets). */
  serviceId: IntegrationServiceId;
  serviceName: string;
  serviceLogoPath: string;
  displayName: string;
  email: string | null;
  scopeType: IntegrationScope;
  storeId: string | null;
  storeName: string | null;
  status: IntegrationConnectionStatus;
  grantedScopes: string[];
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  connectedAt: string;
  lastError: string | null;
};

export type ProviderCatalogEntry = {
  id: string;
  name: string;
  description: string;
  logoPath: string;
  authMethod: string;
  services: { id: IntegrationServiceId; name: string; description: string; logoPath: string }[];
  /** Whether Super Administrator platform credentials are saved. */
  configured: boolean;
  supportsOAuth: boolean;
};

export async function listProviderCatalog(): Promise<ProviderCatalogEntry[]> {
  const entries: ProviderCatalogEntry[] = [];
  for (const definition of listProviderDefinitions()) {
    entries.push({
      id: definition.id,
      name: definition.name,
      description: definition.description,
      logoPath: definition.logoPath,
      authMethod: definition.authMethod,
      services: definition.services,
      configured: await isProviderConfigured(definition.id),
      supportsOAuth: Boolean(getProviderRegistration(definition.id)?.oauth),
    });
  }
  return entries;
}

function readEmail(row: IntegrationConnection): string | null {
  return readConnectionEmail(row.encryptedCredentials);
}

export function toConnectionView(row: IntegrationConnection, storeName: string | null): ConnectionView {
  const definition = getProviderDefinition(row.provider);
  const service = definition?.services.find((s) => s.id === row.serviceId);
  return {
    id: row.id,
    provider: row.provider,
    providerName: definition?.name ?? row.provider,
    providerLogoPath: definition?.logoPath ?? '',
    serviceId: row.serviceId as IntegrationServiceId,
    serviceName: service?.name ?? row.serviceId,
    serviceLogoPath: service?.logoPath ?? '',
    displayName: row.displayName,
    email: readEmail(row),
    scopeType: row.scopeType,
    storeId: row.storeId,
    storeName,
    status: row.connectionStatus,
    grantedScopes: row.grantedScopes ? row.grantedScopes.split(/\s+/).filter(Boolean) : [],
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    lastVerifiedAt: row.lastVerifiedAt ? row.lastVerifiedAt.toISOString() : null,
    connectedAt: row.createdAt.toISOString(),
    lastError: row.lastError,
  };
}

/** All connections the user may view, across the scopes they hold `view` in. */
export async function listVisibleConnections(user: SessionUser): Promise<ConnectionView[]> {
  const views: ConnectionView[] = [];
  if (canViewBusinessConnections(user)) {
    const business = await prisma.integrationConnection.findMany({
      where: { scopeType: 'BUSINESS' },
      orderBy: { createdAt: 'desc' },
    });
    for (const row of business) views.push(toConnectionView(row, null));
  }
  const storeIds = viewableStoreIds(user);
  if (storeIds.length > 0) {
    const storeRows = await prisma.integrationConnection.findMany({
      where: { scopeType: 'STORE', storeId: { in: storeIds } },
      orderBy: { createdAt: 'desc' },
      include: { store: { select: { id: true, name: true } } },
    });
    for (const row of storeRows) views.push(toConnectionView(row, row.store?.name ?? null));
  }
  return views;
}

export type ManageableStoreOption = { id: string; name: string };

/**
 * Stores the user may create STORE-scoped connections in (holds
 * `integrations.store.manage` there). Server-side filter — the client never
 * decides which stores to offer. Active, non-deleted stores only.
 */
export async function listManageableStores(user: SessionUser): Promise<ManageableStoreOption[]> {
  const storeIds = getStoresWithPermission(user, 'integrations.store.manage');
  if (storeIds.length === 0) return [];
  const stores = await prisma.store.findMany({
    where: { id: { in: storeIds }, isActive: true, deletedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  return stores;
}

async function loadConnectionOrThrow(connectionId: string): Promise<IntegrationConnection> {
  const row = await loadConnection(prisma, connectionId);
  if (!row) throw new ValidationError('Connection not found.');
  return row;
}

export type TestConnectionResult = {
  connectionId: string;
  status: 'ACTIVE';
  lastVerifiedAt: string;
};

/** Verifies a connection live (fresh token + provider identity probe). */
export async function testConnection(
  user: SessionUser,
  connectionId: string,
  http: GoogleHttpClient = fetchGoogleHttp,
): Promise<TestConnectionResult> {
  const connection = await loadConnectionOrThrow(connectionId);
  assertCanManageConnection(user, connection);
  if (connection.disconnectedAt) {
    throw new ValidationError('This connection has been disconnected. Reconnect the account first.');
  }
  const registration = getProviderRegistration(connection.provider);
  if (!registration?.oauth) {
    throw new IntegrationDomainError(`Provider "${connection.provider}" does not support connection testing.`, 'INTEGRATION_PROVIDER');
  }
  try {
    const accessToken = await ensureFreshAccessToken(connection, http);
    // Service-aware probe: a Drive connection must prove Drive access, a
    // Sheets connection Sheets access — identity alone proves neither.
    await registration.oauth.testConnection(http, accessToken, connection.serviceId as IntegrationServiceId);
  } catch (error) {
    const revoked = error instanceof IntegrationProviderError && error.providerErrorCode === 'invalid_grant';
    const message = error instanceof Error ? error.message : 'The connection test failed.';
    await prisma.$transaction((tx) =>
      markConnectionError(tx, connection.id, revoked ? 'REVOKED' : 'ERROR', message),
    );
    await prisma.$transaction((tx) =>
      recordIntegrationActivity(tx, user, {
        action: 'INTEGRATION_CONNECTION_TEST_FAILED',
        entityType: 'IntegrationConnection',
        entityId: connection.id,
        provider: connection.provider,
        serviceId: connection.serviceId,
        connectionId: connection.id,
        scopeType: connection.scopeType,
        storeId: connection.storeId,
        operation: 'TEST_CONNECTION',
        result: 'FAILURE',
        message,
      }),
    );
    throw error;
  }
  const verifiedAt = new Date();
  await prisma.$transaction(async (tx) => {
    await markConnectionVerified(tx, connection.id);
    await recordIntegrationActivity(tx, user, {
      action: 'INTEGRATION_CONNECTION_TESTED',
      entityType: 'IntegrationConnection',
      entityId: connection.id,
      provider: connection.provider,
      serviceId: connection.serviceId,
      connectionId: connection.id,
      scopeType: connection.scopeType,
      storeId: connection.storeId,
      operation: 'TEST_CONNECTION',
      result: 'SUCCESS',
    });
  });
  return { connectionId: connection.id, status: 'ACTIVE', lastVerifiedAt: verifiedAt.toISOString() };
}

/** Disconnects one connection (tokens dropped); other connections are untouched. */
export async function disconnectConnection(user: SessionUser, connectionId: string): Promise<void> {
  const connection = await loadConnectionOrThrow(connectionId);
  assertCanManageConnection(user, connection);
  await prisma.$transaction(async (tx) => {
    await markConnectionDisconnected(tx, connection.id);
    await recordIntegrationActivity(tx, user, {
      action: 'INTEGRATION_CONNECTION_DISCONNECTED',
      entityType: 'IntegrationConnection',
      entityId: connection.id,
      provider: connection.provider,
      serviceId: connection.serviceId,
      connectionId: connection.id,
      scopeType: connection.scopeType,
      storeId: connection.storeId,
      operation: 'DISCONNECT',
      result: 'SUCCESS',
    });
  });
}
