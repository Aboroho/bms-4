import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { applyMovements, reverseMovements, validateMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';

import { pendingOf } from '../../domain/purchase-rules';
import { lockPurchaseRow } from './update-purchase';
import { purchaseHasReceiptHistory } from './receipt-corrections-shared';
import { PURCHASE_MOVEMENT_SELECT, PurchaseMovement, reversalInput } from './receipt-corrections';
import { ensurePurchaseInAir } from './receive-purchase';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Completes a purchase (§3.5, §3.6).
 *
 * Allowed from Pending or Partially received. Every remaining pending unit on
 * every line becomes Lost in air in one atomic step. Completing a purchase whose
 * Pending is already zero only closes it and creates no movement. Repeating it
 * is idempotent: it never writes a second movement.
 */
export async function completePurchase(user: SessionUser, input: { purchaseId: string; reason?: string | null; idempotencyKey?: string | null }): Promise<{ lost: number; alreadyComplete: boolean }> {
  return withTransaction(async (tx) => {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canInStore(user, purchase.storeId, 'purchases.complete')) throw new ForbiddenError('You need the "purchases.complete" permission in this purchase\'s store.');
    if (purchase.status === 'CANCELLED') throw new DomainError('A cancelled purchase cannot be completed.', 'INVALID_STATUS');
    if (purchase.status === 'COMPLETE') {
      await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.complete');
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
      return { lost: 0, alreadyComplete: true };
    }

    /*
     * Completion writes every still-pending unit off as Lost in air. While an
     * active draft receipt is awaiting confirmation those units are promised,
     * not abandoned: completing now would write them off AND let the draft
     * later confirm into stock that no longer exists. The user confirms or
     * deletes the drafts first; completion never does it for them.
     */
    const draftReceipts = await tx.purchaseReceipt.count({ where: { purchaseId: purchase.id, deletedAt: null, confirmedAt: null } });
    if (draftReceipts > 0) {
      throw new DomainError(
        `This purchase has ${draftReceipts} draft receipt(s) awaiting confirmation. Confirm or remove them before completing.`,
        'PURCHASE_HAS_DRAFT_RECEIPTS',
      );
    }

    await ensurePurchaseInAir(tx, purchase);

    const pendingLines = purchase.lines
      .map((line) => ({ ...line, pending: pendingOf(line) }))
      .filter((line) => line.pending > 0);

    const movements: MovementInput[] = pendingLines.map((line) => ({
      stockItemId: line.stockItemId,
      sourceBucket: 'IN_AIR',
      destinationBucket: 'LOST_IN_AIR',
      sourceStoreId: purchase.storeId,
      destinationStoreId: purchase.storeId,
      quantity: line.pending,
      type: 'PURCHASE_COMPLETION',
      referenceType: 'PURCHASE',
      referenceId: purchase.id,
      referenceNumber: purchase.code,
      purchaseLineId: line.id,
      reason: input.reason ?? 'Purchase completed; remaining quantity recorded as lost in air',
    }));
    await validateMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.complete');
    if (movements.length > 0) {
      await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
      for (const line of pendingLines) {
        await tx.purchaseLine.update({ where: { id: line.id }, data: { lostQuantity: { increment: line.pending } } });
      }
    }

    const claimed = await tx.purchase.updateMany({
      where: { id: purchase.id, status: { notIn: ['COMPLETE', 'CANCELLED'] } },
      data: { status: 'COMPLETE', completedAt: new Date(), completedById: user.id, completedByName: user.name, version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new VersionConflictError('purchase');
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_COMPLETED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      reason: input.reason ?? null,
      afterData: { lostQuantity: pendingLines.reduce((total, line) => total + line.pending, 0) },
    });
    return { lost: pendingLines.reduce((total, line) => total + line.pending, 0), alreadyComplete: false };
  });
}

/**
 * Cancels an open purchase (§3.7) that has NEVER had receipt history.
 *
 * A purchase with any receipt record — draft, confirmed or soft-deleted — or
 * any recorded received/extra quantity is refused outright
 * (PURCHASE_HAS_RECEIPT_HISTORY); its received stock is never reversed to make
 * cancelling possible. For an untouched purchase every ordered unit is still
 * In air, so cancellation takes the order back out of In air to Null. The
 * document and any history stay; nothing is deleted.
 */
export async function cancelPurchase(user: SessionUser, input: { purchaseId: string; reason: string; idempotencyKey?: string | null }): Promise<{ reversed: number }> {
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
        version: true,
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canInStore(user, purchase.storeId, 'purchases.cancel')) throw new ForbiddenError('You need the "purchases.cancel" permission in this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('Only an open purchase can be cancelled.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') {
      await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.cancel');
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
      return { reversed: 0 };
    }

    /*
     * ANY receipt history makes a purchase uncancellable: an active draft, a
     * confirmed receipt, a soft-deleted receipt, or recorded received/extra
     * quantities — creating the first draft starts the history, and deleting
     * a draft never erases it. The check runs inside the locked transaction
     * before any reversal is planned, so a refused cancellation changes
     * nothing; the command never un-receives stock to make cancelling work.
     */
    if (await purchaseHasReceiptHistory(tx, purchase.id)) {
      throw new DomainError(
        'This purchase has receipt history (a receipt — draft or confirmed — or recorded received quantities) and can no longer be cancelled.',
        'PURCHASE_HAS_RECEIPT_HISTORY',
      );
    }

    const movements = await tx.inventoryMovement.findMany({
      where: {
        referenceType: 'PURCHASE',
        referenceId: purchase.id,
        reversesMovementId: null,
      },
      select: PURCHASE_MOVEMENT_SELECT,
    });
    const originalPurchaseMovements = movements as PurchaseMovement[];
    const originalMovementIds = originalPurchaseMovements.map((movement) => movement.id);
    const reversalRows = originalMovementIds.length > 0
      ? await tx.inventoryMovement.findMany({
          where: { reversesMovementId: { in: originalMovementIds } },
          select: { reversesMovementId: true, quantity: true },
        })
      : [];
    const reversedQuantityByMovement = new Map<string, number>();
    for (const reversal of reversalRows) {
      if (!reversal.reversesMovementId) continue;
      reversedQuantityByMovement.set(
        reversal.reversesMovementId,
        (reversedQuantityByMovement.get(reversal.reversesMovementId) ?? 0) + reversal.quantity,
      );
    }
    for (const movement of originalPurchaseMovements) {
      if ((reversedQuantityByMovement.get(movement.id) ?? 0) > movement.quantity) {
        throw new DomainError('A purchase movement has been reversed beyond its original quantity.', 'PURCHASE_MOVEMENT_REVERSAL_CONFLICT');
      }
    }
    const purchaseMovements = originalPurchaseMovements
      .map((movement) => ({
        ...movement,
        quantity: movement.quantity - (reversedQuantityByMovement.get(movement.id) ?? 0),
      }))
      .filter((movement) => movement.quantity > 0);

    /*
     * §3.7 cancellation order. Each group is reversed as a whole so an earlier
     * refusal (Available too low) leaves the purchase untouched.
     */
    const newestFirst = (rows: PurchaseMovement[]) =>
      [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const extra = purchaseMovements.filter((movement) => movement.sourceBucket === 'NULL' && movement.destinationBucket === 'AVAILABLE');
    const extraCorrection = purchaseMovements.filter((movement) => movement.sourceBucket === 'AVAILABLE' && movement.destinationBucket === 'NULL');
    // Older receipt corrections were direct Available → In air movements instead
    // of linked reversal rows. Undo them first to restore the Available units that
    // the original receipt reversal needs to move back out of the purchase.
    const priorReceiptCorrections = purchaseMovements.filter((movement) => movement.sourceBucket === 'AVAILABLE' && movement.destinationBucket === 'IN_AIR');
    const received = purchaseMovements.filter((movement) => movement.sourceBucket === 'IN_AIR' && movement.destinationBucket === 'AVAILABLE');
    const lost = purchaseMovements.filter((movement) => movement.sourceBucket === 'IN_AIR' && movement.destinationBucket === 'LOST_IN_AIR');
    const ordered = purchaseMovements.filter((movement) => movement.sourceBucket === 'NULL' && movement.destinationBucket === 'IN_AIR');
    const orderedReduced = purchaseMovements.filter((movement) => movement.sourceBucket === 'IN_AIR' && movement.destinationBucket === 'NULL');

    /*
     * The In-air net the purchase still holds is `ordered − reduced − received −
     * lost`, which is exactly what is Pending across its lines. That is what the
     * final step takes back to Null.
     */
    const pendingByLine = new Map(purchase.lines.map((line) => [line.id, pendingOf(line)]));
    const inAirToReverse = purchase.lines
      .filter((line) => (pendingByLine.get(line.id) ?? 0) > 0)
      .map((line) => ({
        stockItemId: line.stockItemId,
        sourceBucket: 'IN_AIR' as const,
        destinationBucket: 'NULL' as const,
        sourceStoreId: purchase.storeId,
        destinationStoreId: null,
        quantity: pendingByLine.get(line.id)!,
        purchaseLineId: line.id,
      }));

    /*
     * Plan and preflight every reversal before writing any of them. The order
     * here is the policy order, while validation simulates the complete batch
     * so insufficient Available is rejected without partial side effects.
     */
    const returns: Array<{ reason: string; rows: PurchaseMovement[] }> = [
      { reason: 'Cancel purchase: extra received returned to Null', rows: newestFirst([...extra, ...extraCorrection]) },
      { reason: 'Cancel purchase: prior receipt corrections restored', rows: newestFirst(priorReceiptCorrections) },
      { reason: 'Cancel purchase: received stock returned to In air', rows: newestFirst(received) },
      { reason: 'Cancel purchase: lost in air returned to In air', rows: newestFirst(lost) },
    ];
    // Order quantity edits form a Null/In-air history. Reverse it newest-first:
    // first undo later reductions/increases, then clear the original order.
    const orderedRows = newestFirst([...ordered, ...orderedReduced]);
    const cancelMovements: MovementInput[] = [];
    const addReversals = (rows: PurchaseMovement[], reason: string) => {
      for (const movement of rows) {
        cancelMovements.push(reversalInput(movement, reason, randomUUID()));
      }
    };
    for (const group of returns) addReversals(group.rows, group.reason);
    if (orderedRows.length > 0) {
      addReversals(orderedRows, 'Cancel purchase: ordered stock cleared from In air');
    } else {
      cancelMovements.push(...inAirToReverse.map((line) => ({
        ...line,
        type: 'REVERSAL' as const,
        referenceType: 'PURCHASE' as const,
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        reason: 'Cancel purchase: ordered stock cleared from In air',
      })));
    }
    await validateMovements(tx, cancelMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.cancel');

    let reversed = 0;
    let movementOffset = 0;
    const reverseGroup = async (rows: PurchaseMovement[], reason: string) => {
      if (rows.length === 0) return;
      const planned = cancelMovements.slice(movementOffset, movementOffset + rows.length);
      movementOffset += rows.length;
      await reverseMovements(
        tx,
        rows.map((movement) => ({
          id: movement.id,
          stockItemId: movement.stockItemId,
          sourceBucket: movement.sourceBucket,
          destinationBucket: movement.destinationBucket,
          sourceStoreId: movement.sourceStoreId,
          destinationStoreId: movement.destinationStoreId,
          quantity: movement.quantity,
          referenceType: movement.referenceType,
          referenceId: movement.referenceId,
          referenceNumber: movement.referenceNumber,
          purchaseLineId: movement.purchaseLineId,
          receiptLineId: movement.receiptLineId,
        })),
        { reason, type: 'REVERSAL' },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
      reversed += rows.length;
      // Keep this assertion close to the preflight: both APIs must plan the
      // same quantity/reference sequence.
      if (planned.some((movement, index) => movement.quantity !== rows[index].quantity)) {
        throw new DomainError('The cancellation movement plan changed before posting.', 'PURCHASE_MOVEMENT_CONFLICT');
      }
    };
    for (const group of returns) await reverseGroup(group.rows, group.reason);
    if (orderedRows.length > 0) {
      await reverseGroup(orderedRows, 'Cancel purchase: ordered stock cleared from In air');
    } else if (inAirToReverse.length > 0) {
      const planned = cancelMovements.slice(movementOffset);
      await applyMovements(tx, planned, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
      reversed += inAirToReverse.length;
    }

    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelledById: user.id,
        cancelledByName: user.name,
        cancelReason: input.reason,
        version: { increment: 1 },
      },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_CANCELLED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      reason: input.reason,
      afterData: { reversedMovements: reversed },
    });
    return { reversed };
  });
}
