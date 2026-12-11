import 'server-only';

import { hashPassword } from 'better-auth/crypto';
import { prisma } from '@/lib/db';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { ALL_PERMISSION_KEYS, ADMIN_ONLY_PERMISSIONS, PERMISSIONS, type PermissionKey } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Administration: staff accounts, roles and the employee directory.
 *
 * Two rules keep this safe:
 *  - an administrator role cannot be stripped of its power (only a non-admin
 *    role can have its permission list edited), and
 *  - the last active administrator can never be deactivated or demoted, so the
 *    system can always be administered.
 */

async function actorIsAdministrator(user: SessionUser): Promise<void> {
  if (!user.isAdministrator) throw new DomainError('Only an administrator can do that.', 'FORBIDDEN');
}

export async function listUsers() {
  const users = await prisma.user.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      phone: true,
      isActive: true,
      mustChangePassword: true,
      lastLoginAt: true,
      createdAt: true,
      role: { select: { id: true, name: true, isAdministrator: true } },
      stores: { select: { store: { select: { id: true, name: true } } } },
      employee: { select: { id: true } },
    },
  });
  return users;
}

export async function listRoles() {
  const roles = await prisma.role.findMany({
    orderBy: [{ isAdministrator: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      isAdministrator: true,
      isSystem: true,
      version: true,
      _count: { select: { users: true } },
      rolePermissions: { select: { permission: { select: { key: true } } } },
    },
  });
  return roles.map((role) => ({
    ...role,
    rolePermissions: role.rolePermissions.map(({ permission }) => ({
      permission: { key: permission.key === 'orders.status_override' ? 'orders.status.override' : permission.key },
    })),
  }));
}

export async function listStores() {
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

export async function createUser(
  actor: SessionUser,
  input: {
    name: string;
    email: string;
    username: string;
    phone: string | null;
    roleId: string;
    storeIds: string[];
    primaryStoreId: string | null;
    password: string;
    mustChangePassword: boolean;
  },
) {
  const role = await prisma.role.findUnique({ where: { id: input.roleId }, select: { id: true, name: true, isAdministrator: true } });
  if (!role) throw new ValidationError('Choose a role.', { roleId: ['Role not found'] });
  if (role.isAdministrator) await actorIsAdministrator(actor);

  const clash = await prisma.user.findFirst({ where: { OR: [{ email: input.email }, { username: input.username }] }, select: { id: true } });
  if (clash) throw new ConflictError('A user with that email or username already exists.', { email: 'Duplicate' });

  const storeIds = uniqueIds(input.storeIds);
  if (storeIds.length > 0) {
    const found = await prisma.store.count({ where: { id: { in: storeIds } } });
    if (found !== storeIds.length) throw new ValidationError('One of the chosen stores no longer exists.');
  }
  const primaryStoreId = input.primaryStoreId && storeIds.includes(input.primaryStoreId) ? input.primaryStoreId : storeIds[0] ?? null;
  const userId = crypto.randomUUID().replace(/-/g, '');

  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        id: userId,
        name: input.name,
        email: input.email,
        username: input.username,
        phone: input.phone,
        roleId: role.id,
        primaryStoreId,
        isActive: true,
        mustChangePassword: input.mustChangePassword,
        accounts: { create: { accountId: userId, providerId: 'credential', password: await hashPassword(input.password) } },
        stores: { create: storeIds.map((storeId) => ({ storeId, isPrimary: storeId === primaryStoreId })) },
      },
      select: { id: true, name: true },
    });
    await recordActivity(tx, actor, {
      module: 'users',
      action: 'USER_CREATED',
      entityType: 'User',
      entityId: user.id,
      entityRef: input.email,
      afterData: { name: input.name, role: role.name, stores: storeIds.length },
    });
    return user;
  });
  return created;
}

export async function updateUser(
  actor: SessionUser,
  input: { userId: string; name: string; phone: string | null; roleId: string; storeIds: string[]; isActive: boolean },
) {
  const current = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true, name: true, email: true, isActive: true, roleId: true, role: { select: { isAdministrator: true } } },
  });
  if (!current) throw new NotFoundError('User');
  const nextRole = await prisma.role.findUnique({ where: { id: input.roleId }, select: { id: true, name: true, isAdministrator: true } });
  if (!nextRole) throw new ValidationError('Choose a role.', { roleId: ['Role not found'] });

  const touchesAdministration = current.role.isAdministrator || nextRole.isAdministrator;
  if (touchesAdministration) await actorIsAdministrator(actor);
  if (current.id === actor.id && (!input.isActive || !nextRole.isAdministrator)) {
    throw new DomainError('You cannot deactivate yourself or remove your own administrator access.', 'SELF_LOCKOUT');
  }
  if (current.role.isAdministrator && (!nextRole.isAdministrator || !input.isActive)) {
    const remaining = await prisma.user.count({
      where: { id: { not: current.id }, isActive: true, role: { isAdministrator: true } },
    });
    if (remaining === 0) throw new DomainError('This is the last active administrator.', 'LAST_ADMINISTRATOR');
  }

  const storeIds = uniqueIds(input.storeIds);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: current.id },
      data: { name: input.name, phone: input.phone, roleId: nextRole.id, isActive: input.isActive },
    });
    await tx.userStore.deleteMany({ where: { userId: current.id } });
    if (storeIds.length > 0) {
      await tx.userStore.createMany({ data: storeIds.map((storeId, index) => ({ userId: current.id, storeId, isPrimary: index === 0 })) });
    }
    await tx.user.update({ where: { id: current.id }, data: { primaryStoreId: storeIds[0] ?? null } });
    await recordActivity(tx, actor, {
      module: 'users',
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: current.id,
      entityRef: current.email,
      beforeData: { roleId: current.roleId, isActive: current.isActive },
      afterData: { roleId: nextRole.id, role: nextRole.name, isActive: input.isActive, stores: storeIds.length },
    });
  });
}

export async function resetUserPassword(actor: SessionUser, input: { userId: string; password: string; mustChangePassword: boolean }) {
  const target = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true, role: { select: { isAdministrator: true } } } });
  if (!target) throw new NotFoundError('User');
  if (target.role.isAdministrator) await actorIsAdministrator(actor);
  const hashed = await hashPassword(input.password);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.account.updateMany({ where: { userId: target.id, providerId: 'credential' }, data: { password: hashed } });
    if (updated.count === 0) throw new DomainError('This user has no password login to reset.', 'NO_CREDENTIAL');
    await tx.user.update({ where: { id: target.id }, data: { mustChangePassword: input.mustChangePassword } });
    // Existing sessions are dropped: a password reset must end them.
    await tx.session.deleteMany({ where: { userId: target.id } });
    await recordActivity(tx, actor, {
      module: 'users',
      action: 'PASSWORD_RESET',
      entityType: 'User',
      entityId: target.id,
      entityRef: target.email,
    });
  });
}

export async function createRole(actor: SessionUser, input: { name: string; description: string | null; permissions: string[] }) {
  await actorIsAdministrator(actor);
  if (await prisma.role.findFirst({ where: { name: input.name } })) throw new ConflictError('A role with that name already exists.', { name: 'Duplicate' });
  const keys = sanitisePermissions(input.permissions);
  const permissionIds = await ensurePermissions(keys);
  const role = await prisma.$transaction(async (tx) => {
    const created = await tx.role.create({
      data: {
        name: input.name,
        description: input.description,
        isAdministrator: false,
        rolePermissions: { create: keys.map((key) => ({ permissionId: permissionIds.get(key)! })) },
      },
      select: { id: true, name: true },
    });
    await recordActivity(tx, actor, {
      module: 'roles',
      action: 'ROLE_CREATED',
      entityType: 'Role',
      entityId: created.id,
      entityRef: created.name,
      afterData: { permissions: keys.length },
    });
    return created;
  });
  return role;
}

export async function updateRole(
  actor: SessionUser,
  input: { roleId: string; name: string; description: string | null; permissions: string[]; expectedVersion: number },
) {
  await actorIsAdministrator(actor);
  const role = await prisma.role.findUnique({ where: { id: input.roleId }, select: { id: true, name: true, isAdministrator: true, version: true } });
  if (!role) throw new NotFoundError('Role');
  if (role.isAdministrator) throw new DomainError('The administrator role always has every permission and cannot be edited.', 'ADMIN_ROLE_LOCKED');
  if (role.version !== input.expectedVersion) throw new DomainError('This role was changed by someone else. Reload and try again.', 'VERSION_CONFLICT');
  const keys = sanitisePermissions(input.permissions);
  if (keys.length === 0) throw new ValidationError('A role needs at least one permission.', { permissions: ['Choose at least one'] });
  const permissionIds = await ensurePermissions(keys);

  await prisma.$transaction(async (tx) => {
    await tx.role.update({
      where: { id: role.id },
      data: { name: input.name, description: input.description, version: { increment: 1 } },
    });
    await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
    await tx.rolePermission.createMany({ data: keys.map((key) => ({ roleId: role.id, permissionId: permissionIds.get(key)! })) });
    await recordActivity(tx, actor, {
      module: 'roles',
      action: 'ROLE_UPDATED',
      entityType: 'Role',
      entityId: role.id,
      entityRef: input.name,
      beforeData: { name: role.name },
      afterData: { name: input.name, permissions: keys.length },
    });
  });
}

/**
 * Permission catalogue rows are created on demand. The seed normally creates
 * them, but a fresh database (or a newly added permission key) must not make
 * role editing fail with an unhelpful foreign-key error.
 */
async function ensurePermissions(keys: PermissionKey[]): Promise<Map<PermissionKey, string>> {
  const ids = new Map<PermissionKey, string>();
  if (keys.length === 0) return ids;
  const definitions = PERMISSIONS.filter((definition) => keys.includes(definition.key));
  const rows = await Promise.all(
    definitions.map((definition) =>
      prisma.permission.upsert({
        where: { key: definition.key },
        update: { label: definition.label, group: definition.group, adminOnly: definition.adminOnly },
        create: { key: definition.key, label: definition.label, group: definition.group, adminOnly: definition.adminOnly },
        select: { id: true, key: true },
      }),
    ),
  );
  for (const row of rows) ids.set(row.key as PermissionKey, row.id);
  return ids;
}

/**
 * Admin-only permissions are only grantable to a role an administrator controls;
 * unknown keys are dropped rather than rejected so a stale client cannot lock a
 * whole permission set out of date.
 */
function sanitisePermissions(keys: string[]): PermissionKey[] {
  const valid = new Set(ALL_PERMISSION_KEYS);
  const normalized = keys.map((key) => key === 'orders.status_override' ? 'orders.status.override' : key);
  const cleaned = [...new Set(normalized.filter((key): key is PermissionKey => valid.has(key as PermissionKey)))];
  return cleaned.filter((key) => !ADMIN_ONLY_PERMISSIONS.has(key));
}

export async function listEmployees() {
  return prisma.employee.findMany({
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      address: true,
      designation: true,
      joinDate: true,
      isActive: true,
      userId: true,
      user: { select: { id: true, email: true, username: true } },
    },
  });
}

export async function saveEmployee(
  actor: SessionUser,
  input: {
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    designation: string | null;
    joinDate: string | null;
    userId: string | null;
    isActive: boolean;
  },
  employeeId?: string,
) {
  if (input.userId) {
    const linked = await prisma.employee.findFirst({ where: { userId: input.userId, id: { not: employeeId ?? '__none__' } }, select: { id: true } });
    if (linked) throw new ConflictError('That login is already linked to another employee.');
  }
  const data = {
    name: input.name,
    phone: input.phone,
    email: input.email,
    address: input.address,
    designation: input.designation,
    joinDate: input.joinDate ? new Date(input.joinDate) : null,
    userId: input.userId,
    isActive: input.isActive,
  };
  if (employeeId) {
    const existing = await prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true, name: true } });
    if (!existing) throw new NotFoundError('Employee');
    const employee = await prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({ where: { id: employeeId }, data, select: { id: true, name: true } });
      await recordActivity(tx, actor, {
        module: 'employees',
        action: 'EMPLOYEE_UPDATED',
        entityType: 'Employee',
        entityId: updated.id,
        entityRef: updated.name,
        beforeData: { name: existing.name },
        afterData: { name: input.name, isActive: input.isActive },
      });
      return updated;
    });
    return employee;
  }
  const employee = await prisma.$transaction(async (tx) => {
    const created = await tx.employee.create({ data, select: { id: true, name: true } });
    await recordActivity(tx, actor, {
      module: 'employees',
      action: 'EMPLOYEE_CREATED',
      entityType: 'Employee',
      entityId: created.id,
      entityRef: created.name,
      afterData: { name: input.name, designation: input.designation },
    });
    return created;
  });
  return employee;
}

export async function toggleEmployee(actor: SessionUser, input: { id: string; isActive: boolean }) {
  const employee = await prisma.employee.findUnique({ where: { id: input.id }, select: { id: true, name: true, isActive: true } });
  if (!employee) throw new NotFoundError('Employee');
  await prisma.$transaction(async (tx) => {
    await tx.employee.update({ where: { id: employee.id }, data: { isActive: input.isActive } });
    await recordActivity(tx, actor, {
      module: 'employees',
      action: input.isActive ? 'EMPLOYEE_ACTIVATED' : 'EMPLOYEE_DEACTIVATED',
      entityType: 'Employee',
      entityId: employee.id,
      entityRef: employee.name,
      beforeData: { isActive: employee.isActive },
      afterData: { isActive: input.isActive },
    });
  });
}

function uniqueIds(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
