import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'bms-courier:v1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function encryptionKey(): Buffer {
  const configured = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!configured) {
    throw new Error('Set COURIER_CREDENTIALS_ENCRYPTION_KEY before saving or using courier credentials.');
  }

  let key: Buffer;
  if (/^[a-f\d]{64}$/i.test(configured)) {
    key = Buffer.from(configured, 'hex');
  } else {
    key = Buffer.from(configured, 'base64');
  }
  if (key.length !== 32) {
    throw new Error('COURIER_CREDENTIALS_ENCRYPTION_KEY must encode exactly 32 bytes (64 hexadecimal characters or base64).');
  }
  return key;
}

export function isEncryptedCourierSecret(value: string | null | undefined): boolean {
  return Boolean(value?.startsWith(PREFIX));
}

/** AES-256-GCM with a random nonce and authentication tag; safe to store in a VARCHAR/JSON field. */
export function encryptCourierSecret(value: string | null): string | null {
  if (value === null || value === '') return value;
  if (isEncryptedCourierSecret(value)) return value;
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${nonce.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/** Refuse unencrypted stored values; new installations always encrypt at write time. */
export function decryptCourierSecret(value: string | null): string | null {
  if (value === null) return null;
  if (!isEncryptedCourierSecret(value)) throw new Error('Stored courier credential is not encrypted.');
  const encoded = value.slice(PREFIX.length).split(':');
  if (encoded.length !== 3) throw new Error('Stored courier credentials have an invalid encrypted format.');
  const [nonceText, tagText, ciphertextText] = encoded as [string, string, string];
  const nonce = Buffer.from(nonceText, 'base64url');
  const tag = Buffer.from(tagText, 'base64url');
  const ciphertext = Buffer.from(ciphertextText, 'base64url');
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Stored courier credentials have an invalid encrypted format.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Could not decrypt courier credentials. Verify the encryption key and restore the matching key before retrying.');
  }
}

/** Fail early in setup and operations without exposing any key material. */
export function validateCourierEncryptionKey(): void {
  encryptionKey();
}
