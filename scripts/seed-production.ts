import { randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';
import { PERMISSIONS } from '../src/lib/permissions';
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

async function synchronizeRolePermissions(roleId: string, keys: string[]) {
  const permissions = await prisma.permission.findMany({
    where: { key: { in: keys } },
    select: { id: true, key: true },
  });
  const found = new Set(permissions.map((permission) => permission.key));
  const missing = keys.filter((key) => !found.has(key));
  if (missing.length) throw new Error(`Cannot seed role ${roleId}; missing permission keys: ${missing.join(', ')}`);

  await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({ where: { roleId } });
    if (permissions.length) {
      await tx.rolePermission.createMany({
        data: permissions.map((permission) => ({ roleId, permissionId: permission.id })),
        skipDuplicates: true,
      });
    }
  });
}

async function main() {
  for (const permission of PERMISSIONS) {
    const metadata = {
      label: permission.label,
      group: permission.group,
      description: permission.description,
      scope: permission.scope,
      riskLevel: permission.riskLevel,
    };
    await prisma.permission.upsert({
      where: { key: permission.key },
      create: { key: permission.key, ...metadata },
      update: metadata,
    });
  }
  // The catalogue is the single source of truth: drop permission rows whose
  // keys no longer exist so the role editor cannot offer retired keys.
  const catalogueKeys = PERMISSIONS.map((permission) => permission.key);
  const stale = await prisma.permission.findMany({
    where: { key: { notIn: catalogueKeys } },
    select: { id: true, key: true },
  });
  if (stale.length) {
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { permissionId: { in: stale.map((permission) => permission.id) } } }),
      prisma.permission.deleteMany({ where: { id: { in: stale.map((permission) => permission.id) } } }),
    ]);
    console.log(`  removed ${stale.length} retired permission key(s)`);
  }

  /*
   * Reusable role templates (spec 10). Scope-pure: Global roles hold only
   * GLOBAL-scope permissions, Store roles only STORE-scope ones. Prerequisite
   * dependencies come from the source-controlled catalogue and are validated
   * before any grant is written.
   */
  const globalKeys = PERMISSIONS.filter((permission) => permission.scope === 'GLOBAL').map((permission) => permission.key);
  const storeStandardKeys = PERMISSIONS
    .filter((permission) => permission.scope === 'STORE' && permission.riskLevel === 'STANDARD')
    .map((permission) => permission.key);
  const templates: Array<{ name: string; description: string; scope: 'GLOBAL' | 'STORE'; keys: string[] }> = [
    {
      name: 'Business Administrator',
      description: 'Full global administration. Store operations come from a Store Role assigned per store.',
      scope: 'GLOBAL',
      keys: globalKeys.filter((key) => key !== 'roles.elevated.manage'),
    },
    {
      name: 'Catalog & Party Manager',
      description: 'Runs the catalogue, costs, customers and suppliers without administration or elevated deletes.',
      scope: 'GLOBAL',
      keys: globalKeys.filter(
        (key) =>
          /^(products\.|catalog\.|costs\.|customers\.|suppliers\.)/.test(key) &&
          !['products.delete', 'customers.delete', 'suppliers.delete'].includes(key),
      ),
    },
    {
      name: 'Counter Assistant',
      description: 'Looks up products and customers to serve counter sales.',
      scope: 'GLOBAL',
      keys: ['products.lookup', 'products.view', 'customers.lookup', 'customers.view'],
    },
    {
      name: 'Store Manager',
      description: 'Runs day-to-day store operations without elevated overrides.',
      scope: 'STORE',
      keys: storeStandardKeys,
    },
    {
      name: 'Order Staff',
      description: 'Processes orders, courier results, and dispatch handovers.',
      scope: 'STORE',
      keys: [
        'inventory.view', 'inventory.stock.view', 'orders.view', 'orders.create', 'orders.edit', 'orders.confirm',
        'orders.mark_dispatched', 'courier.booking.create', 'courier.booking.manual', 'courier.status.sync',
        'returns.view', 'returns.process', 'returns.delivery_result', 'transfers.view',
      ],
    },
  ];
  for (const template of templates) {
    const held = new Set(template.keys);
    for (const key of template.keys) {
      const definition = PERMISSIONS.find((permission) => permission.key === key);
      for (const requirement of definition?.dependencies?.requires ?? []) {
        if (requirement.scope === 'GLOBAL' && template.scope === 'STORE') continue;
        if (!held.has(requirement.key)) {
          throw new Error(`Role template "${key}" (${template.scope}) is missing prerequisite "${requirement.key}".`);
        }
      }
    }
    const role = await prisma.role.upsert({
      where: { name: template.name },
      create: { name: template.name, description: template.description, scope: template.scope, isSystem: true },
      update: { description: template.description, scope: template.scope, isSystem: true },
    });
    await synchronizeRolePermissions(role.id, template.keys);
  }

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
