import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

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
      isSuperAdmin: true,
      mustChangePassword: true,
      lastLoginAt: true,
      createdAt: true,
      globalRole: { select: { id: true, name: true } },
      storeRoleAssignments: {
        orderBy: { storeId: 'asc' },
        select: { storeId: true, role: { select: { id: true, name: true } }, store: { select: { id: true, name: true } } },
      },
      employee: { select: { id: true } },
    },
  });
  return users;
}

export async function listRoles() {
  const roles = await prisma.role.findMany({
    orderBy: [{ scope: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      scope: true,
      isSystem: true,
      version: true,
      _count: { select: { globalUsers: true, storeAssignments: true } },
      // Direct administrator selections only. The effective set is derived from
      // the catalogue wherever it is needed, never stored or shipped twice.
      rolePermissions: { select: { permission: { select: { key: true, riskLevel: true, scope: true } } } },
      dependencyChoices: { select: { permissionKey: true, chosenKey: true }, orderBy: { permissionKey: 'asc' } },
    },
  });
  return roles.map((role) => ({
    ...role,
    userCount: role._count.globalUsers + role._count.storeAssignments,
    rolePermissions: role.rolePermissions.map(({ permission }) => ({
      permission: { key: permission.key, riskLevel: permission.riskLevel, scope: permission.scope },
    })),
    dependencyChoices: role.dependencyChoices.map((choice) => ({ permissionKey: choice.permissionKey, chosenKey: choice.chosenKey })),
  }));
}

export async function listStores() {
  // Store options for user assignment: deleted stores can never receive new
  // assignments, so they are excluded here (and rejected again on save).
  return prisma.store.findMany({ where: { isActive: true, deletedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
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

export type ActivityLogFilters = {
  module?: string;
  overridesOnly?: boolean;
  q?: string;
  page: number;
  pageSize: number;
};

/** Paginated administration activity log with optional module/search scoping. */
export async function listActivityLogPage(filters: ActivityLogFilters) {
  const conditions: Prisma.ActivityLogWhereInput[] = [];
  if (filters.module) conditions.push({ module: filters.module });
  if (filters.overridesOnly) conditions.push({ OR: [{ action: { contains: 'OVERRIDE', mode: 'insensitive' } }, { reason: { not: null } }] });
  if (filters.q) {
    conditions.push({
      OR: [
        { actorName: { contains: filters.q, mode: 'insensitive' } },
        { entityRef: { contains: filters.q, mode: 'insensitive' } },
        { action: { contains: filters.q, mode: 'insensitive' } },
        { entityId: { contains: filters.q, mode: 'insensitive' } },
      ],
    });
  }
  const where: Prisma.ActivityLogWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      skip: (filters.page - 1) * filters.pageSize,
      take: filters.pageSize,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        actorName: true,
        isSystem: true,
        module: true,
        action: true,
        entityType: true,
        entityId: true,
        entityRef: true,
        reason: true,
        beforeData: true,
        afterData: true,
        createdAt: true,
      },
    }),
    prisma.activityLog.count({ where }),
  ]);
  return { rows, total };
}
