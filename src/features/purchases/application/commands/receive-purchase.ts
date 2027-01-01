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
import { availableToDraftOf, pendingOf } from '../../domain/purchase-rules';
import { canViewCosts } from './create-purchase';
import { lockPurchaseRow, refreshPurchaseStatus } from './update-purchase';
import { draftReservationsByLine } from './receipt-corrections-shared';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

export type ReceiptResult = { receiptId: string; code: string };

/**
 * Stage 1 of the receipt lifecycle: creates a DRAFT receipt (§3.2, §3.3.1).
 *
 * A draft is a saved receiving record only. It carries its receipt number,
 * receiving date, note, receiver, item quantities and unit costs, but it has
 * NO inventory effect: no movement is posted, nothing leaves In air or Null,
 * nothing becomes Available, and `receivedQuantity`/`extraReceivedQuantity`
 * stay untouched until the receipt is explicitly confirmed
 * (`confirmPurchaseReceipt`). The draft's quantities DO reserve part of the
 * remaining receivable quantity, so two drafts can never collectively over-
 * receive a line — both validations run inside the purchase-row-locked
 * transaction against the same reservation view.
 */
export async function receivePurchase(user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiptResult> {
  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true, snapshotSku: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    // The store comes from the purchase; access is checked against that store.
    if (!canInStore(user, purchase.storeId, 'purchases.receive')) throw new ForbiddenError('You need the "purchases.receive" permission in this purchase\'s store.');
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

    // Active drafts (this one is not created yet) already reserve receivable units.
    const reservations = await draftReservationsByLine(tx, purchase.id);
    const receiptLines: Array<{ receiptLineId: string; purchaseLineId: string; stockItemId: string; quantity: number; unitCost: Prisma.Decimal; lineTotal: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];

    for (const line of requested) {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt lines no longer belongs to this purchase.');
      const reserved = reservations.get(purchaseLine.id)?.ordinary ?? 0;
      const receivable = availableToDraftOf(purchaseLine, reserved);
      if (line.quantity > receivable) {
        throw new DomainError(
          `You can receive at most the ${receivable} unit(s) still awaiting receipt on ${purchaseLine.snapshotSku}` +
            (reserved > 0 ? ` — ${reserved} more unit(s) sit on draft receipts awaiting confirmation.` : '.') +
            ' Quantity beyond the order is recorded as extra received.',
          'OVER_RECEIPT',
        );
      }
      /*
       * Cost rules: the purchase-order cost snapshot on the line takes
       * precedence and is never overridable from the browser. Only when the
       * line carries no purchase-order cost may a user with cost visibility
       * enter the receipt's actual unit cost; without cost visibility no
       * submitted cost is ever trusted and the cost stays 0.
       */
      const unitCost = purchaseLine.unitCost !== null
        ? purchaseLine.unitCost
        : (canViewCosts(user) && line.unitCost !== undefined && line.unitCost !== null ? dec(line.unitCost) : dec(0));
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

    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');
    const code = await nextDocumentNumber(tx, 'RECEIPT');
    const receipt = await tx.purchaseReceipt.create({
      data: {
        code,
        purchaseId: purchase.id,
        storeId: purchase.storeId,
        receivedAt: input.receivedAt ? parseBusinessDate(input.receivedAt) : new Date(),
        note: input.note,
        receivedById: user.id,
        receivedByName: user.name,
        // Draft: no confirmedAt. Nothing below may post a movement or touch a
        // received quantity — confirmation owns every ledger effect.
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

    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_DRAFTED',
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
 * Stage 2 of the receipt lifecycle: confirms a draft receipt.
 *
 * Everything happens atomically inside one purchase-row-locked transaction:
 * the receipt is revalidated against the CURRENT purchase state (not deleted,
 * not already confirmed, purchase still eligible for receiving), every
 * quantity is rechecked against the other active draft reservations, the
 * inventory movements are validated and posted through the ledger, the
 * purchase-line received quantities increment only now, and the receipt
 * receives its confirmation timestamp and confirmer identity. A repeated
 * confirmation finds `confirmedAt` already set and refuses before any write,
 * so it can never duplicate movements or received quantities.
 *
 * Ordinary receipt: In air → Available. Extra received: Null → Available.
 */
export async function confirmPurchaseReceipt(
  user: SessionUser,
  input: { purchaseId: string; receiptId: string; idempotencyKey?: string | null },
): Promise<{ receiptId: string; code: string; confirmedLines: number }> {
  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, snapshotSku: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canInStore(user, purchase.storeId, 'purchases.receive')) throw new ForbiddenError('You need the "purchases.receive" permission in this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('This purchase is already complete; its receipts cannot be confirmed.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase was cancelled; its receipts cannot be confirmed.', 'INVALID_STATUS');

    const receipt = await tx.purchaseReceipt.findFirst({
      where: { id: input.receiptId, purchaseId: purchase.id },
      select: {
        id: true,
        code: true,
        storeId: true,
        deletedAt: true,
        confirmedAt: true,
        lines: {
          where: { deletedAt: null },
          select: {
            id: true,
            purchaseLineId: true,
            stockItemId: true,
            quantity: true,
            isExtraReceived: true,
            snapshotSku: true,
          },
        },
      },
    });
    if (!receipt || receipt.deletedAt) throw new NotFoundError('Active purchase receipt');
    if (receipt.confirmedAt) {
      throw new DomainError(`Receipt ${receipt.code} is already confirmed and cannot be confirmed again.`, 'RECEIPT_ALREADY_CONFIRMED');
    }
    if (receipt.lines.length === 0) {
      throw new ValidationError('The draft receipt has no active items to confirm.');
    }

    // Legacy purchases may miss their In-air leg; the repair is idempotent and
    // never touches Available. Confirmation posts In air → Available, so the
    // source bucket must hold the units before anything is applied.
    await ensurePurchaseInAir(tx, purchase);

    // Revalidate against the CURRENT state: this receipt's own reservation is
    // excluded, every other active draft still reserves its quantity.
    const reservations = await draftReservationsByLine(tx, purchase.id);
    const ownByLine = new Map(receipt.lines.map((line) => [line.purchaseLineId, 0]));
    for (const line of receipt.lines) {
      ownByLine.set(line.purchaseLineId, (ownByLine.get(line.purchaseLineId) ?? 0) + (line.isExtraReceived ? 0 : line.quantity));
    }
    const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
    const movements: MovementInput[] = [];
    for (const line of receipt.lines) {
      const purchaseLine = purchaseLines.get(line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt items no longer belongs to this purchase.');
      if (line.isExtraReceived) {
        // Extra units sit outside the ordered invariant; Null always absorbs them.
        movements.push({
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
          receiptLineId: line.id,
          reason: `Receipt ${receipt.code} confirmed`,
        });
        continue;
      }
      const otherReservations = (reservations.get(line.purchaseLineId)?.ordinary ?? 0) - (ownByLine.get(line.purchaseLineId) ?? 0);
      const receivable = availableToDraftOf(purchaseLine, Math.max(0, otherReservations));
      if (line.quantity > receivable) {
        throw new DomainError(
          `Cannot confirm ${line.snapshotSku}: only ${receivable} unit(s) of the order remain unaccounted for.`,
          'OVER_RECEIPT',
        );
      }
      movements.push({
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
        receiptLineId: line.id,
        reason: `Receipt ${receipt.code} confirmed`,
      });
    }

    await validateMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_confirm');
    await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });

    const now = new Date();
    await tx.purchaseReceipt.update({
      where: { id: receipt.id },
      data: { confirmedAt: now, confirmedById: user.id, confirmedByName: user.name, updatedAt: now },
    });
    for (const line of receipt.lines) {
      if (line.isExtraReceived) {
        await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { extraReceivedQuantity: { increment: line.quantity } } });
      } else {
        await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { receivedQuantity: { increment: line.quantity } } });
      }
    }
    await refreshPurchaseStatus(tx, purchase.id);
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_CONFIRMED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      afterData: { receipt: receipt.code, lines: receipt.lines.map((line) => ({ sku: line.snapshotSku, quantity: line.quantity, extra: line.isExtraReceived })) },
    });
    return { receiptId: receipt.id, code: receipt.code, confirmedLines: receipt.lines.length };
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
