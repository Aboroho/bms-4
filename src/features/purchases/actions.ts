'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import { requireStoreAccess } from '@/lib/auth/session';
import {
  completePurchaseSchema,
  purchaseHeaderSchema,
  purchaseSchema,
  receivePurchaseSchema,
} from '@/features/purchases/schemas';
import {
  completePurchase,
  createPurchase,
  receivePurchase,
  updatePurchase,
} from '@/features/purchases/purchase-service';

export const createPurchaseAction = guardedAction(
  { permissions: ['purchases.create'], schema: purchaseSchema, module: 'purchases', action: 'CREATE', entityType: 'Purchase' },
  async ({ input, user }) => {
    const result = await createPurchase(user, {
      vendorId: input.vendorId ?? input.supplierId ?? null,
      vendorName: input.vendorName || input.supplierName || '',
      purchaseDate: input.purchaseDate,
      invoiceNo: input.invoiceNo ?? null,
      note: input.note ?? null,
      lines: input.lines.map((line) => ({
        variantId: line.variantId,
        quantity: line.quantity,
        unitCost: line.unitCost ?? null,
      })),
      idempotencyKey: input.idempotencyKey,
    });
    revalidatePath('/purchases');
    revalidatePath('/inventory');
    return result;
  },
);

export const updatePurchaseAction = guardedAction(
  { permissions: ['purchases.edit'], schema: purchaseHeaderSchema, module: 'purchases', action: 'UPDATE', entityType: 'Purchase' },
  async ({ input, user }) => {
    /*
     * The header form still collects supplier contact details, which live on the
     * vendor record rather than the purchase. Only the fields the policy table
     * owns are written here; the rest are handled by the supplier screen.
     */
    await updatePurchase(user, {
      purchaseId: input.purchaseId,
      expectedVersion: input.expectedVersion,
      vendorName: input.vendorName ?? undefined,
      purchaseDate: input.purchaseDate,
      invoiceNo: input.invoiceNo ?? null,
      note: input.note ?? null,
    });
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    return { id: input.purchaseId };
  },
);

export const receivePurchaseAction = guardedAction(
  { permissions: ['purchases.receive'], schema: receivePurchaseSchema, module: 'purchases', action: 'RECEIVE', entityType: 'Purchase' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await receivePurchase(user, {
      purchaseId: input.purchaseId,
      storeId: input.storeId,
      receivedAt: input.receivedAt,
      note: input.note ?? null,
      lines: input.lines.map((line) => ({
        purchaseLineId: line.purchaseLineId,
        quantity: line.quantity,
        unitCost: line.actualUnitCost ?? null,
      })),
      idempotencyKey: input.idempotencyKey,
    });
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    return result;
  },
);

/**
 * Closing a purchase moves every unreceived quantity to LOST_IN_AIR.
 *
 * Policy §10 has no cancelled purchase: goods that never arrived are lost in
 * air, which keeps Ordered = Received + Pending + Lost true for every line and
 * leaves the ledger as the record of what happened.
 */
export const completePurchaseAction = guardedAction(
  { permissions: ['purchases.complete'], schema: completePurchaseSchema, module: 'purchases', action: 'COMPLETE', entityType: 'Purchase' },
  async ({ input, user }) => {
    const result = await completePurchase(user, { purchaseId: input.purchaseId, reason: input.reason ?? null });
    revalidatePath('/purchases');
    revalidatePath(`/purchases/${input.purchaseId}`);
    revalidatePath('/inventory');
    return result;
  },
);
