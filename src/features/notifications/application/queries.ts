import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assignedStoreIds } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Visibility scope for a user: store-bound or permission-targeted alerts.
 * A permission-targeted alert is visible when the user holds that permission
 * anywhere — the Global Role or any Store Role.
 */
export function notificationVisibilityWhere(user: SessionUser): Prisma.NotificationWhereInput {
  if (user.isSuperAdmin) return {};
  const keys = [...new Set([...user.globalPermissions, ...user.storeRoles.flatMap((role) => [...role.permissions])])];
  return {
    AND: [
      { OR: [{ storeId: null }, { storeId: { in: assignedStoreIds(user) } }] },
      { OR: [{ requiredPermission: null }, { requiredPermission: { in: keys } }] },
    ],
  };
}

/** Unresolved alerts newest-severity-first; used by the API v1 notifications query. */
export async function listNotifications(user: SessionUser, limit = 20) {
  return prisma.notification.findMany({
    where: { isResolved: false, ...notificationVisibilityWhere(user) },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    take: limit,
  });
}

/** Open (unresolved) alert count — the dashboard badge number. */
export async function unresolvedNotificationCount(user: SessionUser): Promise<number> {
  return prisma.notification.count({
    where: { isResolved: false, ...notificationVisibilityWhere(user) },
  });
}

/** Unread and unresolved alerts for the notifications screen. */
export async function listNotificationsPage(user: SessionUser) {
  return prisma.notification.findMany({
    where: { isResolved: false, ...notificationVisibilityWhere(user) },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    take: 100,
    select: { id: true, title: true, body: true, severity: true, link: true, code: true, createdAt: true, isRead: true },
  });
}

/** Count of alerts the user has not marked read yet. */
export async function unreadNotificationCount(user: SessionUser): Promise<number> {
  return prisma.notification.count({
    where: { isRead: false, isResolved: false, ...notificationVisibilityWhere(user) },
  });
}
