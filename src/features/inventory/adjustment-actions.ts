'use server';

import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { createAdjustmentSchema } from '@/features/inventory/schemas';
import {
  createAdjustment,
  postAdjustment,
  reverseAdjustment,
} from '@/features/inventory/adjustment-service';

/**
 * Adjustment actions.
 *
 * Every entry point validates with the same schema the API uses. Creating an
 * adjustment keeps it a draft; posting writes the ledger. Reversal is the only
 * correction for a posted document.
 */

function revalidateAdjustments() {
  revalidatePath('/inventory');
  revalidatePath('/inventory/adjustments');
}

export async function createAdjustmentAction(input: unknown): Promise<ActionResult<{ id: string; code: string }>> {
  try {
    const user = await requirePermission('inventory.adjust.create');
    const payload = createAdjustmentSchema.parse(input);
    const result = await createAdjustment(user, payload);
    revalidateAdjustments();
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function postAdjustmentAction(input: { adjustmentId: string; reason?: string }): Promise<ActionResult<null>> {
  try {
    const user = await requirePermission('inventory.adjust.post');
    await postAdjustment(user, input);
    revalidateAdjustments();
    return ok(null);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function reverseAdjustmentAction(input: { adjustmentId: string; reason: string }): Promise<ActionResult<{ replacementId: string | null }>> {
  try {
    const user = await requirePermission('inventory.adjust.reverse');
    const result = await reverseAdjustment(user, input);
    revalidateAdjustments();
    return ok({ replacementId: result?.replacementId ?? null });
  } catch (error) {
    return toActionResult(error);
  }
}
