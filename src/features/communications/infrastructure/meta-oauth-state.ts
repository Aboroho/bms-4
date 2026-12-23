import 'server-only';

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { decryptCourierSecret, encryptCourierSecret } from '@/lib/courier-credentials';

/**
 * OAuth state and pending-connection handling for the Meta connect flow.
 *
 * The flow is CSRF-protected by a signed `state` value bound to the initiating
 * user and store: the same value is placed in the authorization URL and in an
 * httpOnly cookie, and the callback only proceeds when both verify and agree.
 *
 * Between the callback (code exchange) and the user's Page selection, the
 * short-lived user access token must survive exactly one redirect without ever
 * reaching browser JavaScript. It is kept in an httpOnly cookie, encrypted
 * with the existing credential encryption utility, and expires in minutes.
 */

const STATE_TTL_MS = 10 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;

export const META_OAUTH_STATE_COOKIE = 'bms_meta_oauth_state';
export const META_OAUTH_PENDING_COOKIE = 'bms_meta_oauth_pending';

function stateSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required for the Meta OAuth flow.');
  return secret;
}

export type MetaOAuthState = {
  storeId: string;
  userId: string;
  nonce: string;
  expiresAt: number;
};

export function createOAuthState(storeId: string, userId: string): { state: string; payload: MetaOAuthState } {
  const payload: MetaOAuthState = { storeId, userId, nonce: randomBytes(16).toString('base64url'), expiresAt: Date.now() + STATE_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', stateSecret()).update(body).digest('base64url');
  return { state: `${body}.${signature}`, payload };
}

/** Verifies a state value's signature and expiry; returns its payload or null. */
export function verifyOAuthState(state: string | null | undefined): MetaOAuthState | null {
  if (!state) return null;
  const separator = state.lastIndexOf('.');
  if (separator <= 0) return null;
  const body = state.slice(0, separator);
  const signature = state.slice(separator + 1);
  const expected = createHmac('sha256', stateSecret()).update(body).digest('base64url');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as MetaOAuthState;
    if (!payload || typeof payload.storeId !== 'string' || typeof payload.userId !== 'string') return null;
    if (typeof payload.expiresAt !== 'number' || payload.expiresAt < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export type MetaPendingConnection = {
  storeId: string;
  userId: string;
  /** Short-lived USER access token from the code exchange — encrypted in the cookie. */
  userAccessToken: string;
  expiresAt: number;
};

/** Encrypts the pending connection into a cookie-safe value. */
export function sealPendingConnection(pending: MetaPendingConnection): string {
  const encrypted = encryptCourierSecret(JSON.stringify(pending));
  if (!encrypted) throw new Error('Could not seal the pending Meta connection.');
  return encrypted;
}

export function openPendingConnection(sealed: string | null | undefined): MetaPendingConnection | null {
  if (!sealed) return null;
  try {
    const json = decryptCourierSecret(sealed);
    if (!json) return null;
    const pending = JSON.parse(json) as MetaPendingConnection;
    if (!pending || typeof pending.storeId !== 'string' || typeof pending.userAccessToken !== 'string') return null;
    if (typeof pending.expiresAt !== 'number' || pending.expiresAt < Date.now()) return null;
    return pending;
  } catch {
    return null;
  }
}

export function pendingConnectionExpiry(): number {
  return Date.now() + PENDING_TTL_MS;
}
