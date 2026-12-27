import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import {
  createMetaGraphClient,
  metaAppConfig,
  metaOAuthRedirectUri,
  META_OAUTH_PENDING_COOKIE,
  META_OAUTH_STATE_COOKIE,
  pendingConnectionExpiry,
  sealPendingConnection,
  verifyOAuthState,
} from '@/features/communications/server';

/**
 * Meta OAuth callback.
 *
 * Validates the signed state against BOTH the query parameter and the httpOnly
 * cookie set at the start of the flow (CSRF), confirms the same user is still
 * signed in and still holds `meta.settings.manage` for the store, then
 * exchanges the authorization code server-side. The resulting USER access
 * token is sealed into a short-lived encrypted httpOnly cookie — it never
 * reaches browser JavaScript or the database — and the user is returned to the
 * settings page to pick which Pages/accounts to connect.
 */

export const dynamic = 'force-dynamic';

function backToSettings(request: NextRequest, error: string): NextResponse {
  const url = new URL('/settings/meta', request.url);
  url.searchParams.set('metaError', error);
  const response = NextResponse.redirect(url);
  response.cookies.delete(META_OAUTH_STATE_COOKIE);
  return response;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get('error')) {
    return backToSettings(request, `Meta authorization was cancelled or refused: ${params.get('error_description') ?? params.get('error')}.`);
  }

  const state = params.get('state');
  const cookieState = request.cookies.get(META_OAUTH_STATE_COOKIE)?.value ?? null;
  if (!state || !cookieState || state !== cookieState) {
    return backToSettings(request, 'The connection attempt could not be verified (state mismatch). Start the connection again.');
  }
  const payload = verifyOAuthState(state);
  if (!payload) {
    return backToSettings(request, 'The connection attempt expired or could not be verified. Start the connection again.');
  }

  let user;
  try {
    user = await getPermittedUser();
    if (user.id !== payload.userId) throw new Error('user mismatch');
    requireResourceStorePermission(user, payload.storeId, 'meta.settings.manage');
  } catch {
    return backToSettings(request, 'Your session changed during the connection attempt. Sign in and start again.');
  }

  const code = params.get('code');
  const config = metaAppConfig();
  const redirectUri = metaOAuthRedirectUri();
  if (!config.encryptionReady) {
    return backToSettings(
      request,
      'Credential encryption is not configured on this deployment (COURIER_CREDENTIALS_ENCRYPTION_KEY is missing or invalid), so the connection cannot be stored safely. Set a valid 32-byte key, restart the app, and start the connection again.',
    );
  }
  if (!code || !config.appId || !config.appSecret || !redirectUri) {
    return backToSettings(request, 'Meta did not return an authorization code, or the deployment is missing its Meta configuration.');
  }

  try {
    const graph = createMetaGraphClient(config.graphApiVersion);
    const token = await graph.exchangeCodeForToken({
      appId: config.appId,
      appSecret: config.appSecret,
      redirectUri,
      code,
    });
    const sealed = sealPendingConnection({
      storeId: payload.storeId,
      userId: payload.userId,
      userAccessToken: token.accessToken,
      expiresAt: pendingConnectionExpiry(),
    });
    const url = new URL('/settings/meta', request.url);
    url.searchParams.set('connect', '1');
    const response = NextResponse.redirect(url);
    response.cookies.delete(META_OAUTH_STATE_COOKIE);
    response.cookies.set(META_OAUTH_PENDING_COOKIE, sealed, {
      httpOnly: true,
      sameSite: 'lax',
      secure: request.nextUrl.protocol === 'https:',
      path: '/',
      maxAge: 600,
    });
    return response;
  } catch (error) {
    // The message is Meta's non-secret error text; tokens are never embedded.
    const message = error instanceof Error ? error.message : 'The code exchange with Meta failed.';
    return backToSettings(request, `Meta rejected the connection attempt: ${message}`);
  }
}
