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
 * Per-service least-privilege scopes. Each Google service (Drive, Sheets) is
 * connected independently, so authorization requests only that service's API
 * scope on top of the identity scopes — never both APIs at once, and never
 * the unrestricted `drive` scope (`drive.file` covers only files this app
 * creates/opens; broader files are granted through Google Picker).
 */
export const GOOGLE_IDENTITY_SCOPES = ['openid', 'email', 'profile'] as const;

export const GOOGLE_STORAGE_SCOPES = [
  ...GOOGLE_IDENTITY_SCOPES,
  'https://www.googleapis.com/auth/drive.file',
] as const;

/**
 * Read-only, account-wide Drive metadata scope used by the native
 * spreadsheet selector (Drive `files.list` of sheet names/dates — never
 * contents). Google classifies this scope as RESTRICTED: production use
 * requires restricted-scope OAuth app verification plus an annual
 * third-party security assessment (CASA via the App Defense Alliance).
 * `drive.file` (Picker) and `spreadsheets` stay non-sensitive/restricted
 * only in the Sheets sense — see docs/integrations/order-spreadsheet-sync.md.
 */
export const GOOGLE_DRIVE_METADATA_READONLY_SCOPE =
  'https://www.googleapis.com/auth/drive.metadata.readonly' as const;

export const GOOGLE_SPREADSHEET_SCOPES = [
  ...GOOGLE_IDENTITY_SCOPES,
  'https://www.googleapis.com/auth/spreadsheets',
  // Narrow Drive scope so the Google Picker file-selection workflow can run
  // under this connection's own account. `drive.file` only covers files the
  // app creates/opens/picks — never unrestricted Drive access.
  'https://www.googleapis.com/auth/drive.file',
  // Read-only, account-wide metadata so the native spreadsheet selector can
  // list sheet names/dates through the server. Read-only by design; never
  // downloads contents; never broadened to `drive`/`drive.readonly`.
  GOOGLE_DRIVE_METADATA_READONLY_SCOPE,
] as const;

export const GOOGLE_OAUTH_CALLBACK_PATH = '/api/integrations/google/callback';

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  /** Scopes for the ONE service being connected (identity + that service). */
  scopes: readonly string[];
  state: string;
  /** Force a fresh consent screen so Google returns a refresh token. */
  promptConsent?: boolean;
}): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', input.scopes.join(' '));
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

const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const SHEETS_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';

/**
 * Service-aware authorization probe for "test connection". A successful
 * identity lookup proves only authentication, not that THIS service was
 * granted — so Drive connections list files under the `drive.file` grant and
 * Sheets connections call the Sheets API. The Sheets probe reads a
 * deliberately nonexistent spreadsheet id: Google answers 404 when the
 * caller is authorized (no side effects, nothing created), while 401/403
 * mean the Sheets grant is missing or revoked.
 */
export async function testGoogleServiceAccess(
  http: GoogleHttpClient,
  accessToken: string,
  serviceId: 'storage' | 'spreadsheet',
): Promise<void> {
  const isDrive = serviceId === 'storage';
  const response = await http.request({
    method: 'GET',
    url: isDrive
      ? `${DRIVE_FILES_URL}?pageSize=1&fields=files(id,name)`
      : `${SHEETS_BASE_URL}/bms-connection-probe`,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const authorized = response.status >= 200 && response.status < 300;
  const sheetsNotFound = !isDrive && response.status === 404;
  if (authorized || sheetsNotFound) return;
  const { message, code } = googleErrorDetails(response.bodyText);
  const clean = message?.replace(/\s+/g, ' ').trim().slice(0, 200);
  throw new IntegrationProviderError(
    clean ?? (isDrive
      ? 'Google Drive access is not authorized for this connection.'
      : 'Google Sheets access is not authorized for this connection.'),
    response.status,
    code,
  );
}
