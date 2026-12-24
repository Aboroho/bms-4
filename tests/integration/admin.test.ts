import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createRole, createUser, listUsers, resetUserPassword, saveEmployee, toggleEmployee, updateRole, updateUser } from '@/features/admin/server';
import { effectiveRolePermissions } from '@/lib/permissions';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let orderStaffRoleId: string;

/**
 * A minimal Store role with view rights. `orders.create` is deliberately NOT in
 * this role: it carries prerequisites (same-store inventory.stock.view plus
 * global product/customer lookups) and the assignment boundary re-checks them.
 */
async function createOrderStaffRole(name = unique('OrderStaff')) {
  return createRole(admin, {
    name,
    description: null,
    scope: 'STORE',
    permissions: ['orders.view', 'inventory.stock.view'],
  });
}

/** Store role that creates orders — used for the prerequisite boundaries. */
async function createOrderCreatorRole(name = unique('OrderCreator')) {
  return createRole(admin, {
    name,
    description: null,
    scope: 'STORE',
    permissions: ['orders.view', 'inventory.stock.view', 'orders.create'],
  });
}

const newUser = () => ({
  name: unique('Staff'),
  email: `${unique('staff').toLowerCase()}@example.test`,
  username: unique('staff').toLowerCase().slice(0, 40),
  phone: null,
  globalRoleId: null as string | null,
  storeRoles: [] as Array<{ storeId: string; roleId: string }>,
  isSuperAdmin: false,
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
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  orderStaffRoleId = (await createOrderStaffRole()).id;
});

describe('staff accounts', () => {
  it('creates a user with a hashed credential, explicit store role rows and an audit entry', async () => {
    const input = { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] };
    const created = await createUser(admin, input);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: created.id },
      include: { accounts: true, storeRoleAssignments: true },
    });

    expect(user.email).toBe(input.email);
    expect(user.storeRoleAssignments).toHaveLength(1);
    expect(user.storeRoleAssignments[0]).toMatchObject({ storeId, roleId: orderStaffRoleId });
    expect(user.globalRoleId).toBeNull();
    expect(user.isSuperAdmin).toBe(false);
    expect(user.mustChangePassword).toBe(true);
    expect(user.accounts).toHaveLength(1);
    expect(user.accounts[0].providerId).toBe('credential');
    expect(user.accounts[0].password).not.toBe(input.password);
    expect(user.accounts[0].password).toMatch(/^[a-f0-9]{32,}:/);

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'USER_CREATED' } });
    expect(activity.entityRef).toBe(input.email);
  });

  it('rejects duplicate email or username, unknown stores and repeated stores', async () => {
    const input = { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] };
    await createUser(admin, input);
    await expect(createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }], email: input.email })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }], username: input.username })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      createUser(admin, { ...newUser(), storeRoles: [{ storeId: 'missing', roleId: orderStaffRoleId }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }, { storeId, roleId: orderStaffRoleId }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('rejects a Store role in a Global slot and a Global role in a Store slot', async () => {
    const globalRole = await createRole(admin, {
      name: unique('Global'),
      description: null,
      scope: 'GLOBAL',
      permissions: ['products.view'],
    });
    await expect(
      createUser(admin, { ...newUser(), globalRoleId: orderStaffRoleId, storeRoles: [] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createUser(admin, { ...newUser(), globalRoleId: globalRole.id, storeRoles: [{ storeId, roleId: globalRole.id }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('replaces per-store role rows as an explicit set', async () => {
    const created = await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
    const secondStore = (await createStore(prisma)).id;
    await updateUser(admin, {
      userId: created.id,
      name: 'Updated name',
      phone: null,
      globalRoleId: null,
      storeRoles: [{ storeId: secondStore, roleId: orderStaffRoleId }],
      isActive: true,
      isSuperAdmin: false,
    });
    const rows = await prisma.userStoreRole.findMany({ where: { userId: created.id } });
    expect(rows.map((row) => row.storeId)).toEqual([secondStore]);
    expect(rows[0].roleId).toBe(orderStaffRoleId);
  });

  it('refuses self-lockout and protects the last Super Administrator', async () => {
    // Self-deactivation and self-demotion are refused.
    await expect(
      updateUser(admin, { userId: admin.id, name: admin.name, phone: null, globalRoleId: null, storeRoles: [], isActive: false, isSuperAdmin: true }),
    ).rejects.toMatchObject({ code: 'SELF_LOCKOUT' });
    await expect(
      updateUser(admin, { userId: admin.id, name: admin.name, phone: null, globalRoleId: null, storeRoles: [], isActive: true, isSuperAdmin: false }),
    ).rejects.toMatchObject({ code: 'SELF_LOCKOUT' });

    // A users manager who is not a Super Administrator cannot deactivate the
    // only remaining Super Administrator.
    const manager = await createUserContext(prisma, { permissions: ['users.manage'], storeIds: [storeId] });
    await expect(
      updateUser(manager, { userId: admin.id, name: admin.name, phone: null, globalRoleId: null, storeRoles: [], isActive: false, isSuperAdmin: true }),
    ).rejects.toMatchObject({ code: 'LAST_ADMINISTRATOR' });
  });

  it('only Super Administrators grant or revoke the Super Administrator flag', async () => {
    const manager = await createUserContext(prisma, { permissions: ['users.manage'], storeIds: [storeId] });
    await expect(
      createUser(manager, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }], isSuperAdmin: true }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const target = await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
    await expect(
      updateUser(manager, {
        userId: target.id,
        name: target.name,
        phone: null,
        globalRoleId: null,
        storeRoles: [{ storeId, roleId: orderStaffRoleId }],
        isActive: true,
        isSuperAdmin: true,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('resets a password and drops existing sessions', async () => {
    const created = await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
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

  it('lists users with their global role and per-store roles', async () => {
    await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
    const users = await listUsers();
    expect(users.length).toBe(2);
    const created = users.find((user) => user.name.startsWith('Staff'));
    expect(created?.globalRole).toBeNull();
    expect(created?.storeRoleAssignments[0]).toMatchObject({ storeId });
  });
});

describe('roles', () => {
  it('drops unknown keys and keeps a role scope-pure', async () => {
    const role = await createRole(admin, {
      name: unique('Cashier'),
      description: 'Till operator',
      scope: 'STORE',
      permissions: ['orders.view', 'orders.create', 'inventory.stock.view', 'not-a-real-permission'],
    });
    const permissions = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permission: { select: { key: true } } } });
    expect(permissions.map((entry) => entry.permission.key).sort()).toEqual(['inventory.stock.view', 'orders.create', 'orders.view']);

    // A GLOBAL key cannot ride inside a Store role and vice versa.
    await expect(
      createRole(admin, { name: unique('Mixed'), description: null, scope: 'STORE', permissions: ['orders.view', 'products.view'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createRole(admin, { name: unique('Mixed'), description: null, scope: 'GLOBAL', permissions: ['products.view', 'orders.view'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('refuses a role whose scope would change on edit', async () => {
    const role = await createRole(admin, { name: unique('Scope'), description: null, scope: 'STORE', permissions: ['orders.view'] });
    await expect(
      updateRole(admin, { roleId: role.id, name: role.name, description: null, scope: 'GLOBAL', permissions: ['products.view'], expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'ROLE_SCOPE_IMMUTABLE' });
  });

  it('derives order-creation prerequisites at role level instead of rejecting them', async () => {
    /*
     * `orders.create` needs `inventory.stock.view` in the same store. The
     * administrator no longer has to tick it: the server derives the automatic
     * prerequisite from the catalogue and stores only the DIRECT selection, so
     * the role is accepted and the prerequisite works at runtime.
     */
    const derived = await createRole(admin, {
      name: unique('Derived'),
      description: null,
      scope: 'STORE',
      permissions: ['orders.create'],
    });
    const rows = await prisma.rolePermission.findMany({ where: { roleId: derived.id }, select: { permission: { select: { key: true } } } });
    const stored = rows.map((row) => row.permission.key);
    // Only the direct selection is persisted — never the automatic closure.
    expect(stored).toEqual(['orders.create']);

    // Ticking the prerequisite directly is allowed too, and stays a direct selection.
    const explicit = await createRole(admin, {
      name: unique('Picker'),
      description: null,
      scope: 'STORE',
      permissions: ['orders.view', 'orders.create', 'inventory.stock.view'],
    });
    expect(explicit.id).toBeTruthy();
    const explicitRows = await prisma.rolePermission.findMany({ where: { roleId: explicit.id }, select: { permission: { select: { key: true } } } });
    expect(explicitRows.map((row) => row.permission.key).sort()).toEqual(['inventory.stock.view', 'orders.create', 'orders.view']);

    // Removing the prerequisite from the direct selections is no longer an error:
    // it is still derived automatically from `orders.create`.
    const before = await prisma.role.findUniqueOrThrow({ where: { id: explicit.id } });
    await expect(
      updateRole(admin, { roleId: explicit.id, name: explicit.name, description: null, scope: 'STORE', permissions: ['orders.view', 'orders.create'], expectedVersion: before.version }),
    ).resolves.toBeUndefined();
    const afterRows = await prisma.rolePermission.findMany({ where: { roleId: explicit.id }, select: { permission: { select: { key: true } } } });
    expect(afterRows.map((row) => row.permission.key).sort()).toEqual(['orders.create', 'orders.view']);
  });

  it('accepts a granular exchange role and derives its prerequisites', async () => {
    // exchanges.create requires exchanges.view and orders.create in the same
    // store; neither has to be selected by hand, and neither is persisted.
    const role = await createRole(admin, { name: unique('Exchanges'), description: null, scope: 'STORE', permissions: ['exchanges.create'] });
    const rows = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permission: { select: { key: true } } } });
    expect(rows.map((row) => row.permission.key)).toEqual(['exchanges.create']);
    const effective = effectiveRolePermissions(['exchanges.create'], 'STORE');
    expect(effective).toEqual(expect.arrayContaining(['exchanges.create', 'exchanges.view', 'orders.create', 'orders.view']));
    // Creation never implies cancellation or receipt.
    expect(effective).not.toContain('exchanges.cancel');
    expect(effective).not.toContain('exchanges.receive');
  });

  it('refuses an unsatisfied anyOf dependency and stores the chosen alternative', async () => {
    // reports.export requires exactly one report family.
    await expect(
      createRole(admin, { name: unique('NoChoice'), description: null, scope: 'STORE', permissions: ['reports.export'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const chosen = 'reports.sales.view';
    const role = await createRole(admin, {
      name: unique('WithChoice'),
      description: null,
      scope: 'STORE',
      permissions: ['reports.export'],
      dependencyChoices: { 'reports.export': chosen },
    });
    const stored = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permission: { select: { key: true } } } });
    expect(stored.map((row) => row.permission.key)).toEqual(['reports.export']);
    const choices = await prisma.roleDependencyChoice.findMany({ where: { roleId: role.id } });
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({ permissionKey: 'reports.export', chosenKey: chosen });
    // Only the chosen alternative is effective — never the whole family list.
    const effective = effectiveRolePermissions(['reports.export'], 'STORE', { 'reports.export': chosen });
    expect(effective).toContain(chosen);
    expect(effective).not.toContain('reports.inventory.view');
    expect(effective).not.toContain('reports.courier.view');
  });

  it('never lets a store role hold a global permission', async () => {
    await expect(
      createRole(admin, { name: unique('MixedScope'), description: null, scope: 'STORE', permissions: ['orders.view', 'costs.view'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('validates prerequisites when a role is assigned', async () => {
    // A Store role holding orders.create also needs the user's Global Role to
    // provide products.lookup and customers.lookup, and the role itself must
    // hold inventory.stock.view in the same store.
    const creatorRoleId = (await createOrderCreatorRole()).id;
    const globalLookups = await createRole(admin, {
      name: unique('Lookups'),
      description: null,
      scope: 'GLOBAL',
      permissions: ['products.lookup', 'customers.lookup'],
    });

    await expect(
      createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: creatorRoleId }] }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    const created = await createUser(admin, {
      ...newUser(),
      globalRoleId: globalLookups.id,
      storeRoles: [{ storeId, roleId: creatorRoleId }],
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: created.id } })).globalRoleId).toBe(globalLookups.id);

    // Dropping the Global Role again re-triggers the prerequisite check.
    await expect(
      updateUser(admin, {
        userId: created.id,
        name: created.name,
        phone: null,
        globalRoleId: null,
        storeRoles: [{ storeId, roleId: creatorRoleId }],
        isActive: true,
        isSuperAdmin: false,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('refuses duplicate role names and stale edits, and bumps the version', async () => {
    const name = unique('Support');
    const role = await createRole(admin, { name, description: null, scope: 'STORE', permissions: ['orders.view'] });
    await expect(createRole(admin, { name, description: null, scope: 'STORE', permissions: ['orders.view'] })).rejects.toMatchObject({ code: 'CONFLICT' });

    const before = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    await updateRole(admin, { roleId: role.id, name: 'Support 2', description: null, scope: 'STORE', permissions: ['orders.view', 'inventory.view'], expectedVersion: before.version });
    const after = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    expect(after.version).toBe(before.version + 1);
    expect(await prisma.rolePermission.count({ where: { roleId: role.id } })).toBe(2);

    await expect(updateRole(admin, { roleId: role.id, name: 'X', description: null, scope: 'STORE', permissions: ['orders.view'], expectedVersion: before.version })).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });

  it('requires roles.elevated.manage to grant elevated permissions', async () => {
    const manager = await createUserContext(prisma, { permissions: ['roles.manage'], storeIds: [storeId] });
    await expect(
      createRole(manager, { name: unique('Override'), description: null, scope: 'STORE', permissions: ['orders.view', 'orders.status.override'] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const elevatedManager = await createUserContext(prisma, {
      permissions: ['roles.manage', 'roles.elevated.manage'],
      storeIds: [storeId],
    });
    const role = await createRole(elevatedManager, {
      name: unique('Override'),
      description: null,
      scope: 'STORE',
      permissions: ['orders.view', 'orders.status.override'],
    });
    expect(role.id).toBeTruthy();

    // SYSTEM permissions are only grantable by a Super Administrator.
    await expect(
      createRole(elevatedManager, { name: unique('SyS'), description: null, scope: 'GLOBAL', permissions: ['roles.manage', 'roles.elevated.manage'] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const systemRole = await createRole(admin, {
      name: unique('SyS'),
      description: null,
      scope: 'GLOBAL',
      permissions: ['roles.manage', 'roles.elevated.manage'],
    });
    expect(systemRole.id).toBeTruthy();
  });

  it('freezes roles used by a Super Administrator against ordinary role editors', async () => {
    const frozen = await createRole(admin, { name: unique('Frozen'), description: null, scope: 'GLOBAL', permissions: ['products.view'] });
    await prisma.user.update({ where: { id: admin.id }, data: { globalRoleId: frozen.id } });
    const editor = await createUserContext(prisma, { permissions: ['roles.manage', 'roles.elevated.manage'], storeIds: [storeId] });
    const before = await prisma.role.findUniqueOrThrow({ where: { id: frozen.id } });
    await expect(
      updateRole(editor, { roleId: frozen.id, name: 'Hacked', description: null, scope: 'GLOBAL', permissions: ['products.view'], expectedVersion: before.version }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('employees', () => {
  it('creates and updates an employee, and refuses a duplicate login link', async () => {
    const userA = await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
    const userB = await createUser(admin, { ...newUser(), storeRoles: [{ storeId, roleId: orderStaffRoleId }] });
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
