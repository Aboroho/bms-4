import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import {
  createRole,
  createUser,
  listUsers,
  resetUserPassword,
  saveEmployee,
  toggleEmployee,
  updateRole,
  updateUser,
} from '@/features/admin/service';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let adminRoleId: string;

const newUser = () => ({
  name: unique('Staff'),
  email: `${unique('staff').toLowerCase()}@example.test`,
  username: unique('staff').toLowerCase().slice(0, 40),
  phone: null,
  roleId: '',
  storeIds: [storeId],
  primaryStoreId: storeId,
  password: 'Password123',
  mustChangePassword: true,
});

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  adminRoleId = admin.__roleId;
  storeId = (await createStore(prisma)).id;
});

describe('staff accounts', () => {
  it('creates a user with a hashed credential, store access and audit entry', async () => {
    const input = { ...newUser(), roleId: adminRoleId };
    const created = await createUser(admin, input);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: created.id }, include: { accounts: true, stores: true } });

    expect(user.email).toBe(input.email);
    expect(user.stores).toHaveLength(1);
    expect(user.primaryStoreId).toBe(storeId);
    expect(user.mustChangePassword).toBe(true);
    expect(user.accounts).toHaveLength(1);
    expect(user.accounts[0].providerId).toBe('credential');
    expect(user.accounts[0].password).not.toBe(input.password);
    expect(user.accounts[0].password).toMatch(/^[a-f0-9]{32,}:/);

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'USER_CREATED' } });
    expect(activity.entityRef).toBe(input.email);
  });

  it('rejects duplicate email or username, and unknown stores', async () => {
    const input = { ...newUser(), roleId: adminRoleId };
    await createUser(admin, input);
    await expect(createUser(admin, { ...newUser(), roleId: adminRoleId, email: input.email })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(createUser(admin, { ...newUser(), roleId: adminRoleId, username: input.username })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(createUser(admin, { ...newUser(), roleId: adminRoleId, storeIds: ['missing'] })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('replaces store access and enforces the last-administrator rule', async () => {
    const created = await createUser(admin, { ...newUser(), roleId: adminRoleId });
    const secondStore = (await createStore(prisma)).id;
    await updateUser(admin, { userId: created.id, name: 'Updated name', phone: null, roleId: adminRoleId, storeIds: [secondStore], isActive: true });
    const stores = await prisma.userStore.findMany({ where: { userId: created.id } });
    expect(stores.map((store) => store.storeId)).toEqual([secondStore]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: created.id } })).primaryStoreId).toBe(secondStore);

    // The acting admin is the only remaining administrator: cannot self-demote.
    await expect(updateUser(admin, { userId: admin.id, name: admin.name, phone: null, roleId: created ? adminRoleId : adminRoleId, storeIds: [], isActive: false })).rejects.toMatchObject({
      code: 'SELF_LOCKOUT',
    });
  });

  it('resets a password and drops existing sessions', async () => {
    const created = await createUser(admin, { ...newUser(), roleId: adminRoleId });
    await prisma.session.create({
      data: { id: unique('session'), token: unique('token'), userId: created.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    await resetUserPassword(admin, { userId: created.id, password: 'BrandNew123', mustChangePassword: false });
    expect(await prisma.session.count({ where: { userId: created.id } })).toBe(0);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(user.mustChangePassword).toBe(false);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PASSWORD_RESET' } });
    expect(activity.entityId).toBe(created.id);
  });

  it('lists users with their role and store names', async () => {
    await createUser(admin, { ...newUser(), roleId: adminRoleId });
    const users = await listUsers();
    expect(users.length).toBe(2);
    expect(users.every((user) => user.role.name.length > 0)).toBe(true);
  });
});

describe('roles', () => {
  it('normalizes the legacy status-override permission and drops unknown keys', async () => {
    const role = await createRole(admin, {
      name: unique('Cashier'),
      description: 'Till operator',
      permissions: ['orders.view', 'orders.create', 'orders.status_override', 'not-a-real-permission'],
    });
    const permissions = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permission: { select: { key: true } } } });
    expect(permissions.map((entry) => entry.permission.key).sort()).toEqual(['orders.create', 'orders.status.override', 'orders.view']);
  });

  it('refuses duplicate role names and edits the administrator role', async () => {
    const name = unique('Support');
    const role = await createRole(admin, { name, description: null, permissions: ['orders.view'] });
    await expect(createRole(admin, { name, description: null, permissions: ['orders.view'] })).rejects.toMatchObject({ code: 'CONFLICT' });

    const adminRole = await prisma.role.findUniqueOrThrow({ where: { id: adminRoleId } });
    await expect(updateRole(admin, { roleId: adminRole.id, name: 'Hacked', description: null, permissions: ['orders.view'], expectedVersion: adminRole.version })).rejects.toMatchObject({
      code: 'ADMIN_ROLE_LOCKED',
    });
    expect(role.id).toBeTruthy();
  });

  it('updates permissions, bumps the version and rejects a stale edit', async () => {
    const role = await createRole(admin, { name: unique('Picker'), description: null, permissions: ['orders.view'] });
    const before = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    await updateRole(admin, { roleId: role.id, name: 'Picker 2', description: null, permissions: ['orders.view', 'inventory.view'], expectedVersion: before.version });
    const after = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    expect(after.version).toBe(before.version + 1);
    expect(await prisma.rolePermission.count({ where: { roleId: role.id } })).toBe(2);

    await expect(updateRole(admin, { roleId: role.id, name: 'X', description: null, permissions: ['orders.view'], expectedVersion: before.version })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });
});

describe('employees', () => {
  it('creates and updates an employee, and refuses a duplicate login link', async () => {
    const userA = await createUser(admin, { ...newUser(), roleId: adminRoleId });
    const userB = await createUser(admin, { ...newUser(), roleId: adminRoleId });
    const employee = await saveEmployee(admin, {
      name: 'Karim Uddin',
      phone: '01711000001',
      email: null,
      address: null,
      designation: 'Salesperson',
      joinDate: '2025-01-15',
      userId: userA.id,
      isActive: true,
    });

    await expect(
      saveEmployee(admin, { name: 'Other', phone: null, email: null, address: null, designation: null, joinDate: null, userId: userA.id, isActive: true }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    await saveEmployee(
      admin,
      { name: 'Karim Uddin', phone: '01711000001', email: null, address: 'Bogura', designation: 'Senior Salesperson', joinDate: '2025-01-15', userId: userB.id, isActive: true },
      employee.id,
    );
    const updated = await prisma.employee.findUniqueOrThrow({ where: { id: employee.id } });
    expect(updated).toMatchObject({ designation: 'Senior Salesperson', address: 'Bogura', userId: userB.id });

    await toggleEmployee(admin, { id: employee.id, isActive: false });
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: employee.id } })).isActive).toBe(false);
  });
});
