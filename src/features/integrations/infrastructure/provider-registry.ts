import type {
  OAuthConfigurationView,
  ProviderDefinition,
} from '../domain/provider-definition';
import type { IntegrationServiceId } from '../domain/types';
import type { SpreadsheetService, StorageService } from '../domain/service-contracts';
import {
  GOOGLE_IDENTITY_SCOPES,
  GOOGLE_PROVIDER_DEFINITION,
  GoogleApiClient,
  buildGoogleAuthorizeUrl,
  createGoogleDriveService,
  createGoogleSheetsService,
  exchangeGoogleCode,
  fetchGoogleIdentity,
  refreshGoogleAccessToken,
  resolveGoogleOAuthConfig,
  testGoogleServiceAccess,
  type GoogleHttpClient,
} from '@/integrations/providers/google';

/**
 * Provider OAuth handlers, wired per registration. The application layer
 * orchestrates state, permissions, storage and auditing; providers only
 * implement protocol mechanics. `platformCredentials` is the decrypted
 * field bundle (values never leave the server).
 */
export type ProviderOAuthHandlers = {
  /**
   * Builds the authorization URL for ONE service connection. `serviceId` is
   * decided before OAuth starts (persisted in the state row) and selects the
   * scopes this authorization requests.
   */
  buildAuthorizeUrl(input: {
    platformCredentials: Record<string, string>;
    serviceId: IntegrationServiceId;
    state: string;
  }): string | null;
  exchangeCode(
    http: GoogleHttpClient,
    input: { code: string; platformCredentials: Record<string, string>; serviceId: IntegrationServiceId },
  ): Promise<{ accessToken: string; refreshToken: string | null; expiresInSec: number; grantedScopes: string }>;
  refreshAccessToken(
    http: GoogleHttpClient,
    input: { refreshToken: string; platformCredentials: Record<string, string> },
  ): Promise<{ accessToken: string; expiresInSec: number }>;
  fetchIdentity(
    http: GoogleHttpClient,
    accessToken: string,
  ): Promise<{ externalAccountId: string; email: string | null; displayName: string }>;
  /** Service-aware probe used by "test connection" (identity alone is not enough). */
  testConnection(http: GoogleHttpClient, accessToken: string, serviceId: IntegrationServiceId): Promise<void>;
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
  /**
   * Optional operator diagnostics for the platform-credentials page (e.g.
   * the exact Google redirect URI to register), computed from the same
   * resolver the OAuth flow uses.
   */
  oauthConfigurationView?: () => OAuthConfigurationView | null;
};

function googleScopesForService(serviceId: IntegrationServiceId): readonly string[] {
  const service = GOOGLE_PROVIDER_DEFINITION.services.find((s) => s.id === serviceId);
  return service?.oauthScopes ?? GOOGLE_IDENTITY_SCOPES;
}

const googleOAuth: ProviderOAuthHandlers = {
  buildAuthorizeUrl({ platformCredentials, serviceId, state }) {
    const clientId = platformCredentials.clientId;
    // Single resolver: authorize and exchange can never diverge.
    const { redirectUri } = resolveGoogleOAuthConfig();
    if (!clientId || !redirectUri) return null;
    return buildGoogleAuthorizeUrl({
      clientId,
      redirectUri,
      scopes: googleScopesForService(serviceId),
      state,
    });
  },
  exchangeCode(http, { code, platformCredentials }) {
    const { redirectUri, problems } = resolveGoogleOAuthConfig();
    if (!redirectUri) {
      return Promise.reject(new Error(problems[0] ?? 'Google OAuth is not configured.'));
    }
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
  async testConnection(http, accessToken, serviceId) {
    // Google connections only ever carry `storage`/`spreadsheet` (enforced
    // when the OAuth state is created); probe that service's API.
    if (serviceId === 'storage' || serviceId === 'spreadsheet') {
      await testGoogleServiceAccess(http, accessToken, serviceId);
      return;
    }
    await fetchGoogleIdentity(http, accessToken);
  },
};

function googleOAuthConfigurationView(): OAuthConfigurationView {
  const config = resolveGoogleOAuthConfig();
  return {
    title: 'Google OAuth configuration',
    redirectUri: config.redirectUri,
    source: config.source,
    valid: config.valid,
    problems: config.problems,
    instructions: [
      'In Google Cloud Console, create or select a project and enable the Google Drive API and the Google Sheets API.',
      'Under APIs & Services → Credentials, create an OAuth 2.0 Client ID of type Web application.',
      'Add the redirect URI above under Authorized redirect URIs. It must match exactly — copy it rather than typing it.',
      'Set PUBLIC_BASE_URL in Dokploy to this deployment\'s public HTTPS origin (scheme and host only, no path), then restart so the value takes effect.',
    ],
  };
}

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
    oauthConfigurationView: googleOAuthConfigurationView,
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
