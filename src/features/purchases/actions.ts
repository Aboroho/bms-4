'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import {
  cancelPurchaseActionSchema,
  purchaseHeaderSchema,
  purchaseSchema,
  receivePurchaseSchema,
} from '@/features/purchases/schemas';
import { cancelPurchase, createPurchase, receivePurchase, updatePurchase } from '@/features/purchases/service';

export const createPurchaseAction = guardedAction(
  { permissions: ['purchases.create'], schema: purchaseSchema, module: 'purchases', action: 'CREATE', entityType: 'Purchase' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createPurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath('/inventory');
    return result;
  },
);

export const updatePurchaseAction = guardedAction(
  { permissions: ['purchases.edit'], schema: purchaseHeaderSchema, module: 'purchases', action: 'UPDATE', entityType: 'Purchase' },
  async ({ input, user }) => {
    await updatePurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    return { id: input.purchaseId };
  },
);

export const receivePurchaseAction = guardedAction(
  { permissions: ['purchases.receive'], schema: receivePurchaseSchema, module: 'purchases', action: 'RECEIVE', entityType: 'Purchase' },
  async ({ input, user }) => {
    const canOverReceive = user.isAdministrator || user.permissions.has('purchases.receive_over');
    const result = await receivePurchase(canOverReceive, user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

export const cancelPurchaseAction = guardedAction(
  { permissions: ['purchases.cancel'], schema: cancelPurchaseActionSchema, module: 'purchases', action: 'CANCEL', entityType: 'Purchase' },
  async ({ input, user }) => {
    await cancelPurchase(user, input.purchaseId, input.reason);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    return { id: input.purchaseId };
  },
);
