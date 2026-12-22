import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { reverseMovements, validateMovements } from '@/features/inventory/server';

import type { DeletePurchaseReceiptInput } from '@/features/purchases/schemas/purchases.schema';
import { pendingOf } from '../../domain/purchase-rules';
import { lockPurchaseRow, refreshPurchaseStatus } from './update-purchase';
import { PURCHASE_MOVEMENT_SELECT, reversalInput, planReceiptReversals, type PurchaseMovement } from './receipt-corrections-shared';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Replaces the active items on one receipt. Existing item costs remain historical;
 * only their quantities may change. Each delta is posted as a new movement or a
 * compensating reversal, while the receipt line itself reflects its active
 * quantity. Omitted items are soft-deleted, never physically removed.
 */
export async function deletePurchaseReceipt(
  user: SessionUser,
  input: DeletePurchaseReceiptInput,
): Promise<{ reversed: number; alreadyDeleted: boolean }> {
  if (!user.isSuperAdmin && !can(user, 'purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });

  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: {
          select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true, snapshotSku: true },
        },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') {
      throw new DomainError('Receipts on a completed or cancelled purchase cannot be deleted.', 'INVALID_STATUS');
    }

    const receipt = await tx.purchaseReceipt.findFirst({
      where: { id: input.receiptId, purchaseId: purchase.id },
      select: {
        id: true,
        code: true,
        storeId: true,
        deletedAt: true,
        lines: {
          select: {
            id: true,
            purchaseLineId: true,
            stockItemId: true,
            quantity: true,
            isExtraReceived: true,
            deletedAt: true,
            inventoryMovements: { select: PURCHASE_MOVEMENT_SELECT },
          },
        },
      },
    });
    if (!receipt) throw new NotFoundError('Purchase receipt');
    if (receipt.storeId !== purchase.storeId) {
      throw new DomainError('The receipt store must match its purchase store.', 'RECEIPT_STORE_MISMATCH');
    }
    if (receipt.deletedAt) {
      await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_delete');
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
      return { reversed: 0, alreadyDeleted: true };
    }

    const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
    const reverseRows: PurchaseMovement[] = [];
    const affected: Array<{ purchaseLineId: string; sku: string; received: number; extraReceived: number }> = [];
    let reversed = 0;
    for (const receiptLine of receipt.lines) {
      if (receiptLine.deletedAt || receiptLine.quantity <= 0) continue;
      const purchaseLine = purchaseLines.get(receiptLine.purchaseLineId);
      if (!purchaseLine || purchaseLine.stockItemId !== receiptLine.stockItemId) {
        throw new DomainError('A receipt item no longer matches its purchase line.', 'RECEIPT_VARIANT_MISMATCH');
      }
      if (receiptLine.isExtraReceived) {
        if (pendingOf(purchaseLine) > 0 || purchaseLine.lostQuantity > 0) {
          throw new DomainError(
            `${purchaseLine.snapshotSku} still has pending or lost quantity; extra received cannot be changed.`,
            'PURCHASE_STILL_PENDING',
          );
        }
        if (receiptLine.quantity > purchaseLine.extraReceivedQuantity) {
          throw new DomainError('The extra receipt item exceeds the recorded extra received quantity.', 'RECEIPT_QUANTITY_CONFLICT');
        }
        reverseRows.push(...planReceiptReversals(
          receiptLine.inventoryMovements as unknown as PurchaseMovement[],
          receiptLine.quantity,
          'NULL',
          'AVAILABLE',
        ));
        affected.push({ purchaseLineId: purchaseLine.id, sku: purchaseLine.snapshotSku, received: 0, extraReceived: receiptLine.quantity });
        reversed += 1;
      } else {
        if (receiptLine.quantity > purchaseLine.receivedQuantity) {
          throw new DomainError('The receipt item exceeds the purchase line received quantity.', 'RECEIPT_QUANTITY_CONFLICT');
        }
        reverseRows.push(...planReceiptReversals(
          receiptLine.inventoryMovements as unknown as PurchaseMovement[],
          receiptLine.quantity,
          'IN_AIR',
          'AVAILABLE',
        ));
        affected.push({ purchaseLineId: purchaseLine.id, sku: purchaseLine.snapshotSku, received: receiptLine.quantity, extraReceived: 0 });
        reversed += 1;
      }
    }

    const operationId = randomUUID();
    const movementReason = `Receipt ${receipt.code} deleted: ${input.reason}`.slice(0, 500);
    await validateMovements(
      tx,
      reverseRows.map((movement) => reversalInput(movement, movementReason, operationId)),
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_delete');
    if (reverseRows.length > 0) {
      await reverseMovements(
        tx,
        reverseRows,
        { reason: movementReason, type: 'REVERSAL', operationId },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
    }
    for (const line of affected) {
      if (line.received > 0) {
        await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { receivedQuantity: { decrement: line.received } } });
      }
      if (line.extraReceived > 0) {
        await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { extraReceivedQuantity: { decrement: line.extraReceived } } });
      }
    }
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
    await refreshPurchaseStatus(tx, purchase.id);
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_DELETED',
      entityType: 'PurchaseReceipt',
      entityId: receipt.id,
      entityRef: receipt.code,
      storeId: purchase.storeId,
      reason: input.reason,
      beforeData: { lines: affected.map((line) => ({ sku: line.sku, received: line.received, extraReceived: line.extraReceived })) },
      afterData: { deleted: true, receipt: receipt.code },
    });
    return { reversed, alreadyDeleted: false };
  });
}

/**
 * Extra received (§3.3.2).
 *
 * Allowed only once the whole order has arrived: Pending = 0 and Lost = 0.
 * The quantity can then be raised or lowered freely; raising it comes from Null
 * and lowering it goes back to Null, so it never touches the ordered invariant.
 */