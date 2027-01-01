'use server';

import { revalidatePath } from 'next/cache';


import {
  cancelPurchaseSchema,
  completePurchaseSchema,
  confirmPurchaseReceiptSchema,
  correctReceiptSchema,
  deletePurchaseReceiptSchema,
  editPurchaseReceiptSchema,
  extraReceivedSchema,
  purchaseEditSchema,
  purchaseFormEditSchema,
  purchaseHeaderSchema,
  purchaseSchema,
  receivePurchaseSchema,
} from '@/features/purchases/schemas/purchases.schema';
import { cancelPurchase, completePurchase } from '@/features/purchases/application/commands/complete-purchase';
import { correctPurchaseReceipt, deletePurchaseReceipt, editPurchaseReceipt, recordExtraReceived } from '@/features/purchases/application/commands/receipt-corrections';
import { createPurchase } from '@/features/purchases/application/commands/create-purchase';
import { editPurchase, updatePurchase, updatePurchaseEdit } from '@/features/purchases/application/commands/update-purchase';
import { confirmPurchaseReceipt, receivePurchase } from '@/features/purchases/application/commands/receive-purchase';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { prisma } from '@/lib/db';

/** The store that owns the purchase addressed by the payload, resolved server-side. */
async function purchaseStoreFromInput(input: { purchaseId?: unknown }): Promise<string | null> {
  if (typeof input?.purchaseId !== 'string' || !input.purchaseId) return null;
  const purchase = await prisma.purchase.findUnique({ where: { id: input.purchaseId }, select: { storeId: true } });
  return purchase?.storeId ?? null;
}

export const createPurchaseAction = storeAction({ permissions: ['purchases.create'], schema: purchaseSchema, module: 'purchases', action: 'CREATE', entityType: 'Purchase', targetStoreFromInput: (input) => input.storeId },
  async ({ input, user }) => {
    const result = await createPurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath('/inventory');
    return result;
  },
);

export const updatePurchaseAction = resourceStoreAction({ permissions: ['purchases.edit'], schema: purchaseHeaderSchema, module: 'purchases', action: 'UPDATE', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    await updatePurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    return { id: input.purchaseId };
  },
);

/** Stage 1: saving a receipt creates a DRAFT — no stock moves until confirmation. */
export const receivePurchaseAction = resourceStoreAction({ permissions: ['purchases.receive'], schema: receivePurchaseSchema, module: 'purchases', action: 'RECEIVE', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await receivePurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/**
 * Completing a purchase records every remaining pending unit as Lost in air.
 * It is the only way a purchase becomes Complete (policy §3.5).
 */
export const completePurchaseAction = resourceStoreAction({ permissions: ['purchases.complete'], schema: completePurchaseSchema, module: 'purchases', action: 'COMPLETE', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await completePurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    return result;
  },
);

/**
 * Extra received (policy §3.3.2): quantity beyond the order, corrected freely
 * once the whole order has arrived.
 */
export const recordExtraReceivedAction = resourceStoreAction({ permissions: ['purchases.extra_received'], schema: extraReceivedSchema, module: 'purchases', action: 'EXTRA_RECEIVED', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await recordExtraReceived(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/**
 * Cancelling (policy §3.7) reverses every movement the purchase wrote and keeps
 * the document. It is refused when the stock has already left Available.
 */
export const cancelPurchaseAction = resourceStoreAction({ permissions: ['purchases.cancel'], schema: cancelPurchaseSchema, module: 'purchases', action: 'CANCEL', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await cancelPurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/** Ordered-quantity edit (policy §3.7); the store and variants stay fixed. */
export const editPurchaseAction = resourceStoreAction({ permissions: ['purchases.edit'], schema: purchaseEditSchema, module: 'purchases', action: 'EDIT_LINES', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    await editPurchase(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return { id: input.purchaseId };
  },
);

/** The edit form's one save: header fields and ordered quantities in one transaction. */
export const savePurchaseEditAction = resourceStoreAction({ permissions: ['purchases.edit'], schema: purchaseFormEditSchema, module: 'purchases', action: 'EDIT', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    await updatePurchaseEdit(
      user,
      { purchaseId: input.purchaseId, expectedVersion: input.expectedVersion, ...input.header },
      { purchaseId: input.purchaseId, expectedVersion: input.expectedVersion, lines: input.lines },
    );
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return { id: input.purchaseId };
  },
);

/**
 * Receipt correction (policy §3.5): quantity recorded as received went back to
 * the vendor, so it returns Available → In air and is pending again.
 */
export const correctReceiptAction = resourceStoreAction({ permissions: ['purchases.receive'], schema: correctReceiptSchema, module: 'purchases', action: 'RECEIPT_CORRECT', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await correctPurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/** Item edits of a DRAFT receipt: no ledger effect; a confirmed receipt is refused. */
export const editPurchaseReceiptAction = resourceStoreAction({ permissions: ['purchases.receive'], schema: editPurchaseReceiptSchema, module: 'purchases', action: 'RECEIPT_ITEMS_EDIT', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await editPurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/**
 * Stage 2: confirming a draft receipt posts its inventory movements and
 * received quantities atomically, then the receipt is immutable.
 */
export const confirmPurchaseReceiptAction = resourceStoreAction({ permissions: ['purchases.receive'], schema: confirmPurchaseReceiptSchema, module: 'purchases', action: 'RECEIPT_CONFIRM', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await confirmPurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/** Soft-deletes a DRAFT receipt; a draft never moved stock, so nothing is reversed. */
export const deletePurchaseReceiptAction = resourceStoreAction({ permissions: ['purchases.receive'], schema: deletePurchaseReceiptSchema, module: 'purchases', action: 'RECEIPT_DELETE', entityType: 'Purchase', resourceStoreFromInput: purchaseStoreFromInput },
  async ({ input, user }) => {
    const result = await deletePurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);
