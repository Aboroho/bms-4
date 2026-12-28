'use server';

import { revalidatePath } from 'next/cache';

import { createTransferSchema, reverseTransferSchema } from '@/features/inventory/schemas/transfer.schema';
import { createTransfer, reverseTransfer } from '@/features/inventory/application/commands/transfers';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

const paths = (id?: string) => {
  revalidatePath('/transfers');
  revalidatePath('/inventory');
  if (id) revalidatePath(`/transfers/${id}`);
};

/** Both endpoint stores of the transfer addressed by the payload, resolved server-side. */
async function transferStoresFromInput(input: { transferId?: unknown }): Promise<string[] | null> {
  if (typeof input?.transferId !== 'string' || !input.transferId) return null;
  const transfer = await prisma.transfer.findUnique({
    where: { id: input.transferId },
    select: { fromStoreId: true, toStoreId: true },
  });
  return transfer ? [transfer.fromStoreId, transfer.toStoreId] : null;
}

/*
 * Creating a transfer requires `transfers.create` in BOTH endpoint stores —
 * never merely in the globally selected store, and never by membership alone.
 */
export const createTransferAction = storeAction({ permissions: ['transfers.create'], schema: createTransferSchema, module: 'transfers', action: 'POST', entityType: 'Transfer', targetStoresFromInput: (input) => [input.fromStoreId, input.toStoreId] },
  async ({ input, user }) => {
    const result = await createTransfer(user, input);
    paths(result.id);
    return result;
  },
);

/* Reversing likewise requires `transfers.reverse` in both original stores. */
export const reverseTransferAction = resourceStoreAction({ permissions: ['transfers.reverse'], schema: reverseTransferSchema, module: 'transfers', action: 'REVERSE', entityType: 'Transfer', resourceStoreFromInput: transferStoresFromInput },
  async ({ input, user }) => {
    const result = await reverseTransfer(user, input);
    paths(input.transferId);
    return result;
  },
);
