'use server';

import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { createTransferSchema } from '@/features/inventory/transfer-schemas';
import { createTransfer, reverseTransfer } from '@/features/inventory/transfer-service';

/**
 * Transfer actions. Creating a transfer is the only way to move stock between
 * stores and it applies immediately in one transaction; the only correction is a
 * reversal, which writes compensating movements and keeps both documents.
 */

function revalidateTransfers() {
  revalidatePath('/transfers');
  revalidatePath('/inventory');
}

export async function createTransferAction(input: unknown): Promise<ActionResult<{ id: string; code: string }>> {
  try {
    const user = await requirePermission('inventory.transfer.create');
    const payload = createTransferSchema.parse(input);
    const result = await createTransfer(user, payload);
    revalidateTransfers();
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function reverseTransferAction(input: { transferId: string; reason: string }): Promise<ActionResult<null>> {
  try {
    const user = await requirePermission('inventory.transfer.reverse');
    await reverseTransfer(user, { transferId: input.transferId, reason: input.reason });
    revalidateTransfers();
    return ok(null);
  } catch (error) {
    return toActionResult(error);
  }
}
