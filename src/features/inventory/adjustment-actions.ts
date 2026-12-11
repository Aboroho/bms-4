'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import { createAdjustmentSchema } from '@/features/inventory/schemas';
import { createAdjustment } from '@/features/inventory/adjustments';

export const createAdjustmentAction = guardedAction(
  { permissions: ['inventory.adjust'], schema: createAdjustmentSchema, module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const canOverride = user.isAdministrator || user.permissions.has('inventory.override');
    const result = await createAdjustment(user, {
      ...input,
      allowNegative: input.allowNegative && canOverride && input.direction === -1,
    });
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);
