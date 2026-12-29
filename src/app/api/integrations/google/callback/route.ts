import { NextResponse, type NextRequest } from 'next/server';

import { getPermittedUser } from '@/lib/auth/session';
import { IntegrationDomainError } from '@/features/integrations/domain/errors';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { INTEGRATION_OAUTH_STATE_COOKIE, completeProviderOAuth } from '@/features/integrations/server';
import { resolveGoogleOAuthConfig } from '@/integrations/providers/google';

/**
 * Google OAuth callback. Delegates everything (state verification, permission
 * recheck, code exchange, encrypted token storage) to the integrations
 * application layer; this route only translates the outcome into a redirect
 * back to /integrations with a sanitized message. Tokens never reach the
 * browser — the state cookie is always cleared.
 */

export const dynamic = 'force-dynamic';

/**
 * Redirect back to /integrations on the canonical public origin.
 *
 * Behind Dokploy's reverse proxy the incoming request URL can carry the
 * internal container address (e.g. http://0.0.0.0:3000), so the destination
 * is built from the same validated resolver that produces the OAuth
 * redirect_uri — never from request.url, the Host header, or forwarded-host
 * headers. When the public configuration cannot be resolved we fail closed
 * with a 503 instead of redirecting the browser somewhere internal. The
 * OAuth state cookie is cleared on every outcome.
 */
function backToIntegrations(params: Record<string, string>): NextResponse {
  const { valid, baseUrl } = resolveGoogleOAuthConfig();
  if (!valid || !baseUrl) {
    const response = NextResponse.json(
      { error: 'The connection could not be completed because the server public URL is not configured. Please contact an administrator.' },
      { status: 503 },
    );
    response.cookies.delete(INTEGRATION_OAUTH_STATE_COOKIE);
    return response;
  }
  const url = new URL('/integrations', baseUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = NextResponse.redirect(url);
  response.cookies.delete(INTEGRATION_OAUTH_STATE_COOKIE);
  return response;
}

function safeMessage(error: unknown): string {
  if (
    error instanceof IntegrationDomainError ||
    error instanceof ForbiddenError ||
    error instanceof ValidationError
  ) {
    return error.message;
  }
  return 'The connection attempt failed. Please start the connection again.';
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get('error')) {
    const detail = params.get('error_description') ?? params.get('error') ?? 'unknown error';
    return backToIntegrations({
      integrationError: `Google authorization was cancelled or refused: ${detail.replace(/\s+/g, ' ').slice(0, 160)}`,
    });
  }

  let user;
  try {
    user = await getPermittedUser();
  } catch {
    return backToIntegrations({
      integrationError: 'Your session changed during the connection attempt. Sign in and start again.',
    });
  }

  try {
    await completeProviderOAuth(user, {
      provider: 'google',
      stateParam: params.get('state'),
      cookieState: request.cookies.get(INTEGRATION_OAUTH_STATE_COOKIE)?.value ?? null,
      code: params.get('code'),
    });
    return backToIntegrations({ connected: '1' });
  } catch (error) {
    return backToIntegrations({ integrationError: safeMessage(error) });
  }
}
