import 'server-only';

import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { bearer } from 'better-auth/plugins/bearer';
import { prisma } from '@/lib/db';
import { FALLBACK_BUSINESS_NAME } from '@/lib/branding';

/**
 * Authentication is provided by better-auth with database-backed sessions.
 * Password hashing, session token signing and cookie security are handled by
 * the library — never hand-rolled here.
 *
 * The username plugin allows staff to sign in with a short username as well as
 * an email address.
 */
/**
 * Origins allowed to call the auth API. In addition to the configured base URL,
 * sandbox/preview hosts are trusted so sign-in works behind a proxy domain.
 * Never widen this to a scheme-less wildcard in production: every entry is an
 * explicit origin or a host-suffix pattern for the preview domain.
 */
function trustedOrigins(): string[] {
  const configured = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const defaults = ['http://localhost:3000', 'http://127.0.0.1:3000'];
  if (process.env.BETTER_AUTH_URL) defaults.push(process.env.BETTER_AUTH_URL);
  /*
   * Sandbox/preview conveniences are DEVELOPMENT-ONLY: in production the
   * preview host suffixes are NOT trusted (anyone can register a subdomain),
   * and loopback test ports are not trusted either. Preview/test deployments
   * that need their origin trusted set BETTER_AUTH_TRUSTED_ORIGINS explicitly
   * (the e2e/perf orchestrators already do).
   */
  if (process.env.NODE_ENV !== 'production') {
    // Loopback dev/test servers (preview on 3003, the e2e orchestrator on 3100).
    for (const port of [3003, 3100]) {
      defaults.push(`http://localhost:${port}`, `http://127.0.0.1:${port}`);
    }
    // Host-suffix patterns for the hosted preview domains (http and https).
    for (const suffix of ['.e2b.app', '.arena.ai']) {
      defaults.push(`https://*${suffix}`, `http://*${suffix}`);
    }
  }
  return Array.from(new Set([...defaults, ...configured]));
}

export const auth = betterAuth({
  // Display name for auth emails/flows. The in-app identity comes from
  // General settings; this env-overridable default stays neutral.
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? FALLBACK_BUSINESS_NAME,
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  trustedOrigins: trustedOrigins(),
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(prisma, { provider: 'postgresql' }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 8,
    autoSignIn: false,
  },
  user: {
    modelName: 'User',
    additionalFields: {
      username: { type: 'string', required: true, input: true },
      phone: { type: 'string', required: false, input: true },
      isActive: { type: 'boolean', required: false, input: false, defaultValue: true },
      mustChangePassword: { type: 'boolean', required: false, input: false, defaultValue: false },
      themePreference: { type: 'string', required: false, input: false },
    },
  },
  session: {
    modelName: 'Session',
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 60 },
  },
  account: { modelName: 'Account' },
  verification: { modelName: 'Verification' },
  advanced: {
    database: { generateId: () => crypto.randomUUID().replace(/-/g, '') },
    defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' },
  },
  rateLimit: {
    enabled: process.env.NODE_ENV === 'production',
    window: 60,
    max: 30,
    customRules: {
      '/sign-in/email': { window: 60, max: 8 },
      '/forget-password': { window: 300, max: 5 },
    },
  },
  plugins: [bearer(), nextCookies()],
});

export type AuthSession = typeof auth.$Infer.Session;
