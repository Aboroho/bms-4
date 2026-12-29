import type { IntegrationConnection } from '@prisma/client';

import { prisma } from '@/lib/db';
import { IntegrationDomainError, IntegrationProviderError } from '../domain/errors';
import { fetchGoogleHttp, type GoogleHttpClient } from '@/integrations/providers/google';
import { getProviderRegistration } from '../infrastructure/provider-registry';
import { decryptConnectionBundle, type ConnectionTokenBundle } from './credential-bundles';
import { loadPlatformCredentialBundle } from './credentials';
import { loadConnection, markConnectionError, updateConnectionTokens } from './connection-store';

/**
 * Access-token freshness for connected accounts. Refresh happens entirely
 * server-side; refreshed bundles are persisted (encrypted) before use, and
 * a revoked grant (`invalid_grant`) marks the connection REVOKED so it never
 * looks healthy again.
 */

const REFRESH_SKEW_MS = 60_000;

function bundleExpiresAtMs(bundle: ConnectionTokenBundle): number {
  if (!bundle.expiresAt) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(bundle.expiresAt);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/**
 * Freshness is judged by the row's `expiresAt` column — the queryable mirror
 * of the bundle expiry, written transactionally with every token persist —
 * falling back to the bundle value only when the column is unset.
 */
function connectionExpiresAtMs(connection: IntegrationConnection, bundle: ConnectionTokenBundle): number {
  if (connection.expiresAt) return connection.expiresAt.getTime();
  return bundleExpiresAtMs(bundle);
}

async function persistRefreshed(connectionId: string, bundle: ConnectionTokenBundle): Promise<void> {
  await prisma.$transaction((tx) => updateConnectionTokens(tx, connectionId, bundle));
}

export async function refreshConnectionAccessToken(
  connection: IntegrationConnection,
  http: GoogleHttpClient = fetchGoogleHttp,
): Promise<ConnectionTokenBundle> {
  const registration = getProviderRegistration(connection.provider);
  if (!registration?.oauth) {
    throw new IntegrationDomainError(`Provider "${connection.provider}" does not support OAuth token refresh.`, 'INTEGRATION_PROVIDER');
  }
  const current = decryptConnectionBundle(connection.encryptedCredentials);
  if (!current.refreshToken) {
    throw new IntegrationDomainError('This connection has no refresh token. Reconnect the account.', 'INTEGRATION_NO_CREDENTIALS');
  }
  const platform = await loadPlatformCredentialBundle(connection.provider);
  let refreshed: { accessToken: string; expiresInSec: number };
  try {
    refreshed = await registration.oauth.refreshAccessToken(http, {
      refreshToken: current.refreshToken,
      platformCredentials: platform,
    });
  } catch (error) {
    if (error instanceof IntegrationProviderError && error.providerErrorCode === 'invalid_grant') {
      await prisma.$transaction((tx) =>
        markConnectionError(tx, connection.id, 'REVOKED', 'The provider revoked this connection\u2019s authorization. Reconnect the account.'),
      );
    }
    throw error;
  }
  const next: ConnectionTokenBundle = {
    accessToken: refreshed.accessToken,
    // Google may omit a replacement refresh token; preserve the existing one.
    refreshToken: current.refreshToken,
    expiresAt: new Date(Date.now() + refreshed.expiresInSec * 1000).toISOString(),
    grantedScopes: current.grantedScopes,
    email: current.email,
  };
  await persistRefreshed(connection.id, next);
  return next;
}

export async function ensureFreshAccessToken(
  connection: IntegrationConnection,
  http: GoogleHttpClient = fetchGoogleHttp,
): Promise<string> {
  const bundle = decryptConnectionBundle(connection.encryptedCredentials);
  if (connectionExpiresAtMs(connection, bundle) > Date.now() + REFRESH_SKEW_MS) return bundle.accessToken;
  const refreshed = await refreshConnectionAccessToken(connection, http);
  return refreshed.accessToken;
}

export type TokenProvider = {
  getAccessToken: () => Promise<string>;
  refreshAccessToken: () => Promise<string>;
};

/**
 * Token provider for provider adapters: serves the cached fresh token and
 * force-refreshes (persisting first) on 401 retries. Reloads the row on
 * refresh so concurrent operations converge on the persisted bundle.
 */
export function createTokenProvider(connection: IntegrationConnection, http: GoogleHttpClient = fetchGoogleHttp): TokenProvider {
  let cached: { token: string; expiresAtMs: number } | null = null;
  const fresh = () => cached !== null && cached.expiresAtMs > Date.now() + REFRESH_SKEW_MS;
  return {
    async getAccessToken() {
      if (fresh()) return cached!.token;
      const row = (await loadConnection(prisma, connection.id)) ?? connection;
      const token = await ensureFreshAccessToken(row, http);
      // Read expiry from the *post-refresh* row — the row we loaded may
      // predate the refresh ensureFreshAccessToken just persisted.
      const latest = (await loadConnection(prisma, connection.id)) ?? row;
      const bundle = decryptConnectionBundle(latest.encryptedCredentials);
      cached = { token, expiresAtMs: connectionExpiresAtMs(latest, bundle) };
      return token;
    },
    async refreshAccessToken() {
      const row = (await loadConnection(prisma, connection.id)) ?? connection;
      const bundle = await refreshConnectionAccessToken(row, http);
      cached = { token: bundle.accessToken, expiresAtMs: bundleExpiresAtMs(bundle) };
      return bundle.accessToken;
    },
  };
}
