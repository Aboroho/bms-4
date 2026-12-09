'use server';

import { cookies } from 'next/headers';
import { requireUser, canAccessStore } from '@/lib/auth/session';

/** Persists the header store switcher choice for subsequent page loads. */
export async function setActiveStoreAction(storeId: string): Promise<{ ok: boolean }> {
  const user = await requireUser();
  const cookieStore = await cookies();
  if (!storeId || storeId === 'all') {
    if (!user.isAdministrator) return { ok: false };
    cookieStore.delete('bms_store');
    return { ok: true };
  }
  if (!canAccessStore(user, storeId)) return { ok: false };
  cookieStore.set('bms_store', storeId, { path: '/', httpOnly: false, sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return { ok: true };
}
