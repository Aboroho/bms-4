import { afterEach, describe, expect, it } from 'vitest';

import {
  decryptCredentialBundle,
  decryptIntegrationSecret,
  encryptCredentialBundle,
  encryptIntegrationSecret,
  integrationEncryptionReady,
  isEncryptedIntegrationSecret,
} from '@/features/integrations/infrastructure/credential-crypto';

const VALID_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const OTHER_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

const originalKey = process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY;

afterEach(() => {
  if (originalKey === undefined) delete process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY;
  else process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = originalKey;
});

describe('integration credential crypto', () => {
  it('round-trips secrets and bundles', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = VALID_KEY;
    const encrypted = encryptIntegrationSecret('super-secret-value');
    expect(isEncryptedIntegrationSecret(encrypted)).toBe(true);
    expect(encrypted).not.toContain('super-secret-value');
    expect(decryptIntegrationSecret(encrypted)).toBe('super-secret-value');

    const bundle = encryptCredentialBundle({ clientId: 'abc', clientSecret: 'shh' });
    expect(decryptCredentialBundle(bundle)).toEqual({ clientId: 'abc', clientSecret: 'shh' });
  });

  it('uses a fresh nonce per encryption', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = VALID_KEY;
    expect(encryptIntegrationSecret('same')).not.toBe(encryptIntegrationSecret('same'));
  });

  it('accepts base64-encoded 32-byte keys', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    const encrypted = encryptIntegrationSecret('value');
    expect(decryptIntegrationSecret(encrypted)).toBe('value');
  });

  it('fails closed when the key is missing', () => {
    delete process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY;
    expect(integrationEncryptionReady()).toBe(false);
    expect(() => encryptIntegrationSecret('value')).toThrow(/INTEGRATION_CREDENTIALS_ENCRYPTION_KEY is not set/);
  });

  it('rejects keys that do not encode 32 bytes', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = 'abcd';
    expect(integrationEncryptionReady()).toBe(false);
    expect(() => encryptIntegrationSecret('value')).toThrow(/exactly 32 bytes/);
  });

  it('detects tampering and wrong keys', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = VALID_KEY;
    const encrypted = encryptIntegrationSecret('value');
    const tampered = `${encrypted}x`;
    expect(() => decryptIntegrationSecret(tampered)).toThrow();

    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = OTHER_KEY;
    expect(() => decryptIntegrationSecret(encrypted)).toThrow(/Could not decrypt/);
  });

  it('refuses plaintext stored values', () => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = VALID_KEY;
    expect(() => decryptIntegrationSecret('plain-text')).toThrow(/not in the encrypted format/);
    expect(() => decryptIntegrationSecret('bms-integrations:v1:only-one-part')).toThrow(/invalid encrypted format/);
  });
});
