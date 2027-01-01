import 'server-only';
import type { PurchaseStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements } from '@/features/inventory/server';
import type { MovementInput } from '@/features/inventory/shared';

import type { PurchaseEditInput, PurchaseHeaderInput } from '@/features/purchases/schemas/purchases.schema';
import { derivePurchaseStatus, pendingOf } from '../../domain/purchase-rules';
import { draftReservationsByLine } from './receipt-corrections-shared';
import { canViewCosts } from './create-purchase';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Header edit: vendor, dates, invoice, notes and cost totals only. The store can
 * never change, and line quantities move through `editPurchase` (§3.2, §3.7).
 */
export async function updatePurchase(user: SessionUser, input: PurchaseHeaderInput): Promise<void> {
  const showCosts = canViewCosts(user);
  await withTransaction(async (tx) => {
    await updatePurchaseHeaderTx(tx, user, input, showCosts);
  });
}

/**
 * Line and quantity edit (§3.7).
 *
 * Ordered quantities may change while the purchase is open, but never below the
 * protected quantity — confirmed received + lost + quantities reserved by active
 * draft receipts. The difference posts between Null and In air, so In air keeps
 * matching Pending exactly. A line's variant cannot change — remove it and add
 * another instead. Adding a line orders it (Null → In air). A line referenced by
 * an active draft receipt cannot be removed.
 */
export async function editPurchase(user: SessionUser, input: PurchaseEditInput): Promise<void> {
  await withTransaction(async (tx) => {
    await editPurchaseLinesTx(tx, user, input);
  });
}

/**
 * The UI edit form saves the header and the lines together (policy §6: the
 * document and everything it moves are one atomic transaction). Header fields
 * keep their own conflict check; lines post their ordered-quantity deltas only
 * when they actually changed.
 */
export async function updatePurchaseEdit(
  user: SessionUser,
  header: PurchaseHeaderInput,
  lines: PurchaseEditInput,
): Promise<void> {
  if (header.purchaseId !== lines.purchaseId) throw new ValidationError('The header and lines belong to different purchases.');
  const showCosts = canViewCosts(user);
  await withTransaction(async (tx) => {
    await updatePurchaseHeaderTx(tx, user, header, showCosts);
    /*
     * The header update already bumped the version, so the line edit must not
     * re-check the now-stale expected version: read the fresh one inside the tx.
     */
    const fresh = await tx.purchase.findUniqueOrThrow({ where: { id: lines.purchaseId }, select: { version: true } });
    await editPurchaseLinesTx(tx, user, { ...lines, expectedVersion: fresh.version });
  });
}

/** Serialize purchase stock actions before reading status, quantities or receipt history. */
export async function lockPurchaseRow(tx: Tx, purchaseId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Purchase" WHERE "id" = ${purchaseId} FOR UPDATE
  `;
  if (rows.length === 0) throw new NotFoundError('Purchase');
}

/** Header fields in the caller's transaction; shared by update and the combined edit. */
async function updatePurchaseHeaderTx(tx: Tx, user: SessionUser, input: PurchaseHeaderInput, showCosts: boolean): Promise<void> {
  await lockPurchaseRow(tx, input.purchaseId);
  const purchase = await tx.purchase.findUnique({
    where: { id: input.purchaseId },
    select: { id: true, version: true, status: true, code: true, storeId: true },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  if (!canInStore(user, purchase.storeId, 'purchases.edit')) throw new ForbiddenError('You need the "purchases.edit" permission in this purchase\'s store.');
  if (purchase.version !== input.expectedVersion) throw new VersionConflictError('purchase');
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') {
    throw new DomainError('A closed purchase cannot be edited.', 'INVALID_STATUS');
  }
  await tx.purchase.update({
    where: { id: purchase.id },
    data: {
      purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : undefined,
      vendorId: input.vendorId ?? null,
      vendorName: input.vendorName,
      vendorContactPerson: input.vendorContactPerson,
      vendorPhone: input.vendorPhone,
      vendorEmail: input.vendorEmail,
      vendorAddress: input.vendorAddress,
      invoiceNo: input.invoiceNo,
      declaredTotal: showCosts ? (input.declaredTotal ? dec(input.declaredTotal) : null) : undefined,
      extraCharge: showCosts ? (input.extraCharge ? dec(input.extraCharge) : null) : undefined,
      note: input.note,
      version: { increment: 1 },
    },
  });
  await recordActivity(tx, user, { module: 'purchases', action: 'PURCHASE_UPDATED', entityType: 'Purchase', entityId: purchase.id, entityRef: purchase.code });
}

/** Ordered-quantity and line changes in the caller's transaction. */
async function editPurchaseLinesTx(tx: Tx, user: SessionUser, input: PurchaseEditInput): Promise<void> {
  {
    await lockPurchaseRow(tx, input.purchaseId);
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        version: true,
        lines: {
          select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true, snapshotTitle: true, snapshotSku: true, snapshotVariantLabel: true, unitCost: true },
        },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (!canInStore(user, purchase.storeId, 'purchases.edit')) throw new ForbiddenError('You need the "purchases.edit" permission in this purchase\'s store.');
    if (purchase.version !== input.expectedVersion) throw new VersionConflictError('purchase');
    if (purchase.status === 'CANCELLED') throw new DomainError('A cancelled purchase cannot be edited.', 'INVALID_STATUS');
    /*
     * §3.6: once Complete, no receipt, ordered-quantity edit or silent edit is
     * allowed. Extra received is the one field that may still be corrected, and
     * it has its own action.
     */
    if (purchase.status === 'COMPLETE') {
      throw new DomainError('A completed purchase cannot be edited. Correct extra received instead.', 'INVALID_STATUS');
    }

    // Active draft receipts reserve part of the ordered quantity; both the
    // removal and the reduction checks below count them.
    const reservations = await draftReservationsByLine(tx, purchase.id);
    const reservedOf = (lineId: string) => {
      const reserved = reservations.get(lineId);
      return (reserved?.ordinary ?? 0) + (reserved?.extra ?? 0);
    };

    const keepIds = new Set(input.lines.map((line) => line.id).filter((id): id is string => Boolean(id)));
    const removed = purchase.lines.filter((line) => !keepIds.has(line.id));
    for (const line of removed) {
      if (line.receivedQuantity > 0 || line.lostQuantity > 0 || line.extraReceivedQuantity > 0) {
        throw new DomainError(
          `${line.snapshotSku} already has received, lost or extra quantity and cannot be removed. Set its ordered quantity to at least received + lost instead.`,
          'LINE_HAS_HISTORY',
        );
      }
      if (reservedOf(line.id) > 0) {
        throw new DomainError(
          `${line.snapshotSku} is referenced by an active draft receipt (${reservedOf(line.id)} unit(s) awaiting confirmation) and cannot be removed.`,
          'LINE_HAS_DRAFT_RECEIPT',
        );
      }
    }

    const newItems = input.lines.filter((line) => !line.id);
    if (newItems.length > 0) {
      const skus = await tx.stockItem.findMany({ where: { id: { in: newItems.map((line) => line.stockItemId) } }, select: { id: true } });
      if (skus.length !== new Set(newItems.map((line) => line.stockItemId)).size) {
        throw new ValidationError('One or more items no longer exist.');
      }
    }

    const movements: MovementInput[] = [];
    const showCosts = canViewCosts(user);
    let position = 0;

    for (const line of input.lines) {
      if (line.id) {
        const existing = purchase.lines.find((candidate) => candidate.id === line.id);
        if (!existing) throw new ValidationError('One of the lines no longer belongs to this purchase.');
        if (existing.stockItemId !== line.stockItemId) {
          throw new DomainError('A line\'s variant cannot be changed. Remove it and add a new line.', 'LINE_VARIANT_LOCKED');
        }
        /*
         * Protected quantity = confirmed received + lost + active draft
         * reservations. Draft receipts are promises of arriving units, so the
         * ordered quantity can never fall below what they hold.
         */
        const protectedQuantity = existing.receivedQuantity + existing.lostQuantity + reservedOf(existing.id);
        if (line.quantity < protectedQuantity) {
          const reserved = reservedOf(existing.id);
          throw new DomainError(
            `${existing.snapshotSku}: ordered quantity cannot fall below received + lost${reserved > 0 ? ` + draft-reserved (${existing.receivedQuantity + existing.lostQuantity} confirmed, ${reserved} awaiting confirmation)` : ` (${existing.receivedQuantity + existing.lostQuantity})`}.`,
            'ORDERED_BELOW_HISTORY',
          );
        }
        const delta = line.quantity - existing.orderedQuantity;
        if (delta !== 0) {
          movements.push(
            delta > 0
              ? {
                stockItemId: existing.stockItemId,
                sourceBucket: 'NULL',
                destinationBucket: 'IN_AIR',
                sourceStoreId: null,
                destinationStoreId: purchase.storeId,
                quantity: delta,
                type: 'PURCHASE_ORDER',
                referenceType: 'PURCHASE',
                referenceId: purchase.id,
                referenceNumber: purchase.code,
                purchaseLineId: existing.id,
                reason: 'Ordered quantity increased',
              }
              : {
                stockItemId: existing.stockItemId,
                sourceBucket: 'IN_AIR',
                destinationBucket: 'NULL',
                sourceStoreId: purchase.storeId,
                destinationStoreId: null,
                quantity: -delta,
                type: 'PURCHASE_ORDER',
                referenceType: 'PURCHASE',
                referenceId: purchase.id,
                referenceNumber: purchase.code,
                purchaseLineId: existing.id,
                reason: 'Ordered quantity decreased',
              },
          );
        }
        await tx.purchaseLine.update({
          where: { id: existing.id },
          data: {
            orderedQuantity: line.quantity,
            unitCost: !showCosts || line.unitCost === undefined ? undefined : (line.unitCost ? dec(line.unitCost) : null),
            position,
          },
        });
      } else {
        const item = await tx.stockItem.findUniqueOrThrow({
          where: { id: line.stockItemId },
          select: { id: true, sku: true, variantLabel: true, currentCost: true, product: { select: { title: true } } },
        });
        const created = await tx.purchaseLine.create({
          data: {
            purchaseId: purchase.id,
            stockItemId: item.id,
            orderedQuantity: line.quantity,
            unitCost: showCosts && line.unitCost ? dec(line.unitCost) : item.currentCost,
            snapshotTitle: item.product.title,
            snapshotSku: item.sku,
            snapshotVariantLabel: item.variantLabel,
            position,
          },
          select: { id: true },
        });
        if (line.quantity > 0) {
          movements.push({
            stockItemId: item.id,
            sourceBucket: 'NULL',
            destinationBucket: 'IN_AIR',
            sourceStoreId: null,
            destinationStoreId: purchase.storeId,
            quantity: line.quantity,
            type: 'PURCHASE_ORDER',
            referenceType: 'PURCHASE',
            referenceId: purchase.id,
            referenceNumber: purchase.code,
            purchaseLineId: created.id,
            reason: 'Line added to the purchase',
          });
        }
      }
      position += 1;
    }

    for (const line of removed) {
      const pending = pendingOf(line);
      if (pending > 0) {
        movements.push({
          stockItemId: line.stockItemId,
          sourceBucket: 'IN_AIR',
          destinationBucket: 'NULL',
          sourceStoreId: purchase.storeId,
          destinationStoreId: null,
          quantity: pending,
          type: 'PURCHASE_ORDER',
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          purchaseLineId: line.id,
          reason: 'Purchase line removed; pending units released',
        });
      }
      // Keep the document line because the original Null → In air movement
      // references it. The zero-quantity row remains in the audit trail.
      await tx.purchaseLine.update({
        where: { id: line.id },
        data: { orderedQuantity: line.receivedQuantity + line.lostQuantity, position: position++ },
      });
    }
    if (movements.length > 0) {
      await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    }
    await tx.purchase.update({ where: { id: purchase.id }, data: { version: { increment: 1 } } });
    await refreshPurchaseStatus(tx, purchase.id);
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_LINES_EDITED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      afterData: { movements: movements.length, removed: removed.length, added: newItems.length },
    });
  }
}

/** Recomputes Partially received / Pending from the line invariants (§3.4). */
export async function refreshPurchaseStatus(tx: Tx, purchaseId: string): Promise<PurchaseStatus> {
  const purchase = await tx.purchase.findUnique({ where: { id: purchaseId }, select: { status: true } });
  if (!purchase) throw new NotFoundError('Purchase');
  // Complete and Cancelled are explicit; quantities never overwrite them.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') return purchase.status;
  const lines = await tx.purchaseLine.findMany({ where: { purchaseId }, select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true } });
  const next = derivePurchaseStatus(lines);
  await tx.purchase.update({ where: { id: purchaseId }, data: { status: next, version: { increment: 1 } } });
  return next;
}
