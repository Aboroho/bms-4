import { GOOGLE_OAUTH_CALLBACK_PATH } from './auth';

/**
 * Single, centralized resolver for the Google OAuth redirect URI.
 *
 * The authorization URL and the authorization-code exchange MUST use the
 * identical `redirect_uri` — Google rejects the exchange otherwise — so both
 * are built from this resolver's output and from nothing else. The public
 * base URL is never derived from the incoming request's Host header (proxies
 * and internal Dokploy hostnames make that unreliable and spoofable).
 *
 * Resolution order: `PUBLIC_BASE_URL` first, then `BETTER_AUTH_URL` as a
 * fallback. A set-but-invalid `PUBLIC_BASE_URL` is an error rather than a
 * silent fallback: silently switching origins is exactly how a redirect_uri
 * mismatch is born. Problems name the variable to fix so the Super
 * Administrator settings page can show them verbatim.
 */

export type GoogleOAuthConfigSource = 'PUBLIC_BASE_URL' | 'BETTER_AUTH_URL';

export type GoogleOAuthConfig = {
  valid: boolean;
  /** Human-actionable configuration problems; empty when valid. */
  problems: string[];
  /** Which variable supplied the base URL (null when neither is set). */
  source: GoogleOAuthConfigSource | null;
  /** Normalized origin (no trailing slash, no path), when valid. */
  baseUrl: string | null;
  /** Exact callback URI to register in Google Cloud, when valid. */
  redirectUri: string | null;
};

const CANDIDATES = [
  { source: 'PUBLIC_BASE_URL' as const, envKey: 'PUBLIC_BASE_URL' },
  { source: 'BETTER_AUTH_URL' as const, envKey: 'BETTER_AUTH_URL' },
];

export function resolveGoogleOAuthConfig(
  env: Record<string, string | undefined> = process.env,
): GoogleOAuthConfig {
  const picked = CANDIDATES.map((c) => ({ ...c, value: env[c.envKey]?.trim() ?? '' })).find((c) => c.value.length > 0);

  if (!picked) {
    return {
      valid: false,
      problems: [
        'PUBLIC_BASE_URL is not set. Set PUBLIC_BASE_URL in the deployment environment (Dokploy) to this BMS deployment\'s public HTTPS origin, for example https://your-domain.',
      ],
      source: null,
      baseUrl: null,
      redirectUri: null,
    };
  }

  const { source, value } = picked;
  const problems: string[] = [];

  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    problems.push(`${source} is not a valid URL ("${value}"). Set ${source} to the public origin only, for example https://your-domain.`);
  }

  if (url) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      problems.push(`${source} must use http:// or https:// (found "${url.protocol}").`);
    }
    if (env.NODE_ENV === 'production' && url.protocol !== 'https:') {
      problems.push(`${source} must use https:// in production (found "${url.protocol}//${url.host}").`);
    }
    if (url.username || url.password) {
      problems.push(`${source} must not contain credentials.`);
    }
    if (url.search) {
      problems.push(`${source} must not contain a query string.`);
    }
    if (url.hash) {
      problems.push(`${source} must not contain a fragment.`);
    }
    // Trailing slashes are normalized away; any remaining path is unintended.
    const pathPart = url.pathname.replace(/\/+$/, '');
    if (pathPart !== '') {
      problems.push(
        `${source} must be an origin without a path (found path "${url.pathname}"). Use only the scheme and host, for example https://your-domain.`,
      );
    }
  }

  if (problems.length > 0 || !url) {
    return { valid: false, problems, source, baseUrl: null, redirectUri: null };
  }

  // URL.origin drops any trailing slash and path, which is exactly the
  // normalization the callback URI needs.
  const baseUrl = url.origin;
  return {
    valid: true,
    problems: [],
    source,
    baseUrl,
    redirectUri: `${baseUrl}${GOOGLE_OAUTH_CALLBACK_PATH}`,
  };
}
