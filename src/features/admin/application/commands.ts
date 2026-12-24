import 'server-only';
import { hashPassword } from 'better-auth/crypto';
import type { PermissionScope } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import {
  ALL_PERMISSION_KEYS,
  isElevated,
  isSystemPermission,
  PERMISSIONS,
  permissionScope,
  type PermissionKey,
} from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';
import { can, requireGlobalPermission } from '@/lib/auth/authorize';

/**
 * User and role administration (spec 10).
 *
 * The model is one optional Global Role plus explicit Store Role rows — there
 * is no primary store, no silent all-store assignment and no administrator
 * role. `User.isSuperAdmin` is protected: only Super Administrators grant it,
 * nobody may lock themselves out, and the last active Super Administrator
 * cannot be demoted or deactivated.
 */

export type StoreRoleInput = { storeId: string; roleId: string };

function uniqueIds(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

// ---------------------------------------------------------------------------
// Permission-set validation (spec 5) — shared by role editing and assignment
// ---------------------------------------------------------------------------

/**
 * Every prerequisite a key declares must be reachable in the same evaluation
 * context. Same-store prerequisites have to be in the same role; global
 * prerequisites are checked against the holder's global keys (a Global Role at
 * editing time, the user's effective global permissions at assignment time).
 */
export function missingPrerequisites(
  keys: readonly PermissionKey[],
  globalKeys: readonly PermissionKey[] = keys,
  options: { checkGlobal?: boolean } = {},
): Array<{ key: PermissionKey; missing: PermissionKey[] }> {
  const checkGlobal = options.checkGlobal ?? true;
  const held = new Set<PermissionKey>(keys);
  const heldGlobal = new Set<PermissionKey>(globalKeys);
  const problems: Array<{ key: PermissionKey; missing: PermissionKey[] }> = [];
  for (const key of keys) {
    const definition = PERMISSIONS.find((entry) => entry.key === key);
    const missing: PermissionKey[] = [];
    for (const requirement of definition?.dependencies?.requires ?? []) {
      if (requirement.scope === 'GLOBAL') {
        // Global prerequisites of a Store role cannot live in the role itself;
        // they are checked against the user's Global Role at assignment time.
        if (!checkGlobal) continue;
        if (!heldGlobal.has(requirement.key)) missing.push(requirement.key);
      } else if (!held.has(requirement.key)) {
        missing.push(requirement.key);
      }
    }
    if (missing.length > 0) problems.push({ key, missing });
  }
  return problems;
}

function assertScopeMatches(roleScope: PermissionScope, keys: readonly PermissionKey[]): void {
  for (const key of keys) {
    if (permissionScope(key) !== roleScope) {
      throw new ValidationError(
        `A ${roleScope} role cannot contain the ${permissionScope(key)} permission "${key}".`,
        { permissions: [`"${key}" is ${permissionScope(key)} scope`] },
      );
    }
  }
}

/**
 * ELEVATED permissions need `roles.elevated.manage`; SYSTEM permissions need a
 * Super Administrator. The Role Editor never shows or edits dependencies —
 * they are enforced here from the source-controlled catalogue.
 */
function assertGrantable(actor: SessionUser, keys: readonly PermissionKey[]): void {
  const systemKeys = keys.filter((key) => isSystemPermission(key));
  const elevatedKeys = keys.filter((key) => isElevated(key));
  if (systemKeys.length > 0 && !actor.isSuperAdmin) {
    throw new ForbiddenError('Only a Super Administrator can grant elevated system permissions.');
  }
  if (elevatedKeys.length > 0 && !actor.isSuperAdmin && !can(actor, 'roles.elevated.manage')) {
    throw new ForbiddenError('You need the "Manage elevated roles" permission to grant elevated permissions.');
  }
}

function sanitisePermissions(keys: string[], roleScope: PermissionScope, actor: SessionUser): PermissionKey[] {
  const valid = new Set(ALL_PERMISSION_KEYS);
  const cleaned = [...new Set(keys.filter((key): key is PermissionKey => valid.has(key as PermissionKey)))];
  assertScopeMatches(roleScope, cleaned);
  assertGrantable(actor, cleaned);
  return cleaned;
}

/**
 * Role-level prerequisite validation: a role holding `orders.create` must also
 * hold `inventory.stock.view` in the same scope, and so on for every declared
 * dependency group.
 */
function assertRolePrerequisites(roleScope: PermissionScope, keys: readonly PermissionKey[]): void {
  for (const problem of missingPrerequisites(keys, keys, { checkGlobal: roleScope === 'GLOBAL' })) {
    throw new ValidationError(
      `The role is missing required permissions for "${problem.key}": ${problem.missing.join(', ')}.`,
      { permissions: [`"${problem.key}" also needs ${problem.missing.join(', ')}`] },
    );
  }
}

async function loadRoleOrThrow(roleId: string, expectedScope: PermissionScope) {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    select: { id: true, name: true, scope: true, isSystem: true, version: true },
  });
  if (!role) throw new ValidationError('Choose a role.', { roleId: ['Role not found'] });
  if (role.scope !== expectedScope) {
    throw new ValidationError(
      expectedScope === 'GLOBAL' ? 'Choose a Global role.' : 'Choose a Store role.',
      { roleId: [`This is a ${role.scope} role`] },
    );
  }
  return role;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export async function createUser(
  actor: SessionUser,
  input: {
    name: string;
    email: string;
    username: string;
    phone: string | null;
    globalRoleId: string | null;
    storeRoles: StoreRoleInput[];
    isSuperAdmin: boolean;
    password: string;
    mustChangePassword: boolean;
  },
) {
  requireGlobalPermission(actor, 'users.manage');
  if (input.isSuperAdmin && !actor.isSuperAdmin) {
    throw new ForbiddenError('Only a Super Administrator can grant Super Administrator access.');
  }

  const globalRole = input.globalRoleId ? await loadRoleOrThrow(input.globalRoleId, 'GLOBAL') : null;
  const rows = input.storeRoles.filter((row) => row.storeId && row.roleId);
  const storeIds = uniqueIds(rows.map((row) => row.storeId));
  if (storeIds.length !== rows.length) throw new ValidationError('A store can only appear once in the store role list.');

  const storeRoles = [] as Array<{ storeId: string; role: { id: string; name: string } }>;
  for (const row of rows) {
    const role = await loadRoleOrThrow(row.roleId, 'STORE');
    storeRoles.push({ storeId: row.storeId, role: { id: role.id, name: role.name } });
    await assertAssignmentGrantable(actor, role.id);
  }
  if (globalRole) await assertAssignmentGrantable(actor, globalRole.id);
  await validateAssignmentPrerequisites(globalRole?.id ?? null, storeRoles.map((entry) => entry.role.id));

  if (storeIds.length > 0) {
    // Deleted stores can never receive new assignments: the option list already
    // excludes them, and this re-check is the server-side authority.
    const found = await prisma.store.count({ where: { id: { in: storeIds }, isActive: true, deletedAt: null } });
    if (found !== storeIds.length) throw new ValidationError('One of the chosen stores no longer exists or is inactive.');
    if (!actor.isSuperAdmin) {
      const allowed = new Set(actor.storeRoles.map((role) => role.storeId));
      if (storeIds.some((id) => !allowed.has(id))) {
        throw new ValidationError('You cannot assign a store that you do not have access to yourself.');
      }
    }
  }

  const clash = await prisma.user.findFirst({ where: { OR: [{ email: input.email }, { username: input.username }] }, select: { id: true } });
  if (clash) throw new ConflictError('A user with that email or username already exists.', { email: 'Duplicate' });

  const userId = crypto.randomUUID().replace(/-/g, '');
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        id: userId,
        name: input.name,
        email: input.email,
        username: input.username,
        phone: input.phone,
        isSuperAdmin: input.isSuperAdmin,
        globalRoleId: globalRole?.id ?? null,
        isActive: true,
        mustChangePassword: input.mustChangePassword,
        accounts: { create: { accountId: userId, providerId: 'credential', password: await hashPassword(input.password) } },
        storeRoleAssignments: {
          create: storeRoles.map((entry) => ({ storeId: entry.storeId, roleId: entry.role.id })),
        },
      },
      select: { id: true, name: true },
    });
    await recordActivity(tx, actor, {
      module: 'users',
      action: 'USER_CREATED',
      entityType: 'User',
      entityId: user.id,
      entityRef: input.email,
      afterData: {
        name: input.name,
        globalRole: globalRole?.name ?? null,
        storeRoles: storeRoles.map((entry) => ({ storeId: entry.storeId, role: entry.role.name })),
        isSuperAdmin: input.isSuperAdmin,
      },
    });
    return user;
  });
  return created;
}

export async function updateUser(
  actor: SessionUser,
  input: {
    userId: string;
    name: string;
    phone: string | null;
    globalRoleId: string | null;
    storeRoles: StoreRoleInput[];
    isActive: boolean;
    isSuperAdmin: boolean;
  },
) {
  requireGlobalPermission(actor, 'users.manage');
  const current = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      name: true,
      email: true,
      isActive: true,
      isSuperAdmin: true,
      globalRoleId: true,
      storeRoleAssignments: { select: { storeId: true, roleId: true } },
    },
  });
  if (!current) throw new NotFoundError('User');

  if (input.isSuperAdmin !== current.isSuperAdmin && !actor.isSuperAdmin) {
    throw new ForbiddenError('Only a Super Administrator can grant or revoke Super Administrator access.');
  }

  // Self-lockout prevention: never deactivate yourself or drop your own
  // Super Administrator flag.
  if (current.id === actor.id && (!input.isActive || (current.isSuperAdmin && !input.isSuperAdmin))) {
    throw new DomainError('You cannot deactivate yourself or remove your own Super Administrator access.', 'SELF_LOCKOUT');
  }
  // Last active Super Administrator cannot be demoted or deactivated.
  if (current.isSuperAdmin && (!input.isActive || !input.isSuperAdmin)) {
    const remaining = await prisma.user.count({
      where: { id: { not: current.id }, isActive: true, isSuperAdmin: true },
    });
    if (remaining === 0) throw new DomainError('This is the last active Super Administrator.', 'LAST_ADMINISTRATOR');
  }

  const globalRole = input.globalRoleId ? await loadRoleOrThrow(input.globalRoleId, 'GLOBAL') : null;
  const rows = input.storeRoles.filter((row) => row.storeId && row.roleId);
  const storeIds = uniqueIds(rows.map((row) => row.storeId));
  if (storeIds.length !== rows.length) throw new ValidationError('A store can only appear once in the store role list.');

  const storeRoles = [] as Array<{ storeId: string; role: { id: string; name: string } }>;
  for (const row of rows) {
    const role = await loadRoleOrThrow(row.roleId, 'STORE');
    storeRoles.push({ storeId: row.storeId, role: { id: role.id, name: role.name } });
    await assertAssignmentGrantable(actor, role.id);
  }
  if (globalRole) await assertAssignmentGrantable(actor, globalRole.id);
  await validateAssignmentPrerequisites(globalRole?.id ?? null, storeRoles.map((entry) => entry.role.id));

  if (storeIds.length > 0) {
    // Deleted stores can never receive new assignments: the option list already
    // excludes them, and this re-check is the server-side authority.
    const found = await prisma.store.count({ where: { id: { in: storeIds }, isActive: true, deletedAt: null } });
    if (found !== storeIds.length) throw new ValidationError('One of the chosen stores no longer exists or is inactive.');
    if (!actor.isSuperAdmin) {
      const allowed = new Set(actor.storeRoles.map((role) => role.storeId));
      if (storeIds.some((id) => !allowed.has(id))) {
        throw new ValidationError('You cannot assign a store that you do not have access to yourself.');
      }
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: current.id },
      data: {
        name: input.name,
        phone: input.phone,
        isActive: input.isActive,
        isSuperAdmin: input.isSuperAdmin,
        globalRoleId: globalRole?.id ?? null,
      },
    });
    // Per-store roles are replaced as a set: every row is explicit.
    await tx.userStoreRole.deleteMany({ where: { userId: current.id } });
    if (storeRoles.length > 0) {
      await tx.userStoreRole.createMany({
        data: storeRoles.map((entry) => ({ userId: current.id, storeId: entry.storeId, roleId: entry.role.id })),
      });
    }
    await recordActivity(tx, actor, {
      module: 'users',
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: current.id,
      entityRef: current.email,
      beforeData: {
        globalRoleId: current.globalRoleId,
        isSuperAdmin: current.isSuperAdmin,
        isActive: current.isActive,
        storeRoles: current.storeRoleAssignments,
      },
      afterData: {
        globalRole: globalRole?.name ?? null,
        isSuperAdmin: input.isSuperAdmin,
        isActive: input.isActive,
        storeRoles: storeRoles.map((entry) => ({ storeId: entry.storeId, role: entry.role.name })),
      },
    });
  });
}

/**
 * Granting a role must not smuggle in permissions the actor cannot grant, and
 * the role's own prerequisites must be satisfied by the user's combined
 * effective permissions.
 */
async function assertAssignmentGrantable(actor: SessionUser, roleId: string): Promise<void> {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    select: { rolePermissions: { select: { permission: { select: { key: true, riskLevel: true } } } } },
  });
  const keys = role?.rolePermissions.map((entry) => entry.permission.key as PermissionKey) ?? [];
  assertGrantable(actor, keys);
}

async function validateAssignmentPrerequisites(globalRoleId: string | null, storeRoleIds: string[]): Promise<void> {
  const loadKeys = async (roleId: string | null): Promise<PermissionKey[]> => {
    if (!roleId) return [];
    const role = await prisma.role.findUnique({
      where: { id: roleId },
      select: { rolePermissions: { select: { permission: { select: { key: true } } } } },
    });
    return role?.rolePermissions.map((entry) => entry.permission.key as PermissionKey) ?? [];
  };
  const globalKeys = await loadKeys(globalRoleId);
  for (const roleId of storeRoleIds) {
    const storeKeys = await loadKeys(roleId);
    const problems = missingPrerequisites(storeKeys, globalKeys);
    if (problems.length > 0) {
      const first = problems[0];
      throw new ValidationError(
        `This assignment is missing required permissions for "${first.key}": ${first.missing.join(', ')}. Grant them in the Global Role or the Store Role.`,
        { storeRoles: [`"${first.key}" also needs ${first.missing.join(', ')}`] },
      );
    }
  }
}

export async function resetUserPassword(actor: SessionUser, input: { userId: string; password: string; mustChangePassword: boolean }) {
  requireGlobalPermission(actor, 'users.manage');
  const target = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true, isSuperAdmin: true } });
  if (!target) throw new NotFoundError('User');
  if (target.isSuperAdmin && !actor.isSuperAdmin) {
    throw new ForbiddenError('Only a Super Administrator can reset another Super Administrator’s password.');
  }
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

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

async function assertRoleEditableBy(actor: SessionUser, roleId: string): Promise<void> {
  // Roles attached to a Super Administrator are frozen for ordinary editors.
  const attached = await prisma.user.findFirst({
    where: { isSuperAdmin: true, OR: [{ globalRoleId: roleId }, { storeRoleAssignments: { some: { roleId } } }] },
    select: { id: true },
  });
  if (attached && !actor.isSuperAdmin) {
    throw new ForbiddenError('Only a Super Administrator can edit a role used by a Super Administrator.');
  }
}

export async function createRole(
  actor: SessionUser,
  input: { name: string; description: string | null; scope: PermissionScope; permissions: string[] },
) {
  requireGlobalPermission(actor, 'roles.manage');
  if (await prisma.role.findFirst({ where: { name: input.name } })) {
    throw new ConflictError('A role with that name already exists.', { name: 'Duplicate' });
  }
  const keys = sanitisePermissions(input.permissions, input.scope, actor);
  if (keys.length === 0) throw new ValidationError('A role needs at least one permission.', { permissions: ['Choose at least one'] });
  assertRolePrerequisites(input.scope, keys);
  const permissionIds = await ensurePermissions(keys);
  const role = await prisma.$transaction(async (tx) => {
    const created = await tx.role.create({
      data: {
        name: input.name,
        description: input.description,
        scope: input.scope,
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
      afterData: { scope: input.scope, permissions: keys.length },
    });
    return created;
  });
  return role;
}

export async function updateRole(
  actor: SessionUser,
  input: { roleId: string; name: string; description: string | null; scope: PermissionScope; permissions: string[]; expectedVersion: number },
) {
  requireGlobalPermission(actor, 'roles.manage');
  const role = await prisma.role.findUnique({
    where: { id: input.roleId },
    select: { id: true, name: true, scope: true, isSystem: true, version: true },
  });
  if (!role) throw new NotFoundError('Role');
  if (role.isSystem && !actor.isSuperAdmin) {
    throw new DomainError('This is a system role template and can only be changed by a Super Administrator.', 'SYSTEM_ROLE_LOCKED');
  }
  await assertRoleEditableBy(actor, role.id);
  if (role.version !== input.expectedVersion) throw new DomainError('This role was changed by someone else. Reload and try again.', 'VERSION_CONFLICT');
  if (input.scope !== role.scope) {
    throw new DomainError('A role’s scope cannot be changed after creation.', 'ROLE_SCOPE_IMMUTABLE');
  }
  const keys = sanitisePermissions(input.permissions, input.scope, actor);
  if (keys.length === 0) throw new ValidationError('A role needs at least one permission.', { permissions: ['Choose at least one'] });
  assertRolePrerequisites(input.scope, keys);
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

// ---------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------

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
  requireGlobalPermission(actor, 'employees.manage');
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
  requireGlobalPermission(actor, 'employees.manage');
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

/**
 * Permission catalogue rows are created on demand with their neutral metadata
 * (label, group, description, scope, risk). Dependencies live in source
 * control and are never written to the database.
 */
async function ensurePermissions(keys: PermissionKey[]): Promise<Map<PermissionKey, string>> {
  const ids = new Map<PermissionKey, string>();
  if (keys.length === 0) return ids;
  const definitions = PERMISSIONS.filter((definition) => keys.includes(definition.key));
  const rows = await Promise.all(
    definitions.map((definition) =>
      prisma.permission.upsert({
        where: { key: definition.key },
        update: {
          label: definition.label,
          group: definition.group,
          description: definition.description,
          scope: definition.scope,
          riskLevel: definition.riskLevel,
        },
        create: {
          key: definition.key,
          label: definition.label,
          group: definition.group,
          description: definition.description,
          scope: definition.scope,
          riskLevel: definition.riskLevel,
        },
        select: { id: true, key: true },
      }),
    ),
  );
  for (const row of rows) ids.set(row.key as PermissionKey, row.id);
  return ids;
}
