'use server';

import { revalidatePath } from 'next/cache';

import { approveAdjustmentSchema, createAdjustmentSchema, deleteAdjustmentDraftSchema, postAdjustmentSchema, reverseAdjustmentSchema, updateAdjustmentDraftSchema } from '@/features/inventory/schemas/inventory.schema';
import { approveAdjustment, createAdjustment, deleteAdjustmentDraft, postAdjustment, reverseAdjustment, updateAdjustmentDraft } from '@/features/inventory/application/commands/adjustments';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

/** The store that owns the adjustment addressed by the payload, resolved server-side. */
async function adjustmentStoreFromInput(input: { adjustmentId?: unknown }): Promise<string | null> {
  if (typeof input?.adjustmentId !== 'string' || !input.adjustmentId) return null;
  const adjustment = await prisma.inventoryAdjustment.findUnique({ where: { id: input.adjustmentId }, select: { storeId: true } });
  return adjustment?.storeId ?? null;
}

export const createAdjustmentAction = storeAction({ permissions: ['inventory.adjust'], schema: createAdjustmentSchema, module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);

export const postAdjustmentAction = resourceStoreAction({ permissions: ['inventory.adjust'], schema: postAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_POST', entityType: 'InventoryAdjustment', resourceStoreFromInput: adjustmentStoreFromInput },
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
export const approveAdjustmentAction = resourceStoreAction({ permissions: ['inventory.adjust.approve'], schema: approveAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_APPROVE', entityType: 'InventoryAdjustment', resourceStoreFromInput: adjustmentStoreFromInput },
  async ({ input, user }) => {
    await approveAdjustment(user, input.adjustmentId);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return { id: input.adjustmentId };
  },
);

export const reverseAdjustmentAction = resourceStoreAction({ permissions: ['inventory.adjust.reverse'], schema: reverseAdjustmentSchema, module: 'inventory', action: 'ADJUSTMENT_REVERSE', entityType: 'InventoryAdjustment', resourceStoreFromInput: adjustmentStoreFromInput },
  async ({ input, user }) => {
    const result = await reverseAdjustment(user, input);
    revalidatePath('/inventory');
    revalidatePath('/inventory/adjustments');
    revalidatePath('/overview');
    return result;
  },
);

/** Saves changes to a draft adjustment (policy §5.4). Nothing moves until it posts. */
export const updateAdjustmentDraftAction = resourceStoreAction({ permissions: ['inventory.adjust'], schema: updateAdjustmentDraftSchema, module: 'inventory', action: 'ADJUSTMENT_DRAFT_EDIT', entityType: 'InventoryAdjustment', resourceStoreFromInput: adjustmentStoreFromInput },
  async ({ input, user }) => {
    await updateAdjustmentDraft(user, input);
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);

/** Deletes a draft adjustment (policy §5.4). Posted documents can only be reversed. */
export const deleteAdjustmentDraftAction = resourceStoreAction({ permissions: ['inventory.adjust'], schema: deleteAdjustmentDraftSchema, module: 'inventory', action: 'ADJUSTMENT_DRAFT_DELETE', entityType: 'InventoryAdjustment', resourceStoreFromInput: adjustmentStoreFromInput },
  async ({ input, user }) => {
    await deleteAdjustmentDraft(user, input.adjustmentId);
    revalidatePath('/inventory/adjustments');
    return { id: input.adjustmentId };
  },
);
