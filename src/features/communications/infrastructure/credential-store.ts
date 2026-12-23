import 'server-only';

import { decryptCourierSecret, encryptCourierSecret, isEncryptedCourierSecret } from '@/lib/courier-credentials';

/**
 * Access-token storage for connected communication accounts.
 *
 * Tokens are encrypted with the EXISTING credential encryption utility
 * (`@/lib/courier-credentials`: AES-256-GCM envelope under
 * COURIER_CREDENTIALS_ENCRYPTION_KEY), so no new encryption key or format is
 * introduced. Tokens are decrypted only inside server-side Meta API calls and
 * never leave the server: the settings UI receives a boolean plus a masked
 * marker, never the token itself.
 */

export function encryptAccessToken(token: string): string {
  const encrypted = encryptCourierSecret(token);
  if (!encrypted) throw new Error('Cannot encrypt an empty access token.');
  return encrypted;
}

export function decryptAccessToken(stored: string | null): string | null {
  if (!stored) return null;
  return decryptCourierSecret(stored);
}

export function hasStoredToken(stored: string | null): boolean {
  return isEncryptedCourierSecret(stored);
}

/**
 * A purely indicative masked marker for the settings UI, e.g. "•••••••1234".
 * Derived from the CIPHERTEXT (never the plaintext) — it shows that a
 * credential exists without revealing any part of the token.
 */
export function maskStoredToken(stored: string | null): string | null {
  if (!stored || !isEncryptedCourierSecret(stored)) return null;
  const tail = stored.slice(-4);
  return `••••••••${tail}`;
}
