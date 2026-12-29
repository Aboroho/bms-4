import { IntegrationProviderError } from '@/features/integrations/domain/errors';
import { googleErrorDetails, type GoogleHttpClient } from './http';

/**
 * Google OAuth 2.0 authorization-code flow with offline access. Pure
 * protocol code: the BMS application layer owns state persistence, token
 * storage (encrypted), and permission checks.
 */

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

/**
 * Least-privilege scopes: identity (openid/email/profile) plus `drive.file`
 * (only files created/opened by this app — existing files must be granted
 * through Google Picker) and the Sheets API.
 */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/integrations/google/callback';

/** Canonical callback URL from the deployment's public base URL (never the Host header). */
export function googleRedirectUri(): string | null {
  const base = (process.env.PUBLIC_BASE_URL?.trim() || process.env.BETTER_AUTH_URL?.trim() || '').replace(/\/+$/, '');
  if (!base) return null;
  return `${base}${GOOGLE_OAUTH_CALLBACK_PATH}`;
}

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  /** Force a fresh consent screen so Google returns a refresh token. */
  promptConsent?: boolean;
}): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('include_granted_scopes', 'false');
  if (input.promptConsent !== false) url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', input.state);
  return url.toString();
}

export type GoogleTokenBundle = {
  accessToken: string;
  /** Null when Google omitted a replacement refresh token on reauthorization. */
  refreshToken: string | null;
  expiresInSec: number;
  grantedScopes: string;
};

async function postTokenForm(
  http: GoogleHttpClient,
  form: Record<string, string>,
  context: 'exchange' | 'refresh',
): Promise<GoogleTokenBundle> {
  const response = await http.request({
    method: 'POST',
    url: GOOGLE_TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const { message, code } = googleErrorDetails(response.bodyText);
  if (response.status < 200 || response.status >= 300) {
    if (code === 'invalid_grant') {
      throw new IntegrationProviderError(
        'Google rejected the authorization — it may have been revoked or expired. Reconnect the account.',
        response.status,
        'invalid_grant',
      );
    }
    const clean = message?.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new IntegrationProviderError(
      clean ?? (context === 'exchange' ? 'Google rejected the authorization code exchange.' : 'Google rejected the token refresh.'),
      response.status,
      code,
    );
  }
  let parsed: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown };
  try {
    parsed = JSON.parse(response.bodyText) as typeof parsed;
  } catch {
    throw new IntegrationProviderError('Google returned an unreadable token response.', response.status);
  }
  if (typeof parsed.access_token !== 'string' || !parsed.access_token) {
    throw new IntegrationProviderError('Google did not return an access token.', response.status);
  }
  return {
    accessToken: parsed.access_token,
    refreshToken: typeof parsed.refresh_token === 'string' && parsed.refresh_token ? parsed.refresh_token : null,
    expiresInSec: typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : 3600,
    grantedScopes: typeof parsed.scope === 'string' ? parsed.scope : '',
  };
}

export function exchangeGoogleCode(
  http: GoogleHttpClient,
  input: { code: string; clientId: string; clientSecret: string; redirectUri: string },
): Promise<GoogleTokenBundle> {
  return postTokenForm(
    http,
    {
      code: input.code,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
    },
    'exchange',
  );
}

export function refreshGoogleAccessToken(
  http: GoogleHttpClient,
  input: { refreshToken: string; clientId: string; clientSecret: string },
): Promise<GoogleTokenBundle> {
  return postTokenForm(
    http,
    {
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
      grant_type: 'refresh_token',
    },
    'refresh',
  );
}

export type GoogleIdentity = {
  externalAccountId: string;
  email: string | null;
  displayName: string;
};

/** Fetches the OIDC identity for the connected Google account. */
export async function fetchGoogleIdentity(http: GoogleHttpClient, accessToken: string): Promise<GoogleIdentity> {
  const response = await http.request({
    method: 'GET',
    url: GOOGLE_USERINFO_URL,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (response.status < 200 || response.status >= 300) {
    const { code } = googleErrorDetails(response.bodyText);
    throw new IntegrationProviderError('Could not read the connected Google account identity.', response.status, code);
  }
  let parsed: { sub?: unknown; email?: unknown; name?: unknown };
  try {
    parsed = JSON.parse(response.bodyText) as typeof parsed;
  } catch {
    throw new IntegrationProviderError('Google returned an unreadable identity response.', response.status);
  }
  if (typeof parsed.sub !== 'string' || !parsed.sub) {
    throw new IntegrationProviderError('Google did not return an account identity.', response.status);
  }
  return {
    externalAccountId: parsed.sub,
    email: typeof parsed.email === 'string' ? parsed.email : null,
    displayName: typeof parsed.name === 'string' && parsed.name ? parsed.name : (typeof parsed.email === 'string' ? parsed.email : 'Google account'),
  };
}
