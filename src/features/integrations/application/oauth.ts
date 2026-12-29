import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { ValidationError } from '@/lib/errors';
import {
  requireGlobalPermission,
  requireResourceStorePermission,
} from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { IntegrationDomainError, IntegrationScopeError } from '../domain/errors';
import { assertScopeStoreInvariant } from '../domain/scope-policy';
import type { IntegrationScope, IntegrationServiceId } from '../domain/types';
import { getProviderRegistration, providerSupportsService } from '../infrastructure/provider-registry';
import { decryptConnectionBundle, type ConnectionTokenBundle } from './credential-bundles';
import { loadPlatformCredentialBundle } from './credentials';
import { findConnectionByKey, loadConnection, upsertConnectionFromTokens } from './connection-store';
import { recordIntegrationActivity } from './audit';
import { fetchGoogleHttp, type GoogleHttpClient } from '@/integrations/providers/google';

/**
 * OAuth connection lifecycle (begin → callback). State is double-bound: a
 * random value travels in the authorization URL and in an httpOnly cookie,
 * and only its SHA-256 hash is persisted (one-time, expiring), mirroring the
 * Meta flow's CSRF posture. Permissions are rechecked both at begin and in
 * the callback against the scope recorded at begin time.
 */

export const INTEGRATION_OAUTH_STATE_COOKIE = 'bms_integration_oauth_state';
const STATE_TTL_MS = 10 * 60 * 1000;

export function hashOAuthState(rawState: string): string {
  return createHash('sha256').update(rawState, 'utf8').digest('hex');
}

function stateAllEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function assertManageForScope(user: SessionUser, scopeType: IntegrationScope, storeId: string | null): void {
  if (scopeType === 'BUSINESS') {
    requireGlobalPermission(user, 'integrations.business.manage');
  } else {
    requireResourceStorePermission(user, storeId ?? '', 'integrations.store.manage');
  }
}

export type BeginConnectInput = {
  /** Required unless `connectionId` identifies an existing connection. */
  provider?: string;
  /**
   * The ONE service being connected (e.g. Google Drive `storage`) — required
   * unless `connectionId` identifies an existing connection, whose service
   * is retained on reauthorization and can never change.
   */
  serviceId?: IntegrationServiceId;
  scopeType: IntegrationScope;
  storeId?: string | null;
  /** When set (reauthorize), provider/service/scope/store come from this connection record. */
  connectionId?: string | null;
};

export type BeginConnectResult = {
  authorizeUrl: string;
  state: string;
  cookieName: string;
  cookieMaxAgeSec: number;
};

export async function beginProviderConnect(user: SessionUser, input: BeginConnectInput): Promise<BeginConnectResult> {
  let scopeType = input.scopeType;
  let storeId: string | null = input.storeId ?? null;
  const connectionId: string | null = input.connectionId ?? null;
  let providerId = input.provider ?? '';
  let serviceId: string = input.serviceId ?? '';

  if (connectionId) {
    const connection = await loadConnection(prisma, connectionId);
    if (!connection) throw new ValidationError('Connection not found.');
    providerId = connection.provider;
    // Reauthorization retains the connection's original service — it can
    // never silently turn a Drive connection into a Sheets one (or back).
    serviceId = connection.serviceId;
    if (input.serviceId && input.serviceId !== serviceId) {
      throw new ValidationError('Reauthorization keeps the connection\'s original service. Connect that service separately instead.');
    }
    scopeType = connection.scopeType;
    storeId = connection.storeId;
    assertManageForScope(user, scopeType, storeId);
  } else {
    assertScopeStoreInvariant(scopeType, storeId);
    assertManageForScope(user, scopeType, storeId);
    if (scopeType === 'STORE') {
      const store = await prisma.store.findUnique({
        where: { id: storeId ?? '' },
        select: { id: true, isActive: true, deletedAt: true },
      });
      if (!store || store.deletedAt || !store.isActive) {
        throw new ValidationError('The selected store is not available for a new connection.');
      }
    }
  }

  const registration = getProviderRegistration(providerId);
  if (!registration) throw new ValidationError(`Unknown integration provider "${providerId}".`);
  if (!registration.oauth) {
    throw new IntegrationDomainError(`Provider "${providerId}" does not connect accounts via OAuth.`, 'INTEGRATION_PROVIDER');
  }
  if (!serviceId) {
    throw new ValidationError('Choose the service to connect (each service is authorized separately).');
  }
  if (!providerSupportsService(providerId, serviceId as IntegrationServiceId)) {
    throw new ValidationError(`Provider "${providerId}" does not offer the "${serviceId}" service.`);
  }

  const platform = await loadPlatformCredentialBundle(providerId);
  const rawState = randomBytes(32).toString('base64url');
  const authorizeUrl = registration.oauth.buildAuthorizeUrl({
    platformCredentials: platform,
    serviceId: serviceId as IntegrationServiceId,
    state: rawState,
  });
  if (!authorizeUrl) {
    const problems = registration.oauthConfigurationView?.()?.problems ?? [];
    throw new IntegrationDomainError(
      problems.length > 0
        ? problems.join(' ')
        : 'The provider is configured, but BMS has no valid public base URL to build the OAuth callback. Set PUBLIC_BASE_URL and restart the app.',
      'INTEGRATION_NOT_CONFIGURED',
    );
  }

  const expiresAt = new Date(Date.now() + STATE_TTL_MS);
  await prisma.$transaction(async (tx) => {
    // Opportunistic cleanup of expired states for this user/provider.
    await tx.integrationOAuthState.deleteMany({
      where: { userId: user.id, provider: providerId, expiresAt: { lt: new Date() } },
    });
    await tx.integrationOAuthState.create({
      data: {
        provider: providerId,
        serviceId,
        userId: user.id,
        scopeType,
        storeId,
        stateHash: hashOAuthState(rawState),
        connectionId,
        expiresAt,
      },
    });
  });

  return {
    authorizeUrl,
    state: rawState,
    cookieName: INTEGRATION_OAUTH_STATE_COOKIE,
    cookieMaxAgeSec: Math.floor(STATE_TTL_MS / 1000),
  };
}

export type CompleteOAuthInput = {
  provider: string;
  /** `state` query parameter from the provider redirect. */
  stateParam: string | null;
  /** State value from the httpOnly cookie set at begin time. */
  cookieState: string | null;
  code: string | null;
  http?: GoogleHttpClient;
};

export type CompleteOAuthResult = {
  connectionId: string;
  provider: string;
  serviceId: string;
  scopeType: IntegrationScope;
  storeId: string | null;
  reauthorized: boolean;
};

export async function completeProviderOAuth(user: SessionUser, input: CompleteOAuthInput): Promise<CompleteOAuthResult> {
  const registration = getProviderRegistration(input.provider);
  if (!registration?.oauth) {
    throw new IntegrationDomainError(`Provider "${input.provider}" does not connect accounts via OAuth.`, 'INTEGRATION_PROVIDER');
  }
  if (!input.stateParam || !input.cookieState || !stateAllEqual(input.stateParam, input.cookieState)) {
    throw new IntegrationScopeError('The connection attempt could not be verified (state mismatch). Start the connection again.');
  }
  if (!input.code) {
    throw new IntegrationDomainError('The provider did not return an authorization code. Start the connection again.', 'INTEGRATION_OAUTH');
  }

  const stateRow = await prisma.integrationOAuthState.findUnique({
    where: { stateHash: hashOAuthState(input.stateParam) },
  });
  if (
    !stateRow ||
    stateRow.provider !== input.provider ||
    stateRow.consumedAt ||
    stateRow.expiresAt.getTime() < Date.now() ||
    stateRow.userId !== user.id
  ) {
    throw new IntegrationScopeError('The connection attempt expired or could not be verified. Start the connection again.');
  }

  // One-time consumption: only the first callback to flip consumedAt proceeds.
  const consumed = await prisma.integrationOAuthState.updateMany({
    where: { id: stateRow.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new IntegrationScopeError('This connection attempt was already used. Start the connection again.');
  }

  // Recheck authorization at callback time against the recorded scope:
  // permissions may have been revoked while the user was away at the provider.
  assertManageForScope(user, stateRow.scopeType, stateRow.storeId);

  // The service comes from the persisted state row — never from the client.
  const serviceId = stateRow.serviceId as IntegrationServiceId;
  if (!providerSupportsService(input.provider, serviceId)) {
    throw new IntegrationDomainError(`Provider "${input.provider}" does not offer the "${serviceId}" service.`, 'INTEGRATION_PROVIDER');
  }
  if (stateRow.connectionId) {
    const original = await loadConnection(prisma, stateRow.connectionId);
    if (!original || original.provider !== input.provider || original.serviceId !== serviceId) {
      throw new IntegrationScopeError('The connection attempt could not be verified. Start the connection again.');
    }
  }

  const platform = await loadPlatformCredentialBundle(input.provider);
  const http = input.http ?? fetchGoogleHttp;
  let tokens: Awaited<ReturnType<typeof registration.oauth.exchangeCode>>;
  let identity: Awaited<ReturnType<typeof registration.oauth.fetchIdentity>>;
  try {
    tokens = await registration.oauth.exchangeCode(http, { code: input.code, platformCredentials: platform, serviceId });
    identity = await registration.oauth.fetchIdentity(http, tokens.accessToken);
  } catch (error) {
    // Failed exchange/identity: audit with a sanitized message, create no
    // connection, and never surface provider payloads to the browser.
    const message = error instanceof Error ? error.message : 'The provider rejected the connection attempt.';
    await prisma.$transaction((tx) =>
      recordIntegrationActivity(tx, user, {
        action: 'INTEGRATION_CONNECTION_FAILED',
        entityType: 'IntegrationConnection',
        entityId: stateRow.connectionId,
        provider: input.provider,
        serviceId,
        connectionId: stateRow.connectionId,
        scopeType: stateRow.scopeType,
        storeId: stateRow.storeId,
        operation: stateRow.connectionId ? 'REAUTHORIZE' : 'CONNECT',
        result: 'FAILURE',
        message,
      }),
    ).catch(() => undefined);
    throw error;
  }

  const key = {
    provider: input.provider,
    serviceId,
    externalAccountId: identity.externalAccountId,
    scopeType: stateRow.scopeType,
    storeId: stateRow.storeId,
  };
  const existing = await findConnectionByKey(prisma, key);

  // Preserve a valid existing refresh token when the provider omits a
  // replacement during reauthorization (Google does this without consent).
  let preservedRefreshToken: string | null = null;
  if (!tokens.refreshToken && existing?.encryptedCredentials) {
    try {
      preservedRefreshToken = decryptConnectionBundle(existing.encryptedCredentials).refreshToken;
    } catch {
      preservedRefreshToken = null;
    }
  }

  const bundle: ConnectionTokenBundle = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? preservedRefreshToken,
    expiresAt: new Date(Date.now() + tokens.expiresInSec * 1000).toISOString(),
    grantedScopes: tokens.grantedScopes,
    email: identity.email,
  };

  const saved = await prisma.$transaction(async (tx) => {
    const connection = await upsertConnectionFromTokens(tx, {
      ...key,
      displayName: identity.displayName,
      bundle,
      createdById: user.id,
    });
    await recordIntegrationActivity(tx, user, {
      action: existing ? 'INTEGRATION_CONNECTION_REAUTHORIZED' : 'INTEGRATION_CONNECTION_CONNECTED',
      entityType: 'IntegrationConnection',
      entityId: connection.id,
      provider: input.provider,
      serviceId,
      connectionId: connection.id,
      scopeType: stateRow.scopeType,
      storeId: stateRow.storeId,
      operation: existing ? 'REAUTHORIZE' : 'CONNECT',
      result: 'SUCCESS',
    });
    return connection;
  });

  return {
    connectionId: saved.id,
    provider: input.provider,
    serviceId,
    scopeType: stateRow.scopeType,
    storeId: stateRow.storeId,
    reauthorized: Boolean(existing),
  };
}
