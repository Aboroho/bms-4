import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';

import { notificationVisibilityWhere } from '../queries';
import type { SessionUser } from '@/lib/auth/session';

const notificationIdSchema = z.string().min(1);

/**
 * Marks one notification as read. Idempotent, and silently ignores ids outside
 * the caller's visibility scope (a probe must not confirm or deny existence).
 */
export async function markNotificationRead(user: SessionUser, id: unknown): Promise<void> {
  const notificationId = notificationIdSchema.parse(id);
  const notification = await prisma.notification.findFirst({
    where: { id: notificationId, ...notificationVisibilityWhere(user) },
    select: { id: true },
  });
  if (!notification) return; // out of scope or permission-targeted elsewhere
  await prisma.notification.update({ where: { id: notificationId }, data: { isRead: true, readAt: new Date() } });
}

/** Marks every visible unresolved notification as read; returns how many changed. */
export async function markAllNotificationsRead(user: SessionUser): Promise<{ count: number }> {
  const result = await prisma.notification.updateMany({
    where: { isRead: false, isResolved: false, ...notificationVisibilityWhere(user) },
    data: { isRead: true, readAt: new Date() },
  });
  return { count: result.count };
}
