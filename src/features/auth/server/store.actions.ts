'use server';

import { cookies } from 'next/headers';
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
  cookieStore.set('bms_store', storeId, { path: '/', httpOnly: false, sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  return { ok: true };
}
