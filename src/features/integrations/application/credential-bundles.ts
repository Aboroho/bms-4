import { IntegrationDomainError } from '../domain/errors';
import {
  decryptCredentialBundle,
  encryptCredentialBundle,
} from '../infrastructure/credential-crypto';

/**
 * Shapes of the encrypted JSON bundles stored on credential/connection rows.
 * These types are server-only: values (tokens, secrets) must never be
 * serialized into action results or client props.
 */

/** OAuth token bundle for one connected account. */
export type ConnectionTokenBundle = {
  accessToken: string;
  refreshToken: string | null;
  /** ISO timestamp when the access token expires, or null when unknown. */
  expiresAt: string | null;
  grantedScopes: string;
  /** Account email captured at connect time (for display only). */
  email: string | null;
};

export function encryptConnectionBundle(bundle: ConnectionTokenBundle): string {
  return encryptCredentialBundle({ ...bundle });
}

export function decryptConnectionBundle(stored: string): ConnectionTokenBundle {
  if (!stored) {
    throw new IntegrationDomainError('This connection has no stored credentials. Reconnect the account.', 'INTEGRATION_NO_CREDENTIALS');
  }
  const bundle = decryptCredentialBundle<Partial<ConnectionTokenBundle>>(stored);
  if (!bundle || typeof bundle.accessToken !== 'string' || !bundle.accessToken) {
    throw new IntegrationDomainError('This connection\u2019s stored credentials are unreadable. Reconnect the account.', 'INTEGRATION_NO_CREDENTIALS');
  }
  return {
    accessToken: bundle.accessToken,
    refreshToken: typeof bundle.refreshToken === 'string' && bundle.refreshToken ? bundle.refreshToken : null,
    expiresAt: typeof bundle.expiresAt === 'string' ? bundle.expiresAt : null,
    grantedScopes: typeof bundle.grantedScopes === 'string' ? bundle.grantedScopes : '',
    email: typeof bundle.email === 'string' ? bundle.email : null,
  };
}

/** Best-effort display email from a stored bundle; never throws (lists must not break). */
export function readConnectionEmail(stored: string): string | null {
  if (!stored) return null;
  try {
    const bundle = decryptCredentialBundle<Partial<ConnectionTokenBundle>>(stored);
    return typeof bundle?.email === 'string' ? bundle.email : null;
  } catch {
    return null;
  }
}

/** Platform credential field bundle for one provider (field key → value). */
export type PlatformCredentialBundle = Record<string, string>;

export function encryptPlatformBundle(bundle: PlatformCredentialBundle): string {
  return encryptCredentialBundle({ ...bundle });
}

export function decryptPlatformBundle(stored: string): PlatformCredentialBundle {
  const bundle = decryptCredentialBundle<Record<string, unknown>>(stored);
  const out: PlatformCredentialBundle = {};
  for (const [key, value] of Object.entries(bundle ?? {})) {
    if (typeof value === 'string' && value.length > 0) out[key] = value;
  }
  return out;
}
