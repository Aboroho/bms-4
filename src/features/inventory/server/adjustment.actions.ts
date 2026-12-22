'use server';

import { revalidatePath } from 'next/cache';


import { approveAdjustmentSchema, createAdjustmentSchema, deleteAdjustmentDraftSchema, postAdjustmentSchema, reverseAdjustmentSchema, updateAdjustmentDraftSchema } from '@/features/inventory/schemas/inventory.schema';
import { approveAdjustment, createAdjustment, deleteAdjustmentDraft, postAdjustment, reverseAdjustment, updateAdjustmentDraft } from '@/features/inventory/application/commands/adjustments';
import { storeAction } from '@/lib/action-guard';
import { can } from '@/lib/auth/authorize';
import { requireStoreAccess } from '@/lib/auth/session';

export const createAdjustmentAction = storeAction({ permissions: ['inventory.adjust'], schema: createAdjustmentSchema, module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);

export const postAdjustmentAction = storeAction({ permissions: ['inventory.adjust'], schema: postAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_POST', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await postAdjustment(user, input.adjustmentId);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);

/**
 * Approval (policy §5.4): a second person posts the draft someone else wrote,
 * and the document records who approved it.
 */
export const approveAdjustmentAction = storeAction({ permissions: ['inventory.adjust.approve'], schema: approveAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_APPROVE', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await approveAdjustment(user, input.adjustmentId);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return { id: input.adjustmentId };
  },
);

export const reverseAdjustmentAction = storeAction({ permissions: ['inventory.adjust.reverse'], schema: reverseAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_REVERSE', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    const result = await reverseAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);

/** Saves changes to a draft adjustment (policy §5.4). Nothing moves until it posts. */
export const updateAdjustmentDraftAction = storeAction({ permissions: ['inventory.adjust'], schema: updateAdjustmentDraftSchema, module: 'inventory', action: 'ADJUSTMENT_DRAFT_EDIT', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await updateAdjustmentDraft(user, input);
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);

/** Deletes a draft adjustment (policy §5.4). Posted documents can only be reversed. */
export const deleteAdjustmentDraftAction = storeAction({ permissions: ['inventory.adjust'], schema: deleteAdjustmentDraftSchema, module: 'inventory', action: 'ADJUSTMENT_DRAFT_DELETE', entityType: 'InventoryAdjustment' },
  async ({ input, user }) => {
    await deleteAdjustmentDraft(user, input.adjustmentId);
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);
