import type { IntegrationConnection } from '@prisma/client';

import { prisma, type Tx } from '@/lib/db';
import type { IntegrationScope } from '../domain/types';
import { assertScopeStoreInvariant } from '../domain/scope-policy';
import { encryptConnectionBundle, type ConnectionTokenBundle } from './credential-bundles';

/**
 * Persistence for connected accounts. Permission checks live in the
 * commands that call these helpers; this module only moves rows. The scope
 * invariant is re-asserted here so no caller can persist a malformed scope
 * even if its own validation is bypassed.
 */

export type ConnectionKey = {
  provider: string;
  /** The one service this connection authorizes (Drive ≠ Sheets). */
  serviceId: string;
  externalAccountId: string;
  scopeType: IntegrationScope;
  storeId: string | null;
};

export async function loadConnection(tx: Tx | typeof prisma, connectionId: string): Promise<IntegrationConnection | null> {
  return tx.integrationConnection.findUnique({ where: { id: connectionId } });
}

export async function findConnectionByKey(
  tx: Tx | typeof prisma,
  key: ConnectionKey,
): Promise<IntegrationConnection | null> {
  return tx.integrationConnection.findFirst({
    where: {
      provider: key.provider,
      serviceId: key.serviceId,
      externalAccountId: key.externalAccountId,
      scopeType: key.scopeType,
      storeId: key.storeId,
    },
  });
}

export type UpsertConnectionInput = ConnectionKey & {
  displayName: string;
  bundle: ConnectionTokenBundle;
  createdById: string;
};

/**
 * Records a successful OAuth connection, reactivating the existing row for
 * the same provider + service + external account + scope when one exists
 * (including a previously disconnected one) instead of duplicating it. The
 * same account's connection for a different service is a different row.
 */
export async function upsertConnectionFromTokens(tx: Tx, input: UpsertConnectionInput): Promise<IntegrationConnection> {
  assertScopeStoreInvariant(input.scopeType, input.storeId);
  const encrypted = encryptConnectionBundle(input.bundle);
  const expiresAt = input.bundle.expiresAt ? new Date(input.bundle.expiresAt) : null;
  const existing = await findConnectionByKey(tx, input);
  if (existing) {
    return tx.integrationConnection.update({
      where: { id: existing.id },
      data: {
        displayName: input.displayName,
        encryptedCredentials: encrypted,
        grantedScopes: input.bundle.grantedScopes,
        connectionStatus: 'ACTIVE',
        expiresAt,
        lastVerifiedAt: new Date(),
        lastError: null,
        disconnectedAt: null,
      },
    });
  }
  return tx.integrationConnection.create({
    data: {
      provider: input.provider,
      serviceId: input.serviceId,
      externalAccountId: input.externalAccountId,
      displayName: input.displayName,
      scopeType: input.scopeType,
      storeId: input.storeId,
      encryptedCredentials: encrypted,
      grantedScopes: input.bundle.grantedScopes,
      connectionStatus: 'ACTIVE',
      expiresAt,
      lastVerifiedAt: new Date(),
      createdById: input.createdById,
    },
  });
}

export async function updateConnectionTokens(
  tx: Tx,
  connectionId: string,
  bundle: ConnectionTokenBundle,
): Promise<void> {
  await tx.integrationConnection.update({
    where: { id: connectionId },
    data: {
      encryptedCredentials: encryptConnectionBundle(bundle),
      grantedScopes: bundle.grantedScopes || undefined,
      expiresAt: bundle.expiresAt ? new Date(bundle.expiresAt) : null,
    },
  });
}

export async function markConnectionVerified(tx: Tx, connectionId: string): Promise<void> {
  await tx.integrationConnection.update({
    where: { id: connectionId },
    data: { connectionStatus: 'ACTIVE', lastVerifiedAt: new Date(), lastError: null },
  });
}

export async function markConnectionError(
  tx: Tx,
  connectionId: string,
  status: 'ERROR' | 'REVOKED',
  message: string,
): Promise<void> {
  await tx.integrationConnection.update({
    where: { id: connectionId },
    data: { connectionStatus: status, lastError: message.slice(0, 500) },
  });
}

/** Disconnects: drops the stored tokens and stamps the disconnect time. */
export async function markConnectionDisconnected(tx: Tx, connectionId: string): Promise<void> {
  await tx.integrationConnection.update({
    where: { id: connectionId },
    data: {
      connectionStatus: 'DISCONNECTED',
      disconnectedAt: new Date(),
      encryptedCredentials: '',
      lastError: null,
    },
  });
}

export async function listBusinessConnections() {
  return prisma.integrationConnection.findMany({
    where: { scopeType: 'BUSINESS' },
    orderBy: { createdAt: 'desc' },
    include: { store: false },
  });
}

export async function listStoreConnections(storeIds: string[]) {
  if (storeIds.length === 0) return [];
  return prisma.integrationConnection.findMany({
    where: { scopeType: 'STORE', storeId: { in: storeIds } },
    orderBy: { createdAt: 'desc' },
    include: { store: { select: { id: true, name: true } } },
  });
}
