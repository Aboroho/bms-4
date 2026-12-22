import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, validateMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';

import type { ReceivePurchaseInput } from '@/features/purchases/schemas/purchases.schema';
import { pendingOf } from '../../domain/purchase-rules';
import { canViewCosts } from './create-purchase';
import { lockPurchaseRow, refreshPurchaseStatus } from './update-purchase';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

export type ReceiptResult = { receiptId: string; code: string };

/**
 * Receives quantity into the purchase's own store (§3.2, §3.3.1).
 *
 * A receipt can never exceed Pending: quantity beyond the order is *extra
 * received*, which is its own action with its own rules (§3.3.2).
 */
export async function receivePurchase(user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiptResult> {
  if (!user.isSuperAdmin && !can(user, 'purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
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
        store: { select: { name: true } },
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true, snapshotSku: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    // The store comes from the purchase; access is checked against that store.
    if (!hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('This purchase is already complete.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase was cancelled.', 'INVALID_STATUS');

    if (input.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) {
      throw new ValidationError('Every receipt item quantity must be a whole number greater than zero.');
    }
    const requested = input.lines;
    if (requested.length === 0) throw new ValidationError('Enter at least one received quantity.');

    if (new Set(requested.map((line) => line.purchaseLineId)).size !== requested.length) {
      throw new ValidationError('The same purchase line may only appear once in a receipt.');
    }
    const receiptLines: Array<{ receiptLineId: string; purchaseLineId: string; stockItemId: string; quantity: number; unitCost: Prisma.Decimal; lineTotal: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];

    for (const line of requested) {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt lines no longer belongs to this purchase.');
      const pending = pendingOf(purchaseLine);
      if (line.quantity > pending) {
        throw new DomainError(
          `You can receive at most the ${pending} unit(s) still pending on ${purchaseLine.snapshotSku}. Quantity beyond the order is recorded as extra received.`,
          'OVER_RECEIPT',
        );
      }
      const unitCost = dec((canViewCosts(user) ? line.unitCost : undefined) ?? purchaseLine.unitCost ?? 0);
      if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
      receiptLines.push({
        receiptLineId: randomUUID(),
        purchaseLineId: purchaseLine.id,
        stockItemId: purchaseLine.stockItemId,
        quantity: line.quantity,
        unitCost,
        lineTotal: lineAmount(line.quantity, unitCost),
        snapshotTitle: purchaseLine.snapshotTitle,
        snapshotSku: purchaseLine.snapshotSku,
      });
    }

    await ensurePurchaseInAir(tx, purchase);
    const receiptLineIdByPurchaseLine = new Map(receiptLines.map((line) => [line.purchaseLineId, line.receiptLineId]));
    const movements: MovementInput[] = receiptLines.map((line) => ({
      stockItemId: line.stockItemId,
      sourceBucket: 'IN_AIR',
      destinationBucket: 'AVAILABLE',
      sourceStoreId: purchase.storeId,
      destinationStoreId: purchase.storeId,
      quantity: line.quantity,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      referenceNumber: purchase.code,
      purchaseLineId: line.purchaseLineId,
      receiptLineId: receiptLineIdByPurchaseLine.get(line.purchaseLineId)!,
      reason: `Received at ${purchase.store.name}`,
    }));
    await validateMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');

    const code = await nextDocumentNumber(tx, 'RECEIPT');
    const receiptId = randomUUID();
    const receipt = await tx.purchaseReceipt.create({
      data: {
        id: receiptId,
        code,
        purchaseId: purchase.id,
        storeId: purchase.storeId,
        receivedAt: input.receivedAt ? parseBusinessDate(input.receivedAt) : new Date(),
        note: input.note,
        receivedById: user.id,
        receivedByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: receiptLines.map((line) => ({
            id: line.receiptLineId,
            purchaseLineId: line.purchaseLineId,
            stockItemId: line.stockItemId,
            quantity: line.quantity,
            isExtraReceived: false,
            unitCost: line.unitCost,
            lineTotal: line.lineTotal,
            snapshotTitle: line.snapshotTitle,
            snapshotSku: line.snapshotSku,
          })),
        },
      },
      select: { id: true, code: true },
    });

    await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });

    for (const line of receiptLines) {
      await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { receivedQuantity: { increment: line.quantity } } });
    }
    await refreshPurchaseStatus(tx, purchase.id);

    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIVED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      afterData: { receipt: receipt.code, lines: receiptLines.map((line) => ({ sku: line.snapshotSku, quantity: line.quantity, cost: line.unitCost.toString() })) },
    });
    return { receiptId: receipt.id, code: receipt.code };
  });
}

/**
 * Brings the ledger in line with the purchase's own line quantities.
 *
 * A purchase created before In air was scoped to its store (or imported) may
 * have no In-air leg. The quantity actually in air is what the purchase's own
 * movements say; any gap against `pending` is posted now from Null. It is a
 * repair, so it is written once and is idempotent.
 */
export async function ensurePurchaseInAir(tx: Tx, purchase: {
  id: string;
  code: string;
  storeId: string;
  lines: Array<{ id: string; stockItemId: string; orderedQuantity: number; receivedQuantity: number; lostQuantity: number }>;
}): Promise<number> {
  const purchaseLineIds = purchase.lines.map((line) => line.id);
  const movements = await tx.inventoryMovement.findMany({
    where: {
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      OR: [
        { purchaseLineId: { in: purchaseLineIds } },
        { receiptLine: { is: { purchaseLineId: { in: purchaseLineIds } } } },
      ],
    },
    select: {
      stockItemId: true,
      purchaseLineId: true,
      receiptLine: { select: { purchaseLineId: true } },
      sourceBucket: true,
      destinationBucket: true,
      sourceStoreId: true,
      destinationStoreId: true,
      quantity: true,
    },
  });
  const inAirByLine = new Map<string, number>();
  for (const movement of movements) {
    const purchaseLineId = movement.purchaseLineId ?? movement.receiptLine?.purchaseLineId ?? '';
    if (movement.destinationBucket === 'IN_AIR' && movement.destinationStoreId === purchase.storeId) {
      inAirByLine.set(purchaseLineId, (inAirByLine.get(purchaseLineId) ?? 0) + movement.quantity);
    }
    if (movement.sourceBucket === 'IN_AIR' && movement.sourceStoreId === purchase.storeId) {
      inAirByLine.set(purchaseLineId, (inAirByLine.get(purchaseLineId) ?? 0) - movement.quantity);
    }
  }

  const repairs: MovementInput[] = [];
  for (const line of purchase.lines) {
    const pending = pendingOf(line);
    if (pending <= 0) continue;
    const alreadyInAir = inAirByLine.get(line.id) ?? 0;
    if (alreadyInAir >= pending) continue;
    repairs.push({
      stockItemId: line.stockItemId,
      sourceBucket: 'NULL',
      destinationBucket: 'IN_AIR',
      sourceStoreId: null,
      destinationStoreId: purchase.storeId,
      quantity: pending - alreadyInAir,
      type: 'PURCHASE_ORDER',
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      referenceNumber: purchase.code,
      purchaseLineId: line.id,
      reason: 'Ordered units restored to In air',
    });
  }
  if (repairs.length === 0) return 0;
  await applyMovements(tx, repairs, { referenceLabel: purchase.code, isSystem: true });
  return repairs.reduce((sum, movement) => sum + movement.quantity, 0);
}
