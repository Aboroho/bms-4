import 'server-only';

import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { prisma } from '@/lib/db';

/**
 * Authentication is provided by better-auth with database-backed sessions.
 * Password hashing, session token signing and cookie security are handled by
 * the library — never hand-rolled here.
 *
 * The username plugin allows staff to sign in with a short username as well as
 * an email address.
 */
export const auth = betterAuth({
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? 'Shoes & Bags BMS',
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  secret: process.env.BETTER_AUTH_SECRET,
  database: prismaAdapter(prisma, { provider: 'mysql' }),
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
      roleId: { type: 'string', required: false, input: false },
      phone: { type: 'string', required: false, input: true },
      isActive: { type: 'boolean', required: false, input: false, defaultValue: true },
      mustChangePassword: { type: 'boolean', required: false, input: false, defaultValue: false },
      themePreference: { type: 'string', required: false, input: false },
      primaryStoreId: { type: 'string', required: false, input: false },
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
  plugins: [nextCookies()],
});

export type AuthSession = typeof auth.$Infer.Session;
