import { afterEach, describe, expect, it } from 'vitest';
import {
  decryptCourierSecret,
  encryptCourierSecret,
  isEncryptedCourierSecret,
  validateCourierEncryptionKey,
} from '@/lib/courier-credentials';

const originalKey = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
const env = process.env as Record<string, string | undefined>;

afterEach(() => {
  if (originalKey === undefined) delete env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
  else env.COURIER_CREDENTIALS_ENCRYPTION_KEY = originalKey;
});

describe('courier credential encryption', () => {
  it('round-trips secrets through a versioned AES-GCM envelope', () => {
    env.COURIER_CREDENTIALS_ENCRYPTION_KEY = '7c91e54a0d2b638f4a1c9e73b508d62a7f3e91c4b60d825a1e7f439c02b56d8a';
    const encrypted = encryptCourierSecret('api-key-value');

    expect(encrypted).toMatch(/^bms-courier:v1:/);
    expect(encrypted).not.toContain('api-key-value');
    expect(isEncryptedCourierSecret(encrypted)).toBe(true);
    expect(decryptCourierSecret(encrypted)).toBe('api-key-value');
    expect(encryptCourierSecret(null)).toBeNull();
    expect(encryptCourierSecret('')).toBe('');
  });

  it('fails closed when the key is missing, malformed, or does not authenticate the stored value', () => {
    delete env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
    expect(() => validateCourierEncryptionKey()).toThrow(/Set COURIER_CREDENTIALS_ENCRYPTION_KEY/);
    expect(() => encryptCourierSecret('secret')).toThrow(/Set COURIER_CREDENTIALS_ENCRYPTION_KEY/);

    env.COURIER_CREDENTIALS_ENCRYPTION_KEY = 'too-short';
    expect(() => validateCourierEncryptionKey()).toThrow(/exactly 32 bytes/);

    env.COURIER_CREDENTIALS_ENCRYPTION_KEY = '7c91e54a0d2b638f4a1c9e73b508d62a7f3e91c4b60d825a1e7f439c02b56d8a';
    const encrypted = encryptCourierSecret('stored-secret')!;
    env.COURIER_CREDENTIALS_ENCRYPTION_KEY = '1111111111111111111111111111111111111111111111111111111111111111';
    expect(() => decryptCourierSecret(encrypted)).toThrow(/Verify the encryption key/);
  });

  it('rejects unencrypted values instead of treating them as credentials', () => {
    expect(() => decryptCourierSecret('unencrypted-secret')).toThrow(/not encrypted/);
    expect(isEncryptedCourierSecret('unencrypted-secret')).toBe(false);
  });
});
