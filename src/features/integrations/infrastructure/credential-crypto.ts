import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption for integration credentials (platform OAuth secrets and
 * per-connection token bundles). Deliberately separate from the courier /
 * Meta (`COURIER_CREDENTIALS_ENCRYPTION_KEY`) and ecommerce keys: rotating
 * or backing up one system must not affect the others.
 *
 * Format: `bms-integrations:v1:<nonce>:<tag>:<ciphertext>` (base64url parts),
 * AES-256-GCM with a random 12-byte nonce per encryption. Fails closed: a
 * missing/invalid key is a hard configuration error, never a plaintext
 * fallback.
 */

const PREFIX = 'bms-integrations:v1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function encryptionKey(): Buffer {
  const configured = process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!configured) {
    throw new Error(
      'INTEGRATION_CREDENTIALS_ENCRYPTION_KEY is not set, so integration credentials cannot be encrypted or decrypted safely. Generate one with `openssl rand -hex 32`, set it in the environment, and restart the app.',
    );
  }
  let key: Buffer;
  if (/^[a-f\d]{64}$/i.test(configured)) {
    key = Buffer.from(configured, 'hex');
  } else {
    key = Buffer.from(configured, 'base64');
  }
  if (key.length !== 32) {
    throw new Error(
      'INTEGRATION_CREDENTIALS_ENCRYPTION_KEY must encode exactly 32 bytes (64 hexadecimal characters or base64). Generate one with `openssl rand -hex 32`.',
    );
  }
  return key;
}

/** True when stored values can be present in this `bms-integrations:v1:` format. */
export function isEncryptedIntegrationSecret(value: string | null | undefined): boolean {
  return Boolean(value?.startsWith(PREFIX));
}

export function encryptIntegrationSecret(plaintext: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${nonce.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptIntegrationSecret(stored: string): string {
  if (!isEncryptedIntegrationSecret(stored)) {
    throw new Error('Stored integration credential is not in the encrypted format; refusing to use it.');
  }
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Stored integration credential has an invalid encrypted format.');
  }
  const [nonceText, tagText, ciphertextText] = parts as [string, string, string];
  const nonce = Buffer.from(nonceText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Stored integration credential has an invalid encrypted format.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(
      'Could not decrypt integration credentials. Verify INTEGRATION_CREDENTIALS_ENCRYPTION_KEY matches the key used when they were saved, then retry.',
    );
  }
}

/** Encrypts a JSON credential bundle (provider fields / OAuth token bundle). */
export function encryptCredentialBundle(bundle: Record<string, unknown>): string {
  return encryptIntegrationSecret(JSON.stringify(bundle));
}

export function decryptCredentialBundle<T = Record<string, unknown>>(stored: string): T {
  const text = decryptIntegrationSecret(stored);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('Stored integration credential bundle is corrupted.');
  }
}

/** Setup/readiness probe: true only when a valid key is configured. */
export function integrationEncryptionReady(): boolean {
  try {
    encryptionKey();
    return true;
  } catch {
    return false;
  }
}

/** Throws the actionable configuration error when the key is unusable. */
export function assertIntegrationEncryptionReady(): void {
  encryptionKey();
}
