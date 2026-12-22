'use server';

import { revalidatePath } from 'next/cache';


import { createTransferSchema, reverseTransferSchema } from '@/features/inventory/schemas/transfer.schema';
import { createTransfer, reverseTransfer } from '@/features/inventory/application/commands/transfers';
import { storeAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';

const paths = (id?: string) => {
  revalidatePath('/transfers');
  revalidatePath('/inventory');
  if (id) revalidatePath(`/transfers/${id}`);
};

export const createTransferAction = storeAction({ permissions: ['transfers.create'], schema: createTransferSchema, module: 'transfers', action: 'POST', entityType: 'Transfer' },
  async ({ input, user }) => {
    await requireStoreAccess(input.fromStoreId, user);
    await requireStoreAccess(input.toStoreId, user);
    const result = await createTransfer(user, input);
    paths(result.id);
    return result;
  },
);

export const reverseTransferAction = storeAction({ permissions: ['transfers.reverse'], schema: reverseTransferSchema, module: 'transfers', action: 'REVERSE', entityType: 'Transfer' },
  async ({ input, user }) => {
    const result = await reverseTransfer(user, input);
    paths(input.transferId);
    return result;
  },
);
