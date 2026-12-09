'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import { cancelTransferSchema, createTransferSchema, receiveTransferSchema, sendTransferSchema } from '@/features/inventory/transfer-schemas';
import { cancelTransfer, createTransfer, receiveTransfer, sendTransfer } from '@/features/inventory/transfers';

const paths = (id?: string) => {
  revalidatePath('/transfers');
  revalidatePath('/inventory');
  if (id) revalidatePath(`/transfers/${id}`);
};

export const createTransferAction = guardedAction(
  { permissions: ['transfers.create'], schema: createTransferSchema, module: 'transfers', action: 'CREATE', entityType: 'Transfer' },
  async ({ input, user }) => {
    await requireStoreAccess(input.fromStoreId, user);
    const result = await createTransfer(user, input);
    paths(result.id);
    return result;
  },
);

export const sendTransferAction = guardedAction(
  { permissions: ['transfers.create'], schema: sendTransferSchema, module: 'transfers', action: 'SEND', entityType: 'Transfer' },
  async ({ input, user }) => {
    await sendTransfer(user, input);
    paths(input.transferId);
    return { id: input.transferId };
  },
);

export const receiveTransferAction = guardedAction(
  { permissions: ['transfers.receive'], schema: receiveTransferSchema, module: 'transfers', action: 'RECEIVE', entityType: 'Transfer' },
  async ({ input, user }) => {
    await receiveTransfer(user, input);
    paths(input.transferId);
    return { id: input.transferId };
  },
);

export const cancelTransferAction = guardedAction(
  { permissions: ['transfers.create'], schema: cancelTransferSchema, module: 'transfers', action: 'CANCEL', entityType: 'Transfer' },
  async ({ input, user }) => {
    await cancelTransfer(user, input);
    paths(input.transferId);
    return { id: input.transferId };
  },
);
