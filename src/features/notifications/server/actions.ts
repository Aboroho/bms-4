'use server';

import { revalidatePath } from 'next/cache';

import { toActionResult, ok, type ActionResult } from '@/lib/errors';
import { markNotificationRead, markAllNotificationsRead } from '@/features/notifications/application/commands/mark-read';
import { requireUser } from '@/lib/auth/session';

/** Marks one notification as read (idempotent). */
export async function markNotificationReadAction(id: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await requireUser();
    await markNotificationRead(user, id);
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
    const result = await markAllNotificationsRead(user);
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}
