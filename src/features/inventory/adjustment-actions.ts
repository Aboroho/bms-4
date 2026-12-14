'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import { createAdjustmentSchema, postAdjustmentSchema, reverseAdjustmentSchema } from '@/features/inventory/schemas';
import { createAdjustment, postAdjustment, reverseAdjustment } from '@/features/inventory/adjustments';

export const createAdjustmentAction = guardedAction(
  { permissions: ['inventory.adjust'], schema: createAdjustmentSchema, module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);

export const postAdjustmentAction = guardedAction(
  { permissions: ['inventory.adjust'], schema: postAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_POST', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await postAdjustment(user, input.adjustmentId);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);

export const reverseAdjustmentAction = guardedAction(
  { permissions: ['inventory.override'], schema: reverseAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_REVERSE', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    const result = await reverseAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);
