import 'server-only';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';

import type { DeletePurchaseReceiptInput } from '@/features/purchases/schemas/purchases.schema';
import { lockPurchaseRow } from './update-purchase';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Deletes one DRAFT receipt.
 *
 * Only an unconfirmed receipt can be deleted, and a draft never posted any
 * movement, so the delete performs no stock reversal and changes no received
 * or extra-received quantity. The receipt and its lines stay in the database
 * as audit history, soft-deleted with the acting user, timestamp and reason.
 * Deleting a draft releases its reservation of the remaining receivable
 * quantity, but the purchase keeps its receipt history: it can never be
 * cancelled afterwards. A confirmed receipt is immutable and is refused here.
 */
export async function deletePurchaseReceipt(
  user: SessionUser,
  input: DeletePurchaseReceiptInput,
): Promise<{ alreadyDeleted: boolean }> {
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });

  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: { id: true, code: true, status: true, storeId: true },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canInStore(user, purchase.storeId, 'purchases.receive')) throw new ForbiddenError('You need the "purchases.receive" permission in this purchase\'s store.');
    if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') {
      throw new DomainError('Receipts on a completed or cancelled purchase cannot be deleted.', 'INVALID_STATUS');
    }

    const receipt = await tx.purchaseReceipt.findFirst({
      where: { id: input.receiptId, purchaseId: purchase.id },
      select: { id: true, code: true, storeId: true, deletedAt: true, confirmedAt: true },
    });
    if (!receipt) throw new NotFoundError('Purchase receipt');
    if (receipt.storeId !== purchase.storeId) {
      throw new DomainError('The receipt store must match its purchase store.', 'RECEIPT_STORE_MISMATCH');
    }
    if (receipt.deletedAt) {
      await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_delete');
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
      return { alreadyDeleted: true };
    }
    if (receipt.confirmedAt) {
      throw new DomainError(`Receipt ${receipt.code} is confirmed and immutable; it cannot be deleted.`, 'RECEIPT_CONFIRMED_IMMUTABLE');
    }

    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_delete');
    const now = new Date();
    await tx.purchaseReceipt.update({
      where: { id: receipt.id },
      data: {
        deletedAt: now,
        deletedById: user.id,
        deletedByName: user.name,
        deleteReason: input.reason,
        updatedAt: now,
      },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_DRAFT_DELETED',
      entityType: 'PurchaseReceipt',
      entityId: receipt.id,
      entityRef: receipt.code,
      storeId: purchase.storeId,
      reason: input.reason,
      afterData: { deleted: true, receipt: receipt.code, draft: true },
    });
    return { alreadyDeleted: false };
  });
}
