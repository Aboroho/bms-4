'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import {
  cancelPurchaseSchema,
  completePurchaseSchema,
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
import { receivePurchase } from '@/features/purchases/application/commands/receive-purchase';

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
export const completePurchaseAction = guardedAction(
  { permissions: ['purchases.complete'], schema: completePurchaseSchema, module: 'purchases', action: 'COMPLETE', entityType: 'Purchase' },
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
export const recordExtraReceivedAction = guardedAction(
  { permissions: ['purchases.extra_received'], schema: extraReceivedSchema, module: 'purchases', action: 'EXTRA_RECEIVED', entityType: 'Purchase' },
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
export const cancelPurchaseAction = guardedAction(
  { permissions: ['purchases.cancel'], schema: cancelPurchaseSchema, module: 'purchases', action: 'CANCEL', entityType: 'Purchase' },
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
export const editPurchaseAction = guardedAction(
  { permissions: ['purchases.edit'], schema: purchaseEditSchema, module: 'purchases', action: 'EDIT_LINES', entityType: 'Purchase' },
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
export const savePurchaseEditAction = guardedAction(
  { permissions: ['purchases.edit'], schema: purchaseFormEditSchema, module: 'purchases', action: 'EDIT', entityType: 'Purchase' },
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
export const correctReceiptAction = guardedAction(
  { permissions: ['purchases.receive'], schema: correctReceiptSchema, module: 'purchases', action: 'RECEIPT_CORRECT', entityType: 'Purchase' },
  async ({ input, user }) => {
    const result = await correctPurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/** Item edits preserve receipt costs and append ledger movements/reversals. */
export const editPurchaseReceiptAction = guardedAction(
  { permissions: ['purchases.receive'], schema: editPurchaseReceiptSchema, module: 'purchases', action: 'RECEIPT_ITEMS_EDIT', entityType: 'Purchase' },
  async ({ input, user }) => {
    const result = await editPurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);

/** Soft-deletes a receipt and compensates its active movements atomically. */
export const deletePurchaseReceiptAction = guardedAction(
  { permissions: ['purchases.receive'], schema: deletePurchaseReceiptSchema, module: 'purchases', action: 'RECEIPT_DELETE', entityType: 'Purchase' },
  async ({ input, user }) => {
    const result = await deletePurchaseReceipt(user, input);
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    revalidatePath('/products');
    return result;
  },
);
