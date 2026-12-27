import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { createOAuthState, metaAppConfig, metaOAuthRedirectUri, META_OAUTH_STATE_COOKIE } from '@/features/communications/server';

/**
 * Starts the Meta OAuth connection flow for one store.
 *
 * The user must be signed in and hold `meta.settings.manage` in the target
 * store — checked HERE, server-side, before any redirect to Meta. The state is
 * an HMAC-signed value bound to this user and store; the same value is set in
 * an httpOnly cookie so the callback can prove the flow was initiated by this
 * browser session (CSRF protection). The App Secret is never part of this URL.
 */

export const dynamic = 'force-dynamic';

// Permissions requested for the first release. Granting is NOT assumed from a
// successful OAuth: the settings page surfaces each account's real status and
// these permissions may require Meta App Review for users without app roles.
const OAUTH_SCOPES = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_messaging',
  'instagram_basic',
  'instagram_manage_messages',
  'business_management',
].join(',');

export async function GET(request: NextRequest) {
  const storeId = request.nextUrl.searchParams.get('storeId')?.trim() ?? '';
  const settingsUrl = new URL('/settings/meta', request.url);
  if (!storeId) {
    settingsUrl.searchParams.set('metaError', 'Choose a store before connecting a Meta account.');
    return NextResponse.redirect(settingsUrl);
  }

  let user;
  try {
    user = await getPermittedUser();
    requireResourceStorePermission(user, storeId, 'meta.settings.manage');
  } catch {
    settingsUrl.searchParams.set('metaError', 'You do not have permission to manage Meta settings for that store.');
    return NextResponse.redirect(settingsUrl);
  }

  const config = metaAppConfig();
  const redirectUri = metaOAuthRedirectUri();
  if (!config.encryptionReady) {
    settingsUrl.searchParams.set(
      'metaError',
      'Credential encryption is not configured on this deployment (COURIER_CREDENTIALS_ENCRYPTION_KEY is missing or invalid), so access tokens cannot be stored safely. Set a valid 32-byte key and restart the app before connecting Meta accounts.',
    );
    return NextResponse.redirect(settingsUrl);
  }
  if (!config.appId || !config.appSecret || !redirectUri) {
    settingsUrl.searchParams.set(
      'metaError',
      'The Meta app is not configured on this deployment. Set META_APP_ID, META_APP_SECRET and a public base URL (or META_OAUTH_REDIRECT_URI).',
    );
    return NextResponse.redirect(settingsUrl);
  }

  const { state } = createOAuthState(storeId, user.id);
  const authorize = new URL(`https://www.facebook.com/${config.graphApiVersion}/dialog/oauth`);
  authorize.searchParams.set('client_id', config.appId);
  authorize.searchParams.set('redirect_uri', redirectUri);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('scope', OAUTH_SCOPES);

  const response = NextResponse.redirect(authorize);
  response.cookies.set(META_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: request.nextUrl.protocol === 'https:',
    path: '/',
    maxAge: 600,
  });
  return response;
}
