/**
 * Production seed.
 *
 * Creates only what the application needs to run:
 *   - every permission and the default roles,
 *   - the initial administrator (credentials from environment variables),
 *   - one default store,
 *   - required system settings and the Steadfast courier placeholder,
 *   - the system actor used by automated operations.
 *
 * Safe to re-run: all writes are upserts keyed by natural identifiers, except
 * the administrator password, which is only set when the account is created.
 *
 * Required environment variables for a first run:
 *   ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME (optional), ADMIN_USERNAME (optional)
 */
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';
import { PERMISSIONS } from '../src/lib/permissions';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}
const parsed = new URL(url);
const prisma = new PrismaClient({
  adapter: new PrismaMariaDb({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    connectionLimit: 5,
  }),
});

const SYSTEM_ACTOR_ID = 'system';
const SYSTEM_ACTOR_EMAIL = 'system@internal.local';

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`${name} must be set to seed the administrator account.`);
  }
  return value;
}

async function seedPermissionsAndRoles() {
  console.log('• permissions');
  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key: permission.key },
      create: { key: permission.key, label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
      update: { label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
    });
  }
  const all = await prisma.permission.findMany({ select: { id: true, key: true } });

  console.log('• roles');
  const administrator = await prisma.role.upsert({
    where: { name: 'Administrator' },
    create: { name: 'Administrator', description: 'Full access to every module and store.', isSystem: true, isAdministrator: true },
    update: { isSystem: true, isAdministrator: true },
  });
  for (const permission of all) {
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: administrator.id, permissionId: permission.id } },
      create: { roleId: administrator.id, permissionId: permission.id },
      update: {},
    });
  }

  const managerKeys = PERMISSIONS.filter((permission) => !permission.adminOnly).map((permission) => permission.key);
  const manager = await prisma.role.upsert({
    where: { name: 'Store Manager' },
    create: { name: 'Store Manager', description: 'Day-to-day store and order operations without administrator-only overrides.' },
    update: {},
  });
  for (const permission of all.filter((candidate) => managerKeys.includes(candidate.key as never))) {
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: manager.id, permissionId: permission.id } },
      create: { roleId: manager.id, permissionId: permission.id },
      update: {},
    });
  }

  const staffKeys = [
    'products.view',
    'inventory.view',
    'inventory.movements.view',
    'orders.view',
    'orders.create',
    'orders.edit',
    'orders.status.confirm',
    'orders.status.hold',
    'orders.status.dispatch',
    'orders.status.deliver',
    'orders.status.return_processing',
    'orders.status.return_received',
    'orders.status.damaged',
    'orders.status.cancel',
    'orders.courier.view',
    'orders.courier.book',
    'customers.view',
    'customers.create',
    'purchases.view',
    'vendors.view',
  ];
  const staff = await prisma.role.upsert({
    where: { name: 'Order Staff' },
    create: { name: 'Order Staff', description: 'Takes orders, books couriers and records deliveries.' },
    update: {},
  });
  for (const permission of all.filter((candidate) => staffKeys.includes(candidate.key))) {
    await prisma.rolePermission.upsert({
      where: { roleId_permissionId: { roleId: staff.id, permissionId: permission.id } },
      create: { roleId: staff.id, permissionId: permission.id },
      update: {},
    });
  }
  return { administrator };
}

async function seedStores() {
  console.log('• default store');
  const store = await prisma.store.upsert({
    where: { code: 'MAIN' },
    create: {
      name: process.env.DEFAULT_STORE_NAME || 'Main Store',
      code: 'MAIN',
      type: 'STORE',
      address: process.env.DEFAULT_STORE_ADDRESS || null,
      phone: process.env.DEFAULT_STORE_PHONE || null,
    },
    update: {},
  });
  return { store };
}

async function seedSystemActor(administratorRoleId: string) {
  console.log('• system actor');
  const existing = await prisma.user.findUnique({ where: { email: SYSTEM_ACTOR_EMAIL } });
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { isSystem: true, isActive: false } });
    return existing.id;
  }
  const user = await prisma.user.create({
    data: {
      id: SYSTEM_ACTOR_ID,
      name: 'System',
      email: SYSTEM_ACTOR_EMAIL,
      username: 'system',
      roleId: administratorRoleId,
      isSystem: true,
      isActive: false,
      emailVerified: true,
      mustChangePassword: false,
    },
  });
  return user.id;
}

async function seedAdministrator(roleId: string, storeId: string | null) {
  console.log('• administrator');
  const email = requireEnv('ADMIN_EMAIL');
  const password = requireEnv('ADMIN_PASSWORD');
  const name = process.env.ADMIN_NAME || 'Administrator';
  const username = process.env.ADMIN_USERNAME || 'admin';
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`  administrator ${email} already exists; password left unchanged`);
    return existing.id;
  }
  const userId = crypto.randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name,
      email,
      username,
      roleId,
      primaryStoreId: storeId,
      isActive: true,
      emailVerified: true,
      mustChangePassword: false,
      accounts: {
        create: { accountId: userId, providerId: 'credential', password: await hashPassword(password) },
      },
      ...(storeId ? { stores: { create: [{ storeId, isPrimary: true }] } } : {}),
    },
  });
  console.log(`  created administrator ${email}`);
  return userId;
}

async function seedSettings(businessName: string) {
  console.log('• settings');
  const defaults: Array<{ key: string; value: unknown }> = [
    {
      key: 'general',
      value: {
        businessName,
        address: process.env.DEFAULT_STORE_ADDRESS || '',
        phone: process.env.DEFAULT_STORE_PHONE || '',
        email: '',
        logoUrl: '',
        dateFormat: 'DD MMM YYYY',
      },
    },
    { key: 'inventory', value: { lowStockThreshold: 5, adjustmentReasons: ['Stock count correction', 'Found stock', 'Sample or gift', 'Write-off', 'Other'] } },
    { key: 'finance', value: { defaultDeliveryCharge: '80.00' } },
  ];
  for (const setting of defaults) {
    await prisma.appSetting.upsert({
      where: { key: setting.key },
      create: { key: setting.key, value: setting.value as never },
      update: {},
    });
  }

  console.log('• courier placeholder');
  await prisma.courierAccount.upsert({
    where: { provider: 'steadfast' },
    create: {
      provider: 'steadfast',
      isActive: false,
      isDefault: true,
      baseUrl: 'https://portal.packzy.com/api/v1',
      apiKey: process.env.STEADFAST_API_KEY || null,
      secretKey: process.env.STEADFAST_SECRET_KEY || null,
      webhookSecret: process.env.STEADFAST_WEBHOOK_SECRET || null,
    },
    update: {},
  });
}

async function main() {
  const { administrator } = await seedPermissionsAndRoles();
  const { store } = await seedStores();
  const systemActorId = await seedSystemActor(administrator.id);
  await seedAdministrator(administrator.id, store.id);
  await seedSettings(process.env.NEXT_PUBLIC_APP_NAME || 'Shoes & Bags BMS');
  console.log(`Seed complete (system actor id: ${systemActorId}).`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
