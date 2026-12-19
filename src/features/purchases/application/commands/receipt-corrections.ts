import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { applyMovements, reverseMovements, validateMovements } from '@/features/inventory/application/movement.service';
import type { BucketName, MovementInput } from '@/features/inventory/domain/types';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { DeletePurchaseReceiptInput, EditPurchaseReceiptInput } from '@/features/purchases/schemas/purchases.schema';
import { pendingOf } from '../../domain/purchase-rules';
import { canViewCosts } from './create-purchase';
import { lockPurchaseRow, refreshPurchaseStatus } from './update-purchase';

/**
 * Replaces the active items on one receipt. Existing item costs remain historical;
 * only their quantities may change. Each delta is posted as a new movement or a
 * compensating reversal, while the receipt line itself reflects its active
 * quantity. Omitted items are soft-deleted, never physically removed.
 */
export async function editPurchaseReceipt(
  user: SessionUser,
  input: EditPurchaseReceiptInput,
): Promise<{ changedLines: number; receivedDelta: number }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (input.lines.length === 0 || input.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) {
    throw new ValidationError('Every active receipt item must have a whole quantity greater than zero.');
  }
  if (new Set(input.lines.map((line) => line.purchaseLineId)).size !== input.lines.length) {
    throw new ValidationError('The same purchase line may only appear once in a receipt.');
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
        lines: {
          select: {
            id: true,
            stockItemId: true,
            orderedQuantity: true,
            receivedQuantity: true,
            lostQuantity: true,
            unitCost: true,
            snapshotTitle: true,
            snapshotSku: true,
          },
        },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') {
      throw new DomainError('Receipts on a completed or cancelled purchase cannot be edited.', 'INVALID_STATUS');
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
            unitCost: true,
            lineTotal: true,
            snapshotTitle: true,
            snapshotSku: true,
            deletedAt: true,
            inventoryMovements: { select: PURCHASE_MOVEMENT_SELECT },
          },
        },
      },
    });
    if (!receipt || receipt.deletedAt) throw new NotFoundError('Active purchase receipt');
    if (receipt.storeId !== purchase.storeId) {
      throw new DomainError('The receipt store must match its purchase store.', 'RECEIPT_STORE_MISMATCH');
    }
    if (receipt.lines.some((line) => line.isExtraReceived)) {
      throw new DomainError('Extra-received items are edited with the Extra received action.', 'EXTRA_RECEIPT_EDIT');
    }

    const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
    const receiptLines = new Map(receipt.lines.map((line) => [line.purchaseLineId, line]));
    const requestedLines = new Map(input.lines.map((line) => [line.purchaseLineId, line]));
    const reverseRows: PurchaseMovement[] = [];
    const addMovements: MovementInput[] = [];
    const changes: Array<{
      purchaseLineId: string;
      sku: string;
      previousQuantity: number;
      quantity: number;
      delta: number;
      action: 'added' | 'updated' | 'removed';
    }> = [];
    const itemWrites: Array<() => Promise<void>> = [];
    const operationId = randomUUID();
    const now = new Date();

    for (const requested of input.lines) {
      const purchaseLine = purchaseLines.get(requested.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt items no longer belongs to this purchase.');
      const existing = receiptLines.get(requested.purchaseLineId);
      if (existing && existing.stockItemId !== purchaseLine.stockItemId) {
        throw new DomainError('A receipt item variant must match its purchase line.', 'RECEIPT_VARIANT_MISMATCH');
      }
      const previousQuantity = existing && !existing.deletedAt ? existing.quantity : 0;
      const delta = requested.quantity - previousQuantity;
      if (delta > pendingOf(purchaseLine)) {
        throw new DomainError(
          `You can add at most the ${pendingOf(purchaseLine)} unit(s) still pending on ${purchaseLine.snapshotSku}.`,
          'OVER_RECEIPT',
        );
      }
      if (canViewCosts(user) && existing && requested.unitCost !== undefined && requested.unitCost !== null &&
          !dec(requested.unitCost).equals(existing.unitCost)) {
        throw new DomainError('A receipt item\'s unit cost is historical and cannot be edited.', 'RECEIPT_COST_HISTORICAL');
      }

      const receiptLineId = existing?.id ?? randomUUID();
      if (!existing) {
        const unitCost = canViewCosts(user) && requested.unitCost ? dec(requested.unitCost) : (purchaseLine.unitCost ?? dec(0));
        if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
        itemWrites.push(async () => {
          await tx.purchaseReceiptLine.create({
            data: {
              id: receiptLineId,
              receiptId: receipt.id,
              purchaseLineId: purchaseLine.id,
              stockItemId: purchaseLine.stockItemId,
              quantity: requested.quantity,
              isExtraReceived: false,
              unitCost,
              lineTotal: lineAmount(requested.quantity, unitCost),
              snapshotTitle: purchaseLine.snapshotTitle,
              snapshotSku: purchaseLine.snapshotSku,
              updatedAt: now,
            },
          });
        });
      } else if (delta !== 0 || existing.deletedAt) {
        const unitCost = existing.unitCost;
        itemWrites.push(async () => {
          await tx.purchaseReceiptLine.update({
            where: { id: existing.id },
            data: {
              quantity: requested.quantity,
              lineTotal: lineAmount(requested.quantity, unitCost),
              deletedAt: null,
              deletedById: null,
              deletedByName: null,
              deleteReason: null,
              updatedAt: now,
            },
          });
        });
      }

      if (delta < 0) {
        if (!existing) throw new DomainError('A new receipt item cannot have a negative quantity change.', 'RECEIPT_QUANTITY_CONFLICT');
        const movements = existing.inventoryMovements as unknown as PurchaseMovement[];
        reverseRows.push(...planReceiptReversals(movements, -delta, 'IN_AIR', 'AVAILABLE'));
      } else if (delta > 0) {
        if (!receiptLineId) throw new DomainError('A receipt item was not created.', 'RECEIPT_LINE_MISSING');
        addMovements.push({
          stockItemId: purchaseLine.stockItemId,
          sourceBucket: 'IN_AIR',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: purchase.storeId,
          destinationStoreId: purchase.storeId,
          quantity: delta,
          type: 'PURCHASE_RECEIPT',
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          purchaseLineId: purchaseLine.id,
          receiptLineId,
          operationId,
          reason: `Receipt ${receipt.code} item edited: ${input.reason}`.slice(0, 500),
        });
      }

      if (delta !== 0) {
        changes.push({
          purchaseLineId: purchaseLine.id,
          sku: purchaseLine.snapshotSku,
          previousQuantity,
          quantity: requested.quantity,
          delta,
          action: previousQuantity === 0 ? 'added' : 'updated',
        });
      }
    }

    for (const existing of receipt.lines) {
      if (existing.deletedAt || existing.isExtraReceived || requestedLines.has(existing.purchaseLineId)) continue;
      const purchaseLine = purchaseLines.get(existing.purchaseLineId);
      if (!purchaseLine || purchaseLine.stockItemId !== existing.stockItemId) {
        throw new DomainError('A receipt item no longer matches its purchase line.', 'RECEIPT_VARIANT_MISMATCH');
      }
      if (existing.quantity > purchaseLine.receivedQuantity) {
        throw new DomainError('The receipt item quantity exceeds the purchase line received quantity.', 'RECEIPT_QUANTITY_CONFLICT');
      }
      reverseRows.push(...planReceiptReversals(
        existing.inventoryMovements as unknown as PurchaseMovement[],
        existing.quantity,
        'IN_AIR',
        'AVAILABLE',
      ));
      itemWrites.push(async () => {
        await tx.purchaseReceiptLine.update({
          where: { id: existing.id },
          data: {
            quantity: 0,
            lineTotal: dec(0),
            deletedAt: now,
            deletedById: user.id,
            deletedByName: user.name,
            deleteReason: input.reason,
            updatedAt: now,
          },
        });
      });
      changes.push({
        purchaseLineId: purchaseLine.id,
        sku: purchaseLine.snapshotSku,
        previousQuantity: existing.quantity,
        quantity: 0,
        delta: -existing.quantity,
        action: 'removed',
      });
    }

    if (changes.length === 0) throw new ValidationError('Change at least one receipt item quantity.');
    const movementReason = `Receipt ${receipt.code} items edited: ${input.reason}`.slice(0, 500);
    await validateMovements(
      tx,
      [...reverseRows.map((movement) => reversalInput(movement, movementReason, operationId)), ...addMovements],
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_edit');
    for (const write of itemWrites) await write();

    if (reverseRows.length > 0) {
      await reverseMovements(
        tx,
        reverseRows,
        { reason: movementReason, type: 'REVERSAL', operationId },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
    }
    if (addMovements.length > 0) {
      await applyMovements(tx, addMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    }

    for (const change of changes) {
      if (change.delta !== 0) {
        await tx.purchaseLine.update({
          where: { id: change.purchaseLineId },
          data: { receivedQuantity: { increment: change.delta } },
        });
      }
    }
    await tx.purchaseReceipt.update({ where: { id: receipt.id }, data: { updatedAt: now } });
    await refreshPurchaseStatus(tx, purchase.id);
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    }
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_ITEMS_EDITED',
      entityType: 'PurchaseReceipt',
      entityId: receipt.id,
      entityRef: receipt.code,
      storeId: purchase.storeId,
      reason: input.reason,
      beforeData: changes.map((change) => ({ sku: change.sku, quantity: change.previousQuantity })),
      afterData: { lines: changes.map(({ sku, quantity, delta, action }) => ({ sku, quantity, delta, action })) },
    });
    return {
      changedLines: changes.length,
      receivedDelta: changes.reduce((total, change) => total + change.delta, 0),
    };
  });
}

/** Soft-deletes an entire receipt and reverses only its still-active quantities.
 * The receipt, its items and every original/reversal movement remain in history. */
export async function deletePurchaseReceipt(
  user: SessionUser,
  input: DeletePurchaseReceiptInput,
): Promise<{ reversed: number; alreadyDeleted: boolean }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.receive')) {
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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
export async function recordExtraReceived(
  user: SessionUser,
  input: { purchaseId: string; lines: Array<{ purchaseLineId: string; quantity: number }>; reason: string; idempotencyKey?: string | null },
): Promise<{ total: number }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.extra_received')) {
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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
export async function correctPurchaseReceipt(
  user: SessionUser,
  input: { purchaseId: string; lines: Array<{ receiptLineId: string; quantity: number }>; reason: string; idempotencyKey?: string | null },
): Promise<{ total: number }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.receive')) {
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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

export const PURCHASE_MOVEMENT_SELECT = {
  id: true,
  stockItemId: true,
  sourceBucket: true,
  destinationBucket: true,
  sourceStoreId: true,
  destinationStoreId: true,
  quantity: true,
  purchaseLineId: true,
  receiptLineId: true,
  reversesMovementId: true,
  referenceType: true,
  referenceId: true,
  referenceNumber: true,
  createdAt: true,
} as const;

export type PurchaseMovement = {
  id: string;
  stockItemId: string;
  sourceBucket: BucketName;
  destinationBucket: BucketName;
  sourceStoreId: string | null;
  destinationStoreId: string | null;
  quantity: number;
  purchaseLineId: string | null;
  receiptLineId: string | null;
  reversesMovementId: string | null;
  referenceType: 'PURCHASE';
  referenceId: string;
  referenceNumber: string | null;
  createdAt: Date;
};

/** Plans reversals against the un-reversed receipt movements, never against a
 * synthetic balance change. The caller applies all rows in its transaction. */
export function reversalInput(movement: PurchaseMovement, reason: string, operationId: string): MovementInput {
  return {
    stockItemId: movement.stockItemId,
    sourceBucket: movement.destinationBucket,
    destinationBucket: movement.sourceBucket,
    sourceStoreId: movement.destinationStoreId,
    destinationStoreId: movement.sourceStoreId,
    quantity: movement.quantity,
    type: 'REVERSAL',
    referenceType: 'PURCHASE',
    referenceId: movement.referenceId,
    referenceNumber: movement.referenceNumber,
    purchaseLineId: movement.purchaseLineId,
    receiptLineId: movement.receiptLineId,
    reversesMovementId: movement.id,
    operationId,
    reason,
  };
}

function planReceiptReversals(
  movements: PurchaseMovement[],
  quantity: number,
  expectedSource: BucketName,
  expectedDestination: BucketName,
): PurchaseMovement[] {
  let remaining = quantity;
  const planned: PurchaseMovement[] = [];
  const originals = movements.filter((movement) =>
    movement.reversesMovementId === null &&
    movement.sourceBucket === expectedSource &&
    movement.destinationBucket === expectedDestination,
  );

  for (const original of originals) {
    if (remaining === 0) break;
    const alreadyReversed = movements
      .filter((movement) => movement.reversesMovementId === original.id)
      .reduce((sum, movement) => sum + movement.quantity, 0);
    const available = original.quantity - alreadyReversed;
    if (available < 0) throw new DomainError('The receipt has inconsistent reversal history.', 'RECEIPT_REVERSAL_CONFLICT');
    const amount = Math.min(remaining, available);
    if (amount <= 0) continue;
    planned.push({ ...original, quantity: amount });
    remaining -= amount;
  }

  if (remaining > 0) {
    throw new DomainError('The receipt item has no remaining movement quantity to reverse.', 'RECEIPT_ALREADY_REVERSED');
  }
  return planned;
}
