import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { applyMovements, reverseMovements, validateMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';

import { pendingOf } from '../../domain/purchase-rules';
import { lockPurchaseRow } from './update-purchase';
import { PURCHASE_MOVEMENT_SELECT, reversalInput, type PurchaseMovement } from './receipt-corrections-shared';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Replaces the active items on one receipt. Existing item costs remain historical;
 * only their quantities may change. Each delta is posted as a new movement or a
 * compensating reversal, while the receipt line itself reflects its active
 * quantity. Omitted items are soft-deleted, never physically removed.
 */
export async function recordExtraReceived(
  user: SessionUser,
  input: { purchaseId: string; lines: Array<{ purchaseLineId: string; quantity: number }>; reason: string; idempotencyKey?: string | null },
): Promise<{ total: number }> {
  if (!user.isSuperAdmin && !can(user, 'purchases.extra_received')) {
    throw new ForbiddenError('You need the "purchases.extra_received" permission.');
  }
  if (input.reason.trim().length < 5 || input.reason.trim().length > 500) {
    throw new ValidationError('Describe the reason (5 to 500 characters).', { reason: ['Invalid length'] });
  }
  if (input.lines.some((line) => !Number.isInteger(line.quantity))) {
    throw new ValidationError('Extra received quantities must be whole numbers.');
  }
  if (new Set(input.lines.map((line) => line.purchaseLineId)).size !== input.lines.length) {
    throw new ValidationError('The same purchase line may only appear once.');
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
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true, unitCost: true, snapshotSku: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase was cancelled.', 'INVALID_STATUS');

    const requested = input.lines.filter((line) => line.quantity !== 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one extra received quantity.');
    const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
    const positiveLines: Array<{ purchaseLineId: string; stockItemId: string; quantity: number; unitCost: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];
    const negativeLines: Array<{ purchaseLineId: string; quantity: number }> = [];
    const changes: Array<{ sku: string; previousQuantity: number; quantity: number; delta: number }> = [];
    let total = 0;

    for (const line of requested) {
      const purchaseLine = purchaseLines.get(line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the lines no longer belongs to this purchase.');
      // Extra received is outside the ordered invariant and can only change
      // after all ordered units are received or written off.
      if (pendingOf(purchaseLine) > 0 || purchaseLine.lostQuantity > 0) {
        throw new DomainError(
          `${purchaseLine.snapshotSku} still has quantity pending or lost. Extra received is only available once the whole order has arrived.`,
          'PURCHASE_STILL_PENDING',
        );
      }
      if (purchaseLine.extraReceivedQuantity + line.quantity < 0) {
        throw new DomainError(`Extra received cannot go below zero on ${purchaseLine.snapshotSku}.`, 'INVALID_QUANTITY');
      }
      changes.push({
        sku: purchaseLine.snapshotSku,
        previousQuantity: purchaseLine.extraReceivedQuantity,
        quantity: purchaseLine.extraReceivedQuantity + line.quantity,
        delta: line.quantity,
      });
      if (line.quantity > 0) {
        positiveLines.push({
          purchaseLineId: purchaseLine.id,
          stockItemId: purchaseLine.stockItemId,
          quantity: line.quantity,
          unitCost: purchaseLine.unitCost ?? dec(0),
          snapshotTitle: purchaseLine.snapshotTitle,
          snapshotSku: purchaseLine.snapshotSku,
        });
      } else {
        negativeLines.push({ purchaseLineId: purchaseLine.id, quantity: -line.quantity });
      }
      total += line.quantity;
    }

    const extraReceiptLines = negativeLines.length > 0
      ? await tx.purchaseReceiptLine.findMany({
          where: {
            purchaseLineId: { in: negativeLines.map((line) => line.purchaseLineId) },
            isExtraReceived: true,
            deletedAt: null,
            receipt: { is: { purchaseId: purchase.id, deletedAt: null } },
          },
          select: {
            id: true,
            purchaseLineId: true,
            quantity: true,
            unitCost: true,
            receipt: { select: { receivedAt: true } },
            inventoryMovements: { select: PURCHASE_MOVEMENT_SELECT },
          },
        })
      : [];
    const toReverse: PurchaseMovement[] = [];
    const correctedQuantityByReceiptLine = new Map<string, number>();
    for (const requestedLine of negativeLines) {
      let remaining = requestedLine.quantity;
      const candidates = extraReceiptLines
        .filter((line) => line.purchaseLineId === requestedLine.purchaseLineId)
        .sort((a, b) => a.receipt.receivedAt.getTime() - b.receipt.receivedAt.getTime() || a.id.localeCompare(b.id));
      for (const receiptLine of candidates) {
        const movements = receiptLine.inventoryMovements as unknown as PurchaseMovement[];
        const originals = movements.filter((movement) =>
          movement.reversesMovementId === null &&
          movement.sourceBucket === 'NULL' &&
          movement.destinationBucket === 'AVAILABLE',
        );
        for (const original of originals) {
          if (remaining === 0) break;
          const alreadyReversed = movements
            .filter((movement) => movement.reversesMovementId === original.id)
            .reduce((sum, movement) => sum + movement.quantity, 0);
          const available = original.quantity - alreadyReversed;
          if (available < 0) throw new DomainError('The extra-received receipt has inconsistent reversal history.', 'RECEIPT_REVERSAL_CONFLICT');
          const quantity = Math.min(remaining, available);
          if (quantity <= 0) continue;
          toReverse.push({ ...original, quantity });
          correctedQuantityByReceiptLine.set(
            receiptLine.id,
            (correctedQuantityByReceiptLine.get(receiptLine.id) ?? 0) + quantity,
          );
          remaining -= quantity;
        }
        if (remaining === 0) break;
      }
      if (remaining > 0) {
        throw new DomainError(
          `There are only ${requestedLine.quantity - remaining} extra-received unit(s) with receipt history to correct.`,
          'EXTRA_RECEIPT_MOVEMENT_MISSING',
        );
      }
    }

    const operationId = randomUUID();
    const positiveReceiptLines = positiveLines.map((line) => ({ ...line, receiptLineId: randomUUID() }));
    const movementReason = `Extra received corrected: ${input.reason}`.slice(0, 500);
    const receiptMovements: MovementInput[] = positiveReceiptLines.map((line) => ({
      stockItemId: line.stockItemId,
      sourceBucket: 'NULL',
      destinationBucket: 'AVAILABLE',
      sourceStoreId: null,
      destinationStoreId: purchase.storeId,
      quantity: line.quantity,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      referenceNumber: purchase.code,
      purchaseLineId: line.purchaseLineId,
      receiptLineId: line.receiptLineId,
      operationId,
      reason: `Extra received: ${input.reason}`.slice(0, 500),
    }));
    await validateMovements(
      tx,
      [...receiptMovements, ...toReverse.map((movement) => reversalInput(movement, movementReason, operationId))],
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.extra_received');

    let receipt: { id: string; code: string } | null = null;
    if (positiveReceiptLines.length > 0) {
      const code = await nextDocumentNumber(tx, 'RECEIPT');
      const receiptId = randomUUID();
      receipt = await tx.purchaseReceipt.create({
        data: {
          id: receiptId,
          code,
          purchaseId: purchase.id,
          storeId: purchase.storeId,
          receivedAt: new Date(),
          note: `Extra received: ${input.reason}`.slice(0, 500),
          receivedById: user.id,
          receivedByName: user.name,
          idempotencyKey: input.idempotencyKey ?? null,
          lines: {
            create: positiveReceiptLines.map((line) => ({
              id: line.receiptLineId,
              purchaseLineId: line.purchaseLineId,
              stockItemId: line.stockItemId,
              quantity: line.quantity,
              isExtraReceived: true,
              unitCost: line.unitCost,
              lineTotal: lineAmount(line.quantity, line.unitCost),
              snapshotTitle: line.snapshotTitle,
              snapshotSku: line.snapshotSku,
            })),
          },
        },
        select: { id: true, code: true },
      });
      await applyMovements(tx, receiptMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    }

    if (toReverse.length > 0) {
      await reverseMovements(
        tx,
        toReverse,
        { reason: movementReason, type: 'REVERSAL', operationId },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
      const now = new Date();
      for (const [receiptLineId, quantity] of correctedQuantityByReceiptLine) {
        const receiptLine = extraReceiptLines.find((line) => line.id === receiptLineId);
        if (!receiptLine || quantity > receiptLine.quantity) {
          throw new DomainError('Extra-received receipt item quantity is inconsistent.', 'RECEIPT_QUANTITY_CONFLICT');
        }
        const nextQuantity = receiptLine.quantity - quantity;
        await tx.purchaseReceiptLine.update({
          where: { id: receiptLine.id },
          data: {
            quantity: nextQuantity,
            lineTotal: lineAmount(nextQuantity, receiptLine.unitCost),
            deletedAt: nextQuantity === 0 ? now : null,
            deletedById: nextQuantity === 0 ? user.id : null,
            deletedByName: nextQuantity === 0 ? user.name : null,
            deleteReason: nextQuantity === 0 ? input.reason : null,
            updatedAt: now,
          },
        });
      }
    }

    for (const line of requested) {
      await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { extraReceivedQuantity: { increment: line.quantity } } });
    }
    await tx.purchase.update({ where: { id: purchase.id }, data: { version: { increment: 1 } } });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt?.id ?? purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_EXTRA_RECEIVED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      reason: input.reason,
      beforeData: changes.map((line) => ({ sku: line.sku, extraReceived: line.previousQuantity })),
      afterData: { total, receipt: receipt?.code ?? null, lines: changes.map((line) => ({ sku: line.sku, extraReceived: line.quantity, delta: line.delta })) },
    });
    return { total };
  });
}

/**
 * Receipt correction (§3.5).
 *
 * A receipt was recorded for units that never actually arrived, or arrived
 * damaged and were sent back. The correction moves them back Available → In air
 * (so they are Pending again) and lowers the received quantity. It needs real
 * units on the shelf: the shared ledger refuses to take more than Available holds.
 * Not available once the purchase is Complete or Cancelled (§3.6).
 */