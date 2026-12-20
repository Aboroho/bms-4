import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { SessionUser } from '@/lib/auth/session';

/** Visibility scope for a user: store-bound or permission-targeted alerts. */
export function notificationVisibilityWhere(user: Pick<SessionUser, 'isAdministrator' | 'storeIds' | 'permissions'>): Prisma.NotificationWhereInput {
  if (user.isAdministrator) return {};
  return {
    AND: [
      { OR: [{ storeId: null }, { storeId: { in: user.storeIds } }] },
      { OR: [{ requiredPermission: null }, { requiredPermission: { in: [...user.permissions] } }] },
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
