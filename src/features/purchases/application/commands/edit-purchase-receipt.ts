import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { applyMovements, reverseMovements, validateMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';

import type { EditPurchaseReceiptInput } from '@/features/purchases/schemas/purchases.schema';
import { pendingOf } from '../../domain/purchase-rules';
import { canViewCosts } from './create-purchase';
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
export async function editPurchaseReceipt(
  user: SessionUser,
  input: EditPurchaseReceiptInput,
): Promise<{ changedLines: number; receivedDelta: number }> {
  if (!user.isSuperAdmin && !can(user, 'purchases.receive')) {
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
    if (!hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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