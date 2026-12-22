import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount } from '@/lib/money';
import { reverseMovements, validateMovements } from '@/features/inventory/server';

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
export async function correctPurchaseReceipt(
  user: SessionUser,
  input: { purchaseId: string; lines: Array<{ receiptLineId: string; quantity: number }>; reason: string; idempotencyKey?: string | null },
): Promise<{ total: number }> {
  if (!user.isSuperAdmin && !can(user, 'purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (new Set(input.lines.map((line) => line.receiptLineId)).size !== input.lines.length) {
    throw new ValidationError('The same receipt line may only appear once.');
  }
  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: { select: { id: true, stockItemId: true, receivedQuantity: true, snapshotSku: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('A completed purchase cannot be corrected. Only extra received can still change.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase was cancelled.', 'INVALID_STATUS');

    if (input.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) {
      throw new ValidationError('Correction quantities must be whole numbers greater than zero.');
    }
    const requested = input.lines;
    if (requested.length === 0) throw new ValidationError('Enter at least one quantity.');
    const receiptLines = await tx.purchaseReceiptLine.findMany({
      where: {
        id: { in: requested.map((line) => line.receiptLineId) },
        deletedAt: null,
        receipt: { is: { purchaseId: purchase.id, deletedAt: null } },
      },
      select: {
        id: true,
        quantity: true,
        isExtraReceived: true,
        purchaseLineId: true,
        stockItemId: true,
        snapshotSku: true,
        unitCost: true,
        receipt: { select: { code: true } },
        purchaseLine: { select: { id: true, stockItemId: true, receivedQuantity: true, snapshotSku: true } },
        inventoryMovements: { select: PURCHASE_MOVEMENT_SELECT },
      },
    });
    const receiptLinesById = new Map(receiptLines.map((line) => [line.id, line]));
    if (receiptLinesById.size !== requested.length) {
      throw new ValidationError('A receipt line no longer belongs to this purchase.');
    }

    const correctionsByPurchaseLine = new Map<string, number>();
    const toReverse: PurchaseMovement[] = [];
    const receiptLineChanges: Array<{ id: string; purchaseLineId: string; sku: string; previousQuantity: number; quantity: number }> = [];

    for (const request of requested) {
      const receiptLine = receiptLinesById.get(request.receiptLineId)!;
      if (receiptLine.isExtraReceived) {
        throw new DomainError('Extra-received quantities are corrected from the Extra received action.', 'EXTRA_RECEIPT_CORRECTION');
      }
      if (request.quantity > receiptLine.quantity) {
        const originalQuantity = receiptLine.inventoryMovements
          .filter((movement) => movement.reversesMovementId === null && movement.sourceBucket === 'IN_AIR' && movement.destinationBucket === 'AVAILABLE')
          .reduce((sum, movement) => sum + movement.quantity, 0);
        const alreadyCorrected = originalQuantity - receiptLine.quantity;
        if (alreadyCorrected > 0) {
          throw new DomainError(`${receiptLine.snapshotSku}: the requested correction exceeds the remaining eligible receipt quantity.`, 'RECEIPT_ALREADY_REVERSED');
        }
        throw new DomainError('The correction exceeds the quantity recorded on this receipt line.', 'INVALID_QUANTITY');
      }
      if (receiptLine.purchaseLine.stockItemId !== receiptLine.stockItemId) {
        throw new DomainError('A receipt item variant must match its purchase line.', 'RECEIPT_VARIANT_MISMATCH');
      }
      correctionsByPurchaseLine.set(
        receiptLine.purchaseLineId,
        (correctionsByPurchaseLine.get(receiptLine.purchaseLineId) ?? 0) + request.quantity,
      );
      toReverse.push(...planReceiptReversals(
        receiptLine.inventoryMovements as unknown as PurchaseMovement[],
        request.quantity,
        'IN_AIR',
        'AVAILABLE',
      ));
      receiptLineChanges.push({
        id: receiptLine.id,
        purchaseLineId: receiptLine.purchaseLineId,
        sku: receiptLine.snapshotSku,
        previousQuantity: receiptLine.quantity,
        quantity: receiptLine.quantity - request.quantity,
      });
    }

    for (const [purchaseLineId, quantity] of correctionsByPurchaseLine) {
      const purchaseLine = purchase.lines.find((line) => line.id === purchaseLineId);
      if (!purchaseLine || quantity > purchaseLine.receivedQuantity) {
        throw new DomainError('The correction exceeds the quantity currently recorded as received.', 'INVALID_QUANTITY');
      }
    }

    const operationId = randomUUID();
    const movementReason = `Receipt corrected: ${input.reason}`.slice(0, 500);
    await validateMovements(
      tx,
      toReverse.map((movement) => reversalInput(movement, movementReason, operationId)),
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_correct');
    await reverseMovements(
      tx,
      toReverse,
      { reason: movementReason, type: 'REVERSAL', operationId },
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
    const now = new Date();
    for (const change of receiptLineChanges) {
      await tx.purchaseReceiptLine.update({
        where: { id: change.id },
        data: {
          quantity: change.quantity,
          lineTotal: lineAmount(change.quantity, receiptLinesById.get(change.id)!.unitCost),
          deletedAt: change.quantity === 0 ? now : null,
          deletedById: change.quantity === 0 ? user.id : null,
          deletedByName: change.quantity === 0 ? user.name : null,
          deleteReason: change.quantity === 0 ? input.reason : null,
          updatedAt: now,
        },
      });
    }
    for (const [purchaseLineId, quantity] of correctionsByPurchaseLine) {
      await tx.purchaseLine.update({ where: { id: purchaseLineId }, data: { receivedQuantity: { decrement: quantity } } });
    }
    await refreshPurchaseStatus(tx, purchase.id);
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_CORRECTED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      reason: input.reason,
      beforeData: receiptLineChanges.map((line) => ({ sku: line.sku, quantity: line.previousQuantity })),
      afterData: {
        total: requested.reduce((sum, line) => sum + line.quantity, 0),
        lines: receiptLineChanges.map((line) => ({ sku: line.sku, quantity: line.quantity, corrected: line.previousQuantity - line.quantity })),
        receipts: requested.map((line) => ({ receiptLineId: line.receiptLineId, receipt: receiptLinesById.get(line.receiptLineId)?.receipt.code })),
      },
    });
    return { total: requested.reduce((sum, line) => sum + line.quantity, 0) };
  });
}
