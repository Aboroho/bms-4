import type { ProviderDefinition } from '../domain/provider-definition';
import type { IntegrationServiceId } from '../domain/types';
import type { SpreadsheetService, StorageService } from '../domain/service-contracts';
import {
  GOOGLE_PROVIDER_DEFINITION,
  GoogleApiClient,
  buildGoogleAuthorizeUrl,
  createGoogleDriveService,
  createGoogleSheetsService,
  exchangeGoogleCode,
  fetchGoogleIdentity,
  googleRedirectUri,
  refreshGoogleAccessToken,
  type GoogleHttpClient,
} from '@/integrations/providers/google';

/**
 * Provider OAuth handlers, wired per registration. The application layer
 * orchestrates state, permissions, storage and auditing; providers only
 * implement protocol mechanics. `platformCredentials` is the decrypted
 * field bundle (values never leave the server).
 */
export type ProviderOAuthHandlers = {
  buildAuthorizeUrl(input: { platformCredentials: Record<string, string>; state: string }): string | null;
  exchangeCode(
    http: GoogleHttpClient,
    input: { code: string; platformCredentials: Record<string, string> },
  ): Promise<{ accessToken: string; refreshToken: string | null; expiresInSec: number; grantedScopes: string }>;
  refreshAccessToken(
    http: GoogleHttpClient,
    input: { refreshToken: string; platformCredentials: Record<string, string> },
  ): Promise<{ accessToken: string; expiresInSec: number }>;
  fetchIdentity(
    http: GoogleHttpClient,
    accessToken: string,
  ): Promise<{ externalAccountId: string; email: string | null; displayName: string }>;
  /** Lightweight liveness probe used by "test connection". */
  testConnection(http: GoogleHttpClient, accessToken: string): Promise<void>;
};

/**
 * The provider registry: trusted, source-controlled provider registrations.
 * Nothing here is loaded from the database — operators configure credentials
 * per registered provider, they cannot register code.
 *
 * Adding a provider = one entry below (definition + service factories +
 * auth handlers) plus its adapter package under `src/integrations/providers/`.
 * Connection storage, scoping, permissions and resolution do not change.
 */

export type ProviderServiceContext = {
  http: GoogleHttpClient;
  /** Returns a currently-valid access token (refreshing/persisting as needed). */
  getAccessToken: () => Promise<string>;
  /** Forces a token refresh, persists the result, and returns the new token. */
  refreshAccessToken: () => Promise<string>;
};

export type ProviderRegistration = {
  definition: ProviderDefinition;
  createStorageService?: (ctx: ProviderServiceContext) => StorageService;
  createSpreadsheetService?: (ctx: ProviderServiceContext) => SpreadsheetService;
  /** Present when the provider connects accounts via OAuth 2.0. */
  oauth?: ProviderOAuthHandlers;
};

const googleOAuth: ProviderOAuthHandlers = {
  buildAuthorizeUrl({ platformCredentials, state }) {
    const clientId = platformCredentials.clientId;
    const redirectUri = googleRedirectUri();
    if (!clientId || !redirectUri) return null;
    return buildGoogleAuthorizeUrl({ clientId, redirectUri, state });
  },
  exchangeCode(http, { code, platformCredentials }) {
    const redirectUri = googleRedirectUri();
    if (!redirectUri) return Promise.reject(new Error('No public base URL is configured for the Google OAuth callback.'));
    return exchangeGoogleCode(http, {
      code,
      clientId: platformCredentials.clientId ?? '',
      clientSecret: platformCredentials.clientSecret ?? '',
      redirectUri,
    });
  },
  refreshAccessToken(http, { refreshToken, platformCredentials }) {
    return refreshGoogleAccessToken(http, {
      refreshToken,
      clientId: platformCredentials.clientId ?? '',
      clientSecret: platformCredentials.clientSecret ?? '',
    });
  },
  fetchIdentity(http, accessToken) {
    return fetchGoogleIdentity(http, accessToken);
  },
  async testConnection(http, accessToken) {
    await fetchGoogleIdentity(http, accessToken);
  },
};

function googleClient(ctx: ProviderServiceContext): GoogleApiClient {
  return new GoogleApiClient(ctx.http, {
    getAccessToken: ctx.getAccessToken,
    refreshAccessToken: ctx.refreshAccessToken,
  });
}

const REGISTRATIONS: ProviderRegistration[] = [
  {
    definition: GOOGLE_PROVIDER_DEFINITION,
    createStorageService: (ctx) => createGoogleDriveService({ client: googleClient(ctx) }),
    createSpreadsheetService: (ctx) => createGoogleSheetsService({ client: googleClient(ctx) }),
    oauth: googleOAuth,
  },
];

const byProviderId = new Map<string, ProviderRegistration>(REGISTRATIONS.map((entry) => [entry.definition.id, entry]));

export function listProviderRegistrations(): ProviderRegistration[] {
  return [...REGISTRATIONS];
}

export function getProviderRegistration(providerId: string): ProviderRegistration | null {
  return byProviderId.get(providerId) ?? null;
}

export function getProviderDefinition(providerId: string): ProviderDefinition | null {
  return byProviderId.get(providerId)?.definition ?? null;
}

export function providerSupportsService(providerId: string, serviceId: IntegrationServiceId): boolean {
  const registration = byProviderId.get(providerId);
  if (!registration) return false;
  if (!registration.definition.services.some((service) => service.id === serviceId)) return false;
  return serviceId === 'storage'
    ? typeof registration.createStorageService === 'function'
    : serviceId === 'spreadsheet'
      ? typeof registration.createSpreadsheetService === 'function'
      : false;
}

/** Declarative provider metadata safe for client components (no values, no secrets). */
export function listProviderDefinitions(): ProviderDefinition[] {
  return REGISTRATIONS.map((entry) => entry.definition);
}
