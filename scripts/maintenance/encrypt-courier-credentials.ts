import { config } from 'dotenv';

config({ path: '.env.local' });
config({ path: '.env' });

type CredentialUpdate = {
  apiKey?: string | null;
  secretKey?: string | null;
  baseUrl?: string | null;
  webhookSecret?: string | null;
  paymentApiPath?: string | null;
  providerFields?: Record<string, string>;
};

function providerFields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function main(): Promise<void> {
  const [{ prisma }, { getRegisteredProviderForMaintenance }, { decryptCourierSecret, encryptCourierSecret, isEncryptedCourierSecret, validateCourierEncryptionKey }] = await Promise.all([
    import('../../src/lib/db'),
    import('../../src/integrations/courier'),
    import('../../src/lib/courier-credentials'),
  ]);

  try {
    // Validate before touching the database. Existing ciphertext is then preflighted
    // for every account before any plaintext value is changed, so a wrong key cannot
    // leave a partially migrated database.
    validateCourierEncryptionKey();

    let updated = 0;
    let encryptedValues = 0;
    const accounts = await prisma.courierAccount.findMany();
    const pending: Array<{ id: string; updatedAt: Date; data: CredentialUpdate }> = [];

    // Preflight and prepare all updates in memory before opening the write phase.
    // In particular, authenticate every already-encrypted value with the supplied
    // key before encrypting any remaining legacy plaintext values.
    for (const account of accounts) {
      const provider = getRegisteredProviderForMaintenance(account.provider);
      const data: CredentialUpdate = {};

      const legacySecretFields = new Set(['apiKey', 'secretKey', 'webhookSecret']);
      const topLevelSecretFields = new Set([
        ...legacySecretFields,
        ...provider.info.credentialFields
          .filter((field) => field.secret && ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key))
          .map((field) => field.key),
      ]) as Set<'apiKey' | 'secretKey' | 'baseUrl' | 'webhookSecret' | 'paymentApiPath'>;
      for (const key of topLevelSecretFields) {
        const value = account[key];
        if (!value) continue;
        if (isEncryptedCourierSecret(value)) {
          decryptCourierSecret(value);
          continue;
        }
        data[key] = encryptCourierSecret(value);
        encryptedValues += 1;
      }

      const storedFields = providerFields(account.providerFields);
      const nextFields: Record<string, string> = {};
      let fieldsChanged = false;
      for (const [key, value] of Object.entries(storedFields)) {
        if (typeof value !== 'string') continue;
        const declaration = provider.info.credentialFields.find((field) => field.key === key);
        if (declaration?.secret && isEncryptedCourierSecret(value)) {
          decryptCourierSecret(value);
          nextFields[key] = value;
        } else if (declaration?.secret) {
          nextFields[key] = encryptCourierSecret(value)!;
          encryptedValues += 1;
          fieldsChanged = true;
        } else {
          nextFields[key] = value;
        }
      }
      if (fieldsChanged) data.providerFields = nextFields;
      if (Object.keys(data).length > 0) pending.push({ id: account.id, updatedAt: account.updatedAt, data });
    }

    if (pending.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const entry of pending) {
          // Refuse to overwrite an account changed after preflight; retry the
          // command against its current value instead.
          const result = await tx.courierAccount.updateMany({
            where: { id: entry.id, updatedAt: entry.updatedAt },
            data: entry.data,
          });
          if (result.count !== 1) {
            throw new Error('A courier account changed during credential migration. Rerun the command to process its latest values.');
          }
        }
      });
    }
    updated = pending.length;
    console.log(`Encrypted ${encryptedValues} courier credential value(s) across ${updated} account(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
