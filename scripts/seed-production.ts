import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';
import { effectiveKeysOfTemplate, externalRequirementsOfTemplate, roleTemplates, seedPermissions, seedRoleTemplates } from './seed-permissions';
import { loadEnv } from './env.mjs';

loadEnv();
if (process.env.NODE_ENV !== 'production') {
  throw new Error('Production seed requires NODE_ENV=production.');
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required for the production seed.');
const protocol = new URL(connectionString).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  throw new Error('Production seed requires a PostgreSQL DATABASE_URL.');
}

const required = (key: string) => {
  const value = process.env[key]?.trim();
  if (!value) throw new Error(`${key} is required for the first production seed.`);
  return value;
};
const email = required('SEED_ADMIN_EMAIL').toLowerCase();
const username = (process.env.SEED_ADMIN_USERNAME?.trim() || email.split('@')[0]).toLowerCase();
const storeName = process.env.SEED_STORE_NAME?.trim() || 'Main Store';
const storeCode = (process.env.SEED_STORE_CODE?.trim() || 'MAIN').toUpperCase();

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('SEED_ADMIN_EMAIL must be a valid email address.');
if (username.length > 60 || storeName.length > 150 || storeCode.length > 30) {
  throw new Error('Production seed values exceed their database field limits.');
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  }),
});

async function main() {
  /*
   * The catalogue is the single source of truth for every permission: its key,
   * label, group, description, scope and risk level. Dependencies are NOT stored
   * in the database — they live in the source-controlled catalogue, so nobody
   * can relax one at runtime. Retired keys are removed here so the role editor
   * can never offer a permission that no longer exists.
   */
  const { removed } = await seedPermissions(prisma);
  if (removed) console.log(`  removed ${removed} retired permission key(s)`);

  /*
   * Reusable role templates, shared with the development seed so the two can
   * never drift apart. Each template is scope-pure — a Global Role holds only
   * GLOBAL-scope permissions, a Store Role only STORE-scope ones — and its
   * `permissions` are DIRECT selections only. The automatic prerequisites the
   * catalogue declares are derived every time an effective set is built, so they
   * are deliberately absent from `RolePermission`; an `anyOf` dependency is
   * satisfied by one recorded choice rather than by granting every alternative.
   * A Store Role never gains a Global permission: cross-scope prerequisites are
   * reported here and must come from the user's Global Role at assignment time.
   */
  for (const template of roleTemplates()) {
    const effective = effectiveKeysOfTemplate(template);
    const external = externalRequirementsOfTemplate(template);
    const derived = effective.length - template.permissions.length;
    console.log(
      `  ${template.name} (${template.scope}): ${template.permissions.length} selected, ${effective.length} effective` +
        (derived > 0 ? ` (${derived} derived)` : '') +
        (external.length > 0 ? `; needs ${external.join(', ')} from the other scope` : ''),
    );
  }
  await seedRoleTemplates(prisma);

  const existingAdmin = await prisma.user.findUnique({ where: { email } });
  if (existingAdmin) {
    if (!existingAdmin.isSuperAdmin) {
      throw new Error(`SEED_ADMIN_EMAIL already belongs to a non-super-administrator account: ${email}`);
    }
    console.log(`Production roles and permissions are synchronized; administrator ${email} already exists.`);
    return;
  }

  // The bootstrap seed creates only the first Super Administrator; further
  // accounts are created in the application with explicit roles.
  const existingSuperAdmins = await prisma.user.count({ where: { isSuperAdmin: true } });
  if (existingSuperAdmins > 0) {
    throw new Error('A Super Administrator already exists. Use the application to add another user; the bootstrap seed creates only the first one.');
  }

  const name = required('SEED_ADMIN_NAME');
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.trim().length === 0) throw new Error('SEED_ADMIN_PASSWORD is required for the first production seed.');
  if (name.length > 150) throw new Error('SEED_ADMIN_NAME exceeds the 150-character database field limit.');
  if (password.length < 12) throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters.');
  const store = await prisma.store.upsert({
    where: { code: storeCode },
    create: { name: storeName, code: storeCode, type: 'STORE' },
    update: { name: storeName },
  });

  const userId = randomUUID().replace(/-/g, '');
  await prisma.user.create({
    data: {
      id: userId,
      name,
      email,
      username,
      isSuperAdmin: true,
      mustChangePassword: true,
      accounts: {
        create: {
          accountId: userId,
          providerId: 'credential',
          password: await hashPassword(password),
        },
      },
    },
  });
  console.log(`Production roles and permissions are synchronized; created the first administrator ${email} and store ${store.code}.`);
}

void main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
