import 'server-only';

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
};

export async function raiseNotification(input: NotificationInput): Promise<void> {
  const existing = await prisma.notification.findFirst({
    where: { code: input.code, entityId: input.entityId ?? null, isResolved: false },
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
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      link: input.link ?? null,
    },
  });
}

export async function raiseNotificationTx(tx: Tx, input: NotificationInput): Promise<void> {
  const existing = await tx.notification.findFirst({
    where: { code: input.code, entityId: input.entityId ?? null, isResolved: false },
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

export async function listNotifications(userStoreIds: string[] | null, limit = 20) {
  return prisma.notification.findMany({
    where: {
      isResolved: false,
      ...(userStoreIds ? { OR: [{ storeId: null }, { storeId: { in: userStoreIds } }] } : {}),
    },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
    take: limit,
  });
}

export async function unreadNotificationCount(userStoreIds: string[] | null): Promise<number> {
  return prisma.notification.count({
    where: {
      isRead: false,
      isResolved: false,
      ...(userStoreIds ? { OR: [{ storeId: null }, { storeId: { in: userStoreIds } }] } : {}),
    },
  });
}
