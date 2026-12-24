'use server';

import { cookies } from 'next/headers';
import { prisma } from '@/lib/db';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { requireUser } from '@/lib/auth/session';


/** Persists the header store switcher choice for subsequent page loads. */
export async function setActiveStoreAction(storeId: string): Promise<{ ok: boolean }> {
  const user = await requireUser();
  const cookieStore = await cookies();
  if (!storeId || storeId === 'all') {
    if (!user.isSuperAdmin) return { ok: false };
    cookieStore.delete('bms_store');
    return { ok: true };
  }
  if (!hasStoreAccess(user, storeId)) return { ok: false };
  // The access check above passes unconditionally for Super Administrators,
  // so the store itself is re-read here: a deleted (or deactivated) store can
  // never be selected, whatever the session role looks like.
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { isActive: true, deletedAt: true } });
  if (!store || !store.isActive || store.deletedAt) return { ok: false };
  cookieStore.set('bms_store', storeId, { path: '/', httpOnly: false, sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return { ok: true };
}
