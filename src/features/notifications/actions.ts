'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/auth/session';
import { toActionResult, ok, type ActionResult } from '@/lib/errors';

/** Marks one notification as read (idempotent). */
export async function markNotificationReadAction(id: unknown): Promise<ActionResult<undefined>> {
  try {
    const notificationId = z.string().min(1).parse(id);
    const user = await requireUser();
    const notification = await prisma.notification.findUnique({ where: { id: notificationId }, select: { id: true, storeId: true } });
    if (!notification) return ok(undefined);
    if (!user.isAdministrator && notification.storeId && !user.storeIds.includes(notification.storeId)) {
      return ok(undefined); // out of scope — nothing to acknowledge
    }
    await prisma.notification.update({ where: { id: notificationId }, data: { isRead: true, readAt: new Date() } });
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

/** Marks every visible unresolved notification as read. */
export async function markAllNotificationsReadAction(): Promise<ActionResult<{ count: number }>> {
  try {
    const user = await requireUser();
    const result = await prisma.notification.updateMany({
      where: {
        isRead: false,
        ...(user.isAdministrator ? {} : { OR: [{ storeId: null }, { storeId: { in: user.storeIds } }] }),
      },
      data: { isRead: true, readAt: new Date() },
    });
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return ok({ count: result.count });
  } catch (error) {
    return toActionResult(error);
  }
}
