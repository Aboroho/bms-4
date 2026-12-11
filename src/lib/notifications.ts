import 'server-only';

import type { Prisma } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import type { Tx } from '@/lib/db';
import { prisma } from '@/lib/db';

/**
 * Persistent, condition-driven notifications.
 *
 * Alerts are deduplicated by (code, entityId) while unresolved, and are resolved
 * only when the underlying condition is fixed — resolving a warning never hides
 * an unresolved condition on the next refresh.
 */
export type NotificationInput = {
  code: string;
  title: string;
  body?: string | null;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL';
  storeId?: string | null;
  orderId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  link?: string | null;
  /** Limits visibility to users holding this permission; null is a store-scoped broadcast. */
  requiredPermission?: string | null;
};

export async function raiseNotification(input: NotificationInput): Promise<void> {
  const existing = await prisma.notification.findFirst({
    where: {
      code: input.code,
      entityId: input.entityId ?? null,
      requiredPermission: input.requiredPermission ?? null,
      isResolved: false,
    },
    select: { id: true },
  });
  if (existing) {
    await prisma.notification.update({
      where: { id: existing.id },
      data: { title: input.title, body: input.body ?? null, severity: input.severity ?? 'WARNING', link: input.link ?? null },
    });
    return;
  }
  await prisma.notification.create({
    data: {
      code: input.code,
      title: input.title,
      body: input.body ?? null,
      severity: input.severity ?? 'WARNING',
      storeId: input.storeId ?? null,
      orderId: input.orderId ?? null,
      requiredPermission: input.requiredPermission ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      link: input.link ?? null,
    },
  });
}

export async function raiseNotificationTx(tx: Tx, input: NotificationInput): Promise<void> {
  const existing = await tx.notification.findFirst({
    where: {
      code: input.code,
      entityId: input.entityId ?? null,
      requiredPermission: input.requiredPermission ?? null,
      isResolved: false,
    },
    select: { id: true },
  });
  if (existing) {
    await tx.notification.update({
      where: { id: existing.id },
      data: { title: input.title, body: input.body ?? null, severity: input.severity ?? 'WARNING', link: input.link ?? null },
    });
    return;
  }
  await tx.notification.create({
    data: {
      code: input.code,
      title: input.title,
      body: input.body ?? null,
      severity: input.severity ?? 'WARNING',
      storeId: input.storeId ?? null,
      orderId: input.orderId ?? null,
      requiredPermission: input.requiredPermission ?? null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      link: input.link ?? null,
    },
  });
}

export async function resolveNotification(code: string, entityId: string | null): Promise<void> {
  await prisma.notification.updateMany({
    where: { code, entityId: entityId ?? null, isResolved: false },
    data: { isResolved: true, resolvedAt: new Date() },
  });
}

export async function resolveNotificationTx(tx: Tx, code: string, entityId: string | null): Promise<void> {
  await tx.notification.updateMany({
    where: { code, entityId: entityId ?? null, isResolved: false },
    data: { isResolved: true, resolvedAt: new Date() },
  });
}

export function notificationVisibilityWhere(user: Pick<SessionUser, 'isAdministrator' | 'storeIds' | 'permissions'>): Prisma.NotificationWhereInput {
  if (user.isAdministrator) return {};
  return {
    AND: [
      { OR: [{ storeId: null }, { storeId: { in: user.storeIds } }] },
      { OR: [{ requiredPermission: null }, { requiredPermission: { in: [...user.permissions] } }] },
    ],
  };
}

export async function listNotifications(user: SessionUser, limit = 20) {
  return prisma.notification.findMany({
    where: { isResolved: false, ...notificationVisibilityWhere(user) },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    take: limit,
  });
}

export async function unreadNotificationCount(user: SessionUser): Promise<number> {
  return prisma.notification.count({
    where: { isRead: false, isResolved: false, ...notificationVisibilityWhere(user) },
  });
}
