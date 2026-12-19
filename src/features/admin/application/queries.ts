import 'server-only';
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
