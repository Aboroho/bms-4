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
    await prisma.permission.upsert({
      where: { key: permission.key },
      create: { key: permission.key, label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
      update: { label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
    });
  }

  const adminRole = await prisma.role.upsert({
    where: { name: 'Administrator' },
    create: { name: 'Administrator', description: 'Full access to every module and store.', isSystem: true, isAdministrator: true },
    update: { description: 'Full access to every module and store.', isSystem: true, isAdministrator: true },
  });
  await synchronizeRolePermissions(adminRole.id, PERMISSIONS.map((permission) => permission.key));

  const managerRole = await prisma.role.upsert({
    where: { name: 'Store Manager' },
    create: { name: 'Store Manager', description: 'Runs day-to-day store operations without administrator overrides.', isSystem: true },
    update: { description: 'Runs day-to-day store operations without administrator overrides.', isSystem: true, isAdministrator: false },
  });
  const managerKeys = PERMISSIONS
    .filter((permission) => !permission.adminOnly && permission.key !== 'orders.status.override')
    .map((permission) => permission.key);
  const requiredRackKeys = [
    'inventory.racks.view', 'inventory.racks.manage', 'inventory.racks.in', 'inventory.racks.out', 'inventory.racks.transfer',
  ];
  if (!requiredRackKeys.every((key) => managerKeys.includes(key as (typeof managerKeys)[number]))) {
    throw new Error('Store Manager seed permissions must include all five current rack capabilities.');
  }
  await synchronizeRolePermissions(managerRole.id, managerKeys);

  const staffRole = await prisma.role.upsert({
    where: { name: 'Order Staff' },
    create: { name: 'Order Staff', description: 'Processes orders, courier results, and dispatch handovers.', isSystem: true },
    update: { description: 'Processes orders, courier results, and dispatch handovers.', isSystem: true, isAdministrator: false },
  });
  await synchronizeRolePermissions(staffRole.id, [
    'products.view', 'inventory.view', 'orders.view', 'orders.edit', 'orders.confirm',
    'orders.courier', 'orders.mark_dispatched', 'returns.delivery_result', 'returns.process',
    'customers.view', 'transfers.view',
  ]);

  const existingAdmin = await prisma.user.findUnique({ where: { email } });
  if (existingAdmin) {
    if (existingAdmin.roleId !== adminRole.id) {
      throw new Error(`SEED_ADMIN_EMAIL already belongs to a non-administrator account: ${email}`);
    }
    console.log(`Production roles and permissions are synchronized; administrator ${email} already exists.`);
    return;
  }

  const existingAdministrators = await prisma.user.count({ where: { roleId: adminRole.id } });
  if (existingAdministrators > 0) {
    throw new Error('An administrator already exists. Use the application to add another user; the bootstrap seed creates only the first administrator.');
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
      roleId: adminRole.id,
      primaryStoreId: store.id,
      mustChangePassword: true,
      accounts: {
        create: {
          accountId: userId,
          providerId: 'credential',
          password: await hashPassword(password),
        },
      },
      stores: { create: [{ storeId: store.id, isPrimary: true }] },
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
