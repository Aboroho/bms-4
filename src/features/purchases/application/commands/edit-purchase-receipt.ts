import 'server-only';
import { randomUUID } from 'node:crypto';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';

import type { EditPurchaseReceiptInput } from '@/features/purchases/schemas/purchases.schema';
import { availableToDraftOf } from '../../domain/purchase-rules';
import { canViewCosts } from './create-purchase';
import { lockPurchaseRow } from './update-purchase';
import { draftReservationsByLine } from './receipt-corrections-shared';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Stage-1 editing: replaces the active items on one DRAFT receipt and updates
 * its receiving date, note and item unit costs.
 *
 * A draft has no ledger presence, so an edit posts no inventory movement,
 * reverses nothing, and changes no received quantity or purchase status. The
 * edit revalidates every quantity against the CURRENT reservations (this
 * draft's own reservation moves with the edit) inside the purchase-row-locked
 * transaction. Omitted items are soft-deleted with the acting user and reason
 * as audit history — receipt rows are never physically removed. Line totals
 * are recalculated from quantity × unit cost.
 *
 * Unit costs follow the purchase-cost rules: a line with a purchase-order cost
 * keeps that exact value (the server ignores any browser value), while a line
 * without one may carry a cost entered by a user with cost visibility. A
 * CONFIRMED receipt is immutable and is refused here.
 */
export async function editPurchaseReceipt(
  user: SessionUser,
  input: EditPurchaseReceiptInput,
): Promise<{ changedLines: number }> {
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
    if (!canInStore(user, purchase.storeId, 'purchases.receive')) throw new ForbiddenError('You need the "purchases.receive" permission in this purchase\'s store.');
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
        confirmedAt: true,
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
          },
        },
      },
    });
    if (!receipt || receipt.deletedAt) throw new NotFoundError('Active purchase receipt');
    if (receipt.confirmedAt) {
      // Immutability is enforced server-side: a stale browser request or a
      // direct action call cannot mutate a confirmed receipt.
      throw new DomainError(`Receipt ${receipt.code} is confirmed and immutable. Create a correction instead.`, 'RECEIPT_CONFIRMED_IMMUTABLE');
    }
    if (receipt.storeId !== purchase.storeId) {
      throw new DomainError('The receipt store must match its purchase store.', 'RECEIPT_STORE_MISMATCH');
    }
    if (receipt.lines.some((line) => line.isExtraReceived)) {
      throw new DomainError('Extra-received items are edited with the Extra received action.', 'EXTRA_RECEIPT_EDIT');
    }

    const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
    const receiptLines = new Map(receipt.lines.map((line) => [line.purchaseLineId, line]));
    const requestedLines = new Map(input.lines.map((line) => [line.purchaseLineId, line]));
    const showCosts = canViewCosts(user);

    // Reservations include this draft itself; the available head-room for a
    // line is the ordered remainder minus every OTHER draft's reservation.
    const reservations = await draftReservationsByLine(tx, purchase.id);
    const ownReservedByLine = new Map<string, number>();
    for (const line of receipt.lines) {
      if (line.deletedAt) continue;
      ownReservedByLine.set(line.purchaseLineId, (ownReservedByLine.get(line.purchaseLineId) ?? 0) + line.quantity);
    }

    const changes: Array<{ purchaseLineId: string; sku: string; previousQuantity: number; quantity: number; action: 'added' | 'updated' | 'removed' }> = [];
    const itemWrites: Array<() => Promise<void>> = [];
    const now = new Date();

    for (const requested of input.lines) {
      const purchaseLine = purchaseLines.get(requested.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt items no longer belongs to this purchase.');
      const existing = receiptLines.get(requested.purchaseLineId);
      if (existing && existing.stockItemId !== purchaseLine.stockItemId) {
        throw new DomainError('A receipt item variant must match its purchase line.', 'RECEIPT_VARIANT_MISMATCH');
      }
      const previousQuantity = existing && !existing.deletedAt ? existing.quantity : 0;
      const otherReserved = (reservations.get(purchaseLine.id)?.ordinary ?? 0) - (ownReservedByLine.get(purchaseLine.id) ?? 0);
      const receivable = availableToDraftOf(purchaseLine, Math.max(0, otherReserved));
      if (requested.quantity > receivable) {
        throw new DomainError(
          `You can reserve at most the ${receivable} unit(s) still awaiting receipt on ${purchaseLine.snapshotSku}.`,
          'OVER_RECEIPT',
        );
      }

      /*
       * Cost rules: the purchase-order cost snapshot wins whenever it exists —
       * a submitted browser value is ignored, not trusted. Without a purchase
       * order cost, a cost-visible user may set or change the draft's planned
       * cost; anyone else keeps whatever the draft already carries.
       */
      let unitCost: ReturnType<typeof dec>;
      if (purchaseLine.unitCost !== null) {
        unitCost = purchaseLine.unitCost;
      } else if (showCosts && requested.unitCost !== undefined && requested.unitCost !== null) {
        unitCost = dec(requested.unitCost);
        if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
      } else if (existing) {
        unitCost = existing.unitCost;
      } else {
        unitCost = dec(0);
      }

      const receiptLineId = existing?.id ?? randomUUID();
      if (!existing) {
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
      } else if (requested.quantity !== previousQuantity || existing.deletedAt || !unitCost.equals(existing.unitCost)) {
        itemWrites.push(async () => {
          await tx.purchaseReceiptLine.update({
            where: { id: existing.id },
            data: {
              quantity: requested.quantity,
              unitCost,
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

      if (previousQuantity !== requested.quantity) {
        changes.push({
          purchaseLineId: purchaseLine.id,
          sku: purchaseLine.snapshotSku,
          previousQuantity,
          quantity: requested.quantity,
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
      // Removed from the draft: keep the row as audit history (soft delete).
      itemWrites.push(async () => {
        await tx.purchaseReceiptLine.update({
          where: { id: existing.id },
          data: {
            quantity: existing.quantity,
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
        action: 'removed',
      });
    }

    if (changes.length === 0 && input.receivedAt === undefined && input.note === undefined) {
      throw new ValidationError('Change at least one receipt item quantity, date or note.');
    }
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_edit');
    for (const write of itemWrites) await write();

    await tx.purchaseReceipt.update({
      where: { id: receipt.id },
      data: {
        receivedAt: input.receivedAt !== undefined && input.receivedAt !== '' ? parseBusinessDate(input.receivedAt) : undefined,
        note: input.note === undefined ? undefined : input.note,
        updatedAt: now,
      },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    }
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_RECEIPT_DRAFT_EDITED',
      entityType: 'PurchaseReceipt',
      entityId: receipt.id,
      entityRef: receipt.code,
      storeId: purchase.storeId,
      reason: input.reason,
      beforeData: changes.map((change) => ({ sku: change.sku, quantity: change.previousQuantity })),
      afterData: { lines: changes.map(({ sku, quantity, action }) => ({ sku, quantity, action })) },
    });
    return { changedLines: changes.length };
  });
}
