import 'server-only';

import { Prisma } from '@prisma/client';
import type { PurchaseStatus } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, reverseMovements } from '@/features/inventory/service';
import type { BucketName, MovementInput } from '@/features/inventory/types';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '@/features/catalogue/image-inheritance';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { PurchaseEditInput, PurchaseHeaderInput, PurchaseInput, ReceivePurchaseInput } from '@/features/purchases/schemas';

/**
 * Purchase management (policy §3).
 *
 *  - A purchase belongs to one store, chosen at creation. Receipts always land
 *    in that store and it never changes (§3.2).
 *  - Every line satisfies Ordered = Received + Pending + Lost. Extra received
 *    sits outside that invariant and is corrected on its own (§3.3).
 *  - Ordered quantity moves Null ↔ In air at the purchase store; a receipt moves
 *    In air → On hand; completion writes the remainder off to Lost in air.
 *  - Pending and Partially received are derived. Complete is an explicit action
 *    and Cancel reverses every movement the purchase ever wrote (§3.4–§3.7).
 */

export type PurchaseLineSnapshot = {
  stockItemId: string;
  quantity: number;
  unitCost: string | null;
};

function canViewCosts(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('costs.view') || user.permissions.has('inventory.cost.view');
}

/** Serialize purchase stock actions before reading status, quantities or receipt history. */
async function lockPurchaseRow(tx: Tx, purchaseId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM Purchase WHERE id = ${purchaseId} FOR UPDATE
  `;
  if (rows.length === 0) throw new NotFoundError('Purchase');
}

/** Ordered = received + pending + lost. Pending is the remainder. */
export function pendingOf(line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number }): number {
  return line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
}

/** Purchase status is derived from quantities; only Complete and Cancel are manual (§3.4). */
export function derivePurchaseStatus(
  lines: Array<{ orderedQuantity: number; receivedQuantity: number; lostQuantity: number }>,
): Exclude<PurchaseStatus, 'COMPLETE' | 'CANCELLED'> {
  const orderedLines = lines.filter((line) => line.orderedQuantity > 0);
  if (orderedLines.length === 0) return 'PENDING';
  if (orderedLines.every((line) => pendingOf(line) === 0)) return 'PARTIALLY_RECEIVED';
  if (orderedLines.every((line) => line.receivedQuantity + line.lostQuantity === 0)) return 'PENDING';
  return 'PARTIALLY_RECEIVED';
}

const PURCHASE_MOVEMENT_SELECT = {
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
} as const;

type PurchaseMovement = {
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
};

export async function createPurchase(user: SessionUser, input: PurchaseInput): Promise<{ id: string; code: string }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.create')) {
    throw new ForbiddenError('You need the "purchases.create" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.create');
    if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to this purchase store.');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    const requestedLines = input.lines.filter((line) => line.quantity > 0);
    if (requestedLines.length === 0) throw new ValidationError('Add at least one quantity', { lines: ['Add at least one quantity'] });
    if (new Set(requestedLines.map((line) => line.stockItemId)).size !== requestedLines.length) {
      throw new ValidationError('The same item appears twice. Combine quantities into one line.', { lines: ['Duplicate item'] });
    }

    const stockItems = await tx.stockItem.findMany({
      where: { id: { in: requestedLines.map((line) => line.stockItemId) } },
      select: {
        id: true,
        sku: true,
        variantLabel: true,
        product: { select: { title: true } },
        variant: { select: { cost: true } },
      },
    });
    if (stockItems.length !== requestedLines.length) throw new ValidationError('One or more items no longer exist.');

    // The cost field defaults to the variant's current cost, for convenience only.
    const fallbackCost = (item: (typeof stockItems)[number]) => item.variant?.cost ?? null;

    const code = await nextDocumentNumber(tx, 'PURCHASE');
    const purchase = await tx.purchase.create({
      data: {
        code,
        status: 'PENDING',
        storeId: input.storeId,
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : new Date(),
        vendorId: input.vendorId ?? null,
        vendorName: input.vendorName,
        vendorContactPerson: input.vendorContactPerson,
        vendorPhone: input.vendorPhone,
        vendorEmail: input.vendorEmail,
        vendorAddress: input.vendorAddress,
        invoiceNo: input.invoiceNo,
        declaredTotal: input.declaredTotal ? dec(input.declaredTotal) : null,
        extraCharge: input.extraCharge ? dec(input.extraCharge) : null,
        note: input.note,
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: requestedLines.map((line, index) => {
            const item = stockItems.find((candidate) => candidate.id === line.stockItemId)!;
            return {
              stockItemId: line.stockItemId,
              orderedQuantity: line.quantity,
              unitCost: line.unitCost ? dec(line.unitCost) : fallbackCost(item),
              snapshotTitle: item.product.title,
              snapshotSku: item.sku,
              snapshotVariantLabel: item.variantLabel,
              position: index,
            };
          }),
        },
      },
      select: { id: true, code: true, lines: { select: { id: true, stockItemId: true, orderedQuantity: true } } },
    });

    await applyMovements(
      tx,
      purchase.lines.map((line) => ({
        stockItemId: line.stockItemId,
        sourceBucket: 'NULL' as const,
        destinationBucket: 'IN_AIR' as const,
        sourceStoreId: null,
        // The store that ordered the goods owns its In air (policy §3.2).
        destinationStoreId: input.storeId,
        quantity: line.orderedQuantity,
        type: 'PURCHASE_ORDER' as const,
        referenceType: 'PURCHASE' as const,
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        purchaseLineId: line.id,
        reason: 'Purchase ordered from vendor',
      })),
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );

    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_CREATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: input.storeId,
      afterData: { lines: requestedLines.length, declaredTotal: input.declaredTotal },
    });
    return { id: purchase.id, code: purchase.code };
  });
}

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

/** Header fields in the caller's transaction; shared by update and the combined edit. */
async function updatePurchaseHeaderTx(tx: Tx, user: SessionUser, input: PurchaseHeaderInput, showCosts: boolean): Promise<void> {
  const purchase = await tx.purchase.findUnique({
    where: { id: input.purchaseId },
    select: { id: true, version: true, status: true, code: true, storeId: true },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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

/**
 * Line and quantity edit (§3.7).
 *
 * Ordered quantities may change while the purchase is open, but never below what
 * was already received or written off. The difference posts between Null and In
 * air, so In air keeps matching Pending exactly. A line's variant cannot change —
 * remove it and add another instead. Adding a line orders it (Null → In air).
 */
export async function editPurchase(user: SessionUser, input: PurchaseEditInput): Promise<void> {
  if (!user.isAdministrator && !user.permissions.has('purchases.edit')) {
    throw new ForbiddenError('You need the "purchases.edit" permission.');
  }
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
  if (!user.isAdministrator && !user.permissions.has('purchases.edit')) {
    throw new ForbiddenError('You need the "purchases.edit" permission.');
  }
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

/** Ordered-quantity and line changes in the caller's transaction. */
async function editPurchaseLinesTx(tx: Tx, user: SessionUser, input: PurchaseEditInput): Promise<void> {
  {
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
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

    const keepIds = new Set(input.lines.map((line) => line.id).filter((id): id is string => Boolean(id)));
    const removed = purchase.lines.filter((line) => !keepIds.has(line.id));
    for (const line of removed) {
      if (line.receivedQuantity > 0 || line.lostQuantity > 0 || line.extraReceivedQuantity > 0) {
        throw new DomainError(
          `${line.snapshotSku} already has received, lost or extra quantity and cannot be removed. Set its ordered quantity to at least received + lost instead.`,
          'LINE_HAS_HISTORY',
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
    let position = 0;

    for (const line of input.lines) {
      if (line.id) {
        const existing = purchase.lines.find((candidate) => candidate.id === line.id);
        if (!existing) throw new ValidationError('One of the lines no longer belongs to this purchase.');
        if (existing.stockItemId !== line.stockItemId) {
          throw new DomainError('A line\'s variant cannot be changed. Remove it and add a new line.', 'LINE_VARIANT_LOCKED');
        }
        if (line.quantity < existing.receivedQuantity + existing.lostQuantity) {
          throw new DomainError(
            `${existing.snapshotSku}: ordered quantity cannot fall below received + lost (${existing.receivedQuantity + existing.lostQuantity}).`,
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
            unitCost: line.unitCost === undefined ? undefined : (line.unitCost ? dec(line.unitCost) : null),
            position,
          },
        });
      } else {
        const item = await tx.stockItem.findUniqueOrThrow({
          where: { id: line.stockItemId },
          select: { id: true, sku: true, variantLabel: true, product: { select: { title: true } }, variant: { select: { cost: true } } },
        });
        const created = await tx.purchaseLine.create({
          data: {
            purchaseId: purchase.id,
            stockItemId: item.id,
            orderedQuantity: line.quantity,
            unitCost: line.unitCost ? dec(line.unitCost) : (item.variant?.cost ?? null),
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

/**
 * Brings the ledger in line with the purchase's own line quantities.
 *
 * A purchase created before In air was scoped to its store (or imported) may
 * have no In-air leg. The quantity actually in air is what the purchase's own
 * movements say; any gap against `pending` is posted now from Null. It is a
 * repair, so it is written once and is idempotent.
 */
async function ensurePurchaseInAir(tx: Tx, purchase: {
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

export type ReceiptResult = { receiptId: string; code: string };

/**
 * Receives quantity into the purchase's own store (§3.2, §3.3.1).
 *
 * A receipt can never exceed Pending: quantity beyond the order is *extra
 * received*, which is its own action with its own rules (§3.3.2).
 */
export async function receivePurchase(user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiptResult> {
  if (!user.isAdministrator && !user.permissions.has('purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('This purchase is already complete.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase was cancelled.', 'INVALID_STATUS');

    await ensurePurchaseInAir(tx, purchase);

    const requested = input.lines.filter((line) => line.quantity > 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one received quantity.');

    if (new Set(requested.map((line) => line.purchaseLineId)).size !== requested.length) {
      throw new ValidationError('The same purchase line may only appear once in a receipt.');
    }
    const receiptLines: Array<{ purchaseLineId: string; stockItemId: string; quantity: number; unitCost: Prisma.Decimal; lineTotal: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];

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
      const unitCost = dec(line.unitCost ?? purchaseLine.unitCost ?? 0);
      if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
      receiptLines.push({
        purchaseLineId: purchaseLine.id,
        stockItemId: purchaseLine.stockItemId,
        quantity: line.quantity,
        unitCost,
        lineTotal: lineAmount(line.quantity, unitCost),
        snapshotTitle: purchaseLine.snapshotTitle,
        snapshotSku: purchaseLine.snapshotSku,
      });
    }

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
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: receiptLines.map((line) => ({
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
      select: { id: true, code: true, lines: { select: { id: true, purchaseLineId: true } } },
    });

    const receiptLineIdByPurchaseLine = new Map(receipt.lines.map((line) => [line.purchaseLineId, line.id]));
    const movements: MovementInput[] = receiptLines.map((line) => {
      const receiptLineId = receiptLineIdByPurchaseLine.get(line.purchaseLineId);
      if (!receiptLineId) throw new DomainError('A receipt line was not created for a received quantity.', 'RECEIPT_LINE_MISSING');
      return {
        stockItemId: line.stockItemId,
        sourceBucket: 'IN_AIR',
        destinationBucket: 'ON_HAND',
        sourceStoreId: purchase.storeId,
        destinationStoreId: purchase.storeId,
        quantity: line.quantity,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'PURCHASE',
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        receiptLineId,
        reason: `Received at ${purchase.store.name}`,
      };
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
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  if (new Set(input.lines.map((line) => line.purchaseLineId)).size !== input.lines.length) {
    throw new ValidationError('The same purchase line may only appear once.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.extra_received');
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
    let total = 0;

    for (const line of requested) {
      if (!Number.isInteger(line.quantity)) throw new ValidationError('Extra received quantities must be whole numbers.');
      const purchaseLine = purchaseLines.get(line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the lines no longer belongs to this purchase.');
      /*
       * Extra received opens only after every ordered unit is accounted for.
       * It sits outside Ordered = Received + Pending + Lost.
       */
      const pending = pendingOf(purchaseLine);
      if (pending > 0 || purchaseLine.lostQuantity > 0) {
        throw new DomainError(
          `${purchaseLine.snapshotSku} still has quantity pending or lost. Extra received is only available once the whole order has arrived.`,
          'PURCHASE_STILL_PENDING',
        );
      }
      if (purchaseLine.extraReceivedQuantity + line.quantity < 0) {
        throw new DomainError(`Extra received cannot go below zero on ${purchaseLine.snapshotSku}.`, 'INVALID_QUANTITY');
      }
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

    let receipt: { id: string; code: string; lines: Array<{ id: string; purchaseLineId: string }> } | null = null;
    if (positiveLines.length > 0) {
      const code = await nextDocumentNumber(tx, 'RECEIPT');
      receipt = await tx.purchaseReceipt.create({
        data: {
          code,
          purchaseId: purchase.id,
          storeId: purchase.storeId,
          receivedAt: new Date(),
          note: `Extra received: ${input.reason}`.slice(0, 500),
          receivedById: user.id,
          receivedByName: user.name,
          idempotencyKey: input.idempotencyKey ?? null,
          lines: {
            create: positiveLines.map((line) => ({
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
        select: { id: true, code: true, lines: { select: { id: true, purchaseLineId: true } } },
      });
      const receiptLineIdByPurchaseLine = new Map(receipt.lines.map((line) => [line.purchaseLineId, line.id]));
      const receiptMovements: MovementInput[] = positiveLines.map((line) => {
        const receiptLineId = receiptLineIdByPurchaseLine.get(line.purchaseLineId);
        if (!receiptLineId) throw new DomainError('An extra-received receipt line was not created.', 'RECEIPT_LINE_MISSING');
        return {
          stockItemId: line.stockItemId,
          sourceBucket: 'NULL',
          destinationBucket: 'ON_HAND',
          sourceStoreId: null,
          destinationStoreId: purchase.storeId,
          quantity: line.quantity,
          type: 'PURCHASE_RECEIPT',
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          receiptLineId,
          reason: `Extra received: ${input.reason}`.slice(0, 500),
        };
      });
      await applyMovements(tx, receiptMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });
    }

    if (negativeLines.length > 0) {
      const extraReceiptLines = await tx.purchaseReceiptLine.findMany({
        where: {
          purchaseLineId: { in: negativeLines.map((line) => line.purchaseLineId) },
          isExtraReceived: true,
          receipt: { is: { purchaseId: purchase.id } },
        },
        select: {
          id: true,
          purchaseLineId: true,
          quantity: true,
          receipt: { select: { receivedAt: true } },
          inventoryMovements: {
            select: {
              id: true,
              quantity: true,
              sourceBucket: true,
              destinationBucket: true,
              sourceStoreId: true,
              destinationStoreId: true,
              purchaseLineId: true,
              receiptLineId: true,
              referenceType: true,
              referenceId: true,
              referenceNumber: true,
              reversesMovementId: true,
            },
          },
        },
      });
      const toReverse: Array<{
        id: string;
        stockItemId: string;
        sourceBucket: PurchaseMovement['sourceBucket'];
        destinationBucket: PurchaseMovement['destinationBucket'];
        sourceStoreId: string | null;
        destinationStoreId: string | null;
        quantity: number;
        referenceType: string;
        referenceId: string;
        referenceNumber: string | null;
        purchaseLineId: string | null;
        receiptLineId: string | null;
      }> = [];

      for (const requestedLine of negativeLines) {
        let remaining = requestedLine.quantity;
        const candidates = extraReceiptLines
          .filter((line) => line.purchaseLineId === requestedLine.purchaseLineId)
          .sort((a, b) => a.receipt.receivedAt.getTime() - b.receipt.receivedAt.getTime() || a.id.localeCompare(b.id));
        for (const receiptLine of candidates) {
          const originals = receiptLine.inventoryMovements.filter((movement) =>
            movement.reversesMovementId === null &&
            movement.sourceBucket === 'NULL' &&
            movement.destinationBucket === 'ON_HAND',
          );
          for (const original of originals) {
            if (remaining === 0) break;
            const alreadyReversed = receiptLine.inventoryMovements
              .filter((movement) => movement.reversesMovementId === original.id)
              .reduce((sum, movement) => sum + movement.quantity, 0);
            const available = original.quantity - alreadyReversed;
            if (available < 0) throw new DomainError('The extra-received receipt has inconsistent reversal history.', 'RECEIPT_REVERSAL_CONFLICT');
            const quantity = Math.min(remaining, available);
            if (quantity <= 0) continue;
            toReverse.push({
              id: original.id,
              stockItemId: purchaseLines.get(requestedLine.purchaseLineId)!.stockItemId,
              sourceBucket: original.sourceBucket,
              destinationBucket: original.destinationBucket,
              sourceStoreId: original.sourceStoreId,
              destinationStoreId: original.destinationStoreId,
              quantity,
              referenceType: 'PURCHASE',
              referenceId: purchase.id,
              referenceNumber: purchase.code,
              purchaseLineId: original.purchaseLineId,
              receiptLineId: receiptLine.id,
            });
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
      await reverseMovements(
        tx,
        toReverse,
        { reason: `Extra received corrected: ${input.reason}`, type: 'REVERSAL' },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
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
      afterData: { total, receipt: receipt?.code ?? null },
    });
    return { total };
  });
}

/**
 * Receipt correction (§3.5).
 *
 * A receipt was recorded for units that never actually arrived, or arrived
 * damaged and were sent back. The correction moves them back On hand → In air
 * (so they are Pending again) and lowers the received quantity. It needs real
 * units on the shelf: the shared ledger refuses to take more than On hand holds.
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
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receipt_correct');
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

    const requested = input.lines.filter((line) => line.quantity > 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one quantity.');
    for (const line of requested) {
      if (!Number.isInteger(line.quantity)) throw new ValidationError('Correction quantities must be whole numbers greater than zero.');
    }
    const receiptLines = await tx.purchaseReceiptLine.findMany({
      where: {
        id: { in: requested.map((line) => line.receiptLineId) },
        receipt: { is: { purchaseId: purchase.id } },
      },
      select: {
        id: true,
        quantity: true,
        isExtraReceived: true,
        purchaseLineId: true,
        stockItemId: true,
        snapshotSku: true,
        receipt: { select: { code: true } },
        purchaseLine: { select: { id: true, receivedQuantity: true, snapshotSku: true } },
        inventoryMovements: {
          select: {
            id: true,
            quantity: true,
            sourceBucket: true,
            destinationBucket: true,
            sourceStoreId: true,
            destinationStoreId: true,
            purchaseLineId: true,
            receiptLineId: true,
            referenceType: true,
            referenceId: true,
            referenceNumber: true,
            reversesMovementId: true,
          },
        },
      },
    });
    const receiptLinesById = new Map(receiptLines.map((line) => [line.id, line]));
    if (receiptLinesById.size !== requested.length) {
      throw new ValidationError('A receipt line no longer belongs to this purchase.');
    }

    const correctionsByPurchaseLine = new Map<string, number>();
    const toReverse: Array<{
      id: string;
      stockItemId: string;
      sourceBucket: PurchaseMovement['sourceBucket'];
      destinationBucket: PurchaseMovement['destinationBucket'];
      sourceStoreId: string | null;
      destinationStoreId: string | null;
      quantity: number;
      referenceType: string;
      referenceId: string;
      referenceNumber: string | null;
      purchaseLineId: string | null;
      receiptLineId: string | null;
    }> = [];

    for (const request of requested) {
      const receiptLine = receiptLinesById.get(request.receiptLineId)!;
      if (receiptLine.isExtraReceived) {
        throw new DomainError('Extra-received quantities are corrected from the Extra received action.', 'EXTRA_RECEIPT_CORRECTION');
      }
      if (request.quantity > receiptLine.quantity) {
        throw new DomainError('The correction exceeds the quantity recorded on this receipt line.', 'INVALID_QUANTITY');
      }
      correctionsByPurchaseLine.set(
        receiptLine.purchaseLineId,
        (correctionsByPurchaseLine.get(receiptLine.purchaseLineId) ?? 0) + request.quantity,
      );

      const originals = receiptLine.inventoryMovements.filter((movement) =>
        movement.reversesMovementId === null &&
        movement.sourceBucket === 'IN_AIR' &&
        movement.destinationBucket === 'ON_HAND',
      );
      let remaining = request.quantity;
      for (const original of originals) {
        if (remaining === 0) break;
        const alreadyReversed = receiptLine.inventoryMovements
          .filter((movement) => movement.reversesMovementId === original.id)
          .reduce((sum, movement) => sum + movement.quantity, 0);
        const available = original.quantity - alreadyReversed;
        if (available < 0) throw new DomainError('The receipt has inconsistent reversal history.', 'RECEIPT_REVERSAL_CONFLICT');
        const quantity = Math.min(remaining, available);
        if (quantity <= 0) continue;
        toReverse.push({
          id: original.id,
          stockItemId: receiptLine.stockItemId,
          sourceBucket: original.sourceBucket,
          destinationBucket: original.destinationBucket,
          sourceStoreId: original.sourceStoreId,
          destinationStoreId: original.destinationStoreId,
          quantity,
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          purchaseLineId: original.purchaseLineId,
          receiptLineId: receiptLine.id,
        });
        remaining -= quantity;
      }
      if (remaining > 0) {
        const available = request.quantity - remaining;
        throw new DomainError(
          `${receiptLine.snapshotSku}: only ${available} unit(s) on this receipt remain eligible for correction.`,
          'RECEIPT_ALREADY_REVERSED',
        );
      }
    }

    for (const [purchaseLineId, quantity] of correctionsByPurchaseLine) {
      const purchaseLine = purchase.lines.find((line) => line.id === purchaseLineId);
      if (!purchaseLine || quantity > purchaseLine.receivedQuantity) {
        throw new DomainError('The correction exceeds the quantity currently recorded as received.', 'INVALID_QUANTITY');
      }
    }

    await reverseMovements(
      tx,
      toReverse,
      { reason: `Receipt corrected: ${input.reason}`, type: 'REVERSAL' },
      { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
    );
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
      afterData: {
        total: requested.reduce((sum, line) => sum + line.quantity, 0),
        receipts: requested.map((line) => ({ receiptLineId: line.receiptLineId, receipt: receiptLinesById.get(line.receiptLineId)?.receipt.code })),
      },
    });
    return { total: requested.reduce((sum, line) => sum + line.quantity, 0) };
  });
}

/** Recomputes Partially received / Pending from the line invariants (§3.4). */
async function refreshPurchaseStatus(tx: Tx, purchaseId: string): Promise<PurchaseStatus> {
  const purchase = await tx.purchase.findUnique({ where: { id: purchaseId }, select: { status: true } });
  if (!purchase) throw new NotFoundError('Purchase');
  // Complete and Cancelled are explicit; quantities never overwrite them.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') return purchase.status;
  const lines = await tx.purchaseLine.findMany({ where: { purchaseId }, select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true } });
  const next = derivePurchaseStatus(lines);
  await tx.purchase.update({ where: { id: purchaseId }, data: { status: next, version: { increment: 1 } } });
  return next;
}

/**
 * Completes a purchase (§3.5, §3.6).
 *
 * Allowed from Pending or Partially received. Every remaining pending unit on
 * every line becomes Lost in air in one atomic step. Completing a purchase whose
 * Pending is already zero only closes it and creates no movement. Repeating it
 * is idempotent: it never writes a second movement.
 */
export async function completePurchase(user: SessionUser, input: { purchaseId: string; reason?: string | null; idempotencyKey?: string | null }): Promise<{ lost: number; alreadyComplete: boolean }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.complete')) {
    throw new ForbiddenError('You need the "purchases.complete" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.complete');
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'CANCELLED') throw new DomainError('A cancelled purchase cannot be completed.', 'INVALID_STATUS');
    if (purchase.status === 'COMPLETE') {
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
      return { lost: 0, alreadyComplete: true };
    }

    await ensurePurchaseInAir(tx, purchase);

    const pendingLines = purchase.lines
      .map((line) => ({ ...line, pending: pendingOf(line) }))
      .filter((line) => line.pending > 0);

    if (pendingLines.length > 0) {
      await applyMovements(
        tx,
        pendingLines.map((line) => ({
          stockItemId: line.stockItemId,
          sourceBucket: 'IN_AIR' as const,
          destinationBucket: 'LOST_IN_AIR' as const,
          sourceStoreId: purchase.storeId,
          destinationStoreId: purchase.storeId,
          quantity: line.pending,
          type: 'PURCHASE_COMPLETION' as const,
          referenceType: 'PURCHASE' as const,
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          purchaseLineId: line.id,
          reason: input.reason ?? 'Purchase completed; remaining quantity recorded as lost in air',
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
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
 * Cancels an open purchase (§3.7).
 *
 * Every stock movement the purchase ever wrote is reversed, in the policy's
 * order: extra received, prior receipt corrections, received and lost units,
 * then the remaining In air.
 * The document, its receipts and its history stay; nothing is deleted. The
 * cancellation is refused when On hand no longer holds the units the reversal
 * would take back (they were sold), because a source bucket may never go
 * negative (§6).
 */
export async function cancelPurchase(user: SessionUser, input: { purchaseId: string; reason: string; idempotencyKey?: string | null }): Promise<{ reversed: number }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.cancel')) {
    throw new ForbiddenError('You need the "purchases.cancel" permission.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('Describe the reason (at least 5 characters).', { reason: ['Too short'] });
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.cancel');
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
    if (!canAccessStore(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
    if (purchase.status === 'COMPLETE') throw new DomainError('Only an open purchase can be cancelled.', 'INVALID_STATUS');
    if (purchase.status === 'CANCELLED') {
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
      return { reversed: 0 };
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
     * refusal (On hand too low) leaves the purchase untouched.
     */
    const extra = purchaseMovements.filter((movement) => movement.sourceBucket === 'NULL' && movement.destinationBucket === 'ON_HAND');
    const extraCorrection = purchaseMovements.filter((movement) => movement.sourceBucket === 'ON_HAND' && movement.destinationBucket === 'NULL');
    // Older receipt corrections were direct On hand → In air movements instead
    // of linked reversal rows. Undo them first to restore the On-hand units that
    // the original receipt reversal needs to move back out of the purchase.
    const priorReceiptCorrections = purchaseMovements.filter((movement) => movement.sourceBucket === 'ON_HAND' && movement.destinationBucket === 'IN_AIR');
    const received = purchaseMovements.filter((movement) => movement.sourceBucket === 'IN_AIR' && movement.destinationBucket === 'ON_HAND');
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

    let reversed = 0;

    /*
     * Step 1 — received and lost units go back In air, and extras go back to
     * Null. After this the purchase's In air holds exactly what the order put
     * there plus everything that came back, which is `ordered` across lines.
     */
    const returns: Array<{ reason: string; rows: PurchaseMovement[] }> = [
      { reason: 'Cancel purchase: extra received returned to Null', rows: [...extra, ...extraCorrection] },
      { reason: 'Cancel purchase: prior receipt corrections restored', rows: priorReceiptCorrections },
      { reason: 'Cancel purchase: received stock returned to In air', rows: received },
      { reason: 'Cancel purchase: lost in air returned to In air', rows: lost },
    ];
    for (const group of returns) {
      if (group.rows.length === 0) continue;
      await reverseMovements(
        tx,
        group.rows.map((movement) => ({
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
        { reason: group.reason, type: 'REVERSAL' },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
      reversed += group.rows.length;
    }

    /*
     * Step 2 — the original order movements are reversed In air → Null, which
     * clears the whole In-air balance the purchase created: received and lost
     * units returned in step 1 and the still-pending part never received.
     * `inAirToReverse` (the pending remainder) is therefore already covered by
     * the ordered rows and only matters for a legacy purchase whose ordered
     * rows are missing; it is posted only when no ordered row exists for a line.
     */
    if (ordered.length > 0 || orderedReduced.length > 0) {
      await reverseMovements(
        tx,
        [...ordered, ...orderedReduced].map((movement) => ({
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
        { reason: 'Cancel purchase: ordered stock cleared from In air', type: 'REVERSAL' },
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
      reversed += ordered.length + orderedReduced.length;
    } else if (inAirToReverse.length > 0) {
      await applyMovements(
        tx,
        inAirToReverse.map((line) => ({
          ...line,
          type: 'REVERSAL' as const,
          referenceType: 'PURCHASE' as const,
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          reason: 'Cancel purchase: ordered stock cleared from In air',
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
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

export async function getPurchaseDetail(id: string, user?: SessionUser) {
  const scope = await prisma.purchase.findUnique({ where: { id }, select: { id: true, storeId: true } });
  if (!scope) throw new NotFoundError('Purchase');
  if (user && !canAccessStore(user, scope.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      status: true,
      storeId: true,
      purchaseDate: true,
      vendorId: true,
      vendor: { select: { id: true, name: true } },
      vendorName: true,
      vendorContactPerson: true,
      vendorPhone: true,
      vendorEmail: true,
      vendorAddress: true,
      invoiceNo: true,
      declaredTotal: true,
      extraCharge: true,
      note: true,
      version: true,
      createdAt: true,
      createdByName: true,
      completedAt: true,
      completedByName: true,
      store: { select: { id: true, name: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          stockItemId: true,
          orderedQuantity: true,
          receivedQuantity: true,
          lostQuantity: true,
          extraReceivedQuantity: true,
          unitCost: true,
          snapshotTitle: true,
          snapshotSku: true,
          snapshotVariantLabel: true,
          stockItem: {
            select: {
              productId: true,
              imageUrl: true,
              variant: {
                select: {
                  attributes: {
                    orderBy: { attributeValue: { attribute: { position: 'asc' } } },
                    select: { attributeValueId: true, attributeValue: { select: { value: true } } },
                  },
                  cost: true,
                  imageUrl: true,
                },
              },
              product: {
                select: {
                  title: true,
                  baseSku: true,
                  primaryImage: true,
                  attributes: {
                    orderBy: { attribute: { position: 'asc' } },
                    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
                  },
                  category: { select: { name: true } },
                  brand: { select: { name: true } },
                },
              },
            },
          },
        },
      },
      receipts: {
        orderBy: { receivedAt: 'desc' },
        select: {
          id: true,
          code: true,
          receivedAt: true,
          note: true,
          receivedByName: true,
          store: { select: { name: true } },
          lines: {
            select: {
              id: true,
              quantity: true,
              isExtraReceived: true,
              stockItemId: true,
              unitCost: true,
              lineTotal: true,
              snapshotSku: true,
              snapshotTitle: true,
              inventoryMovements: { select: { id: true, quantity: true, reversesMovementId: true } },
            },
          },
        },
      },
    },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  return purchase;
}

export async function listPurchases(params: {
  q?: string;
  status?: PurchaseStatus | 'ALL';
  storeId?: string | null;
  vendorId?: string | null;
  page: number;
  pageSize: number;
}) {
  const where: Prisma.PurchaseWhereInput = {
    ...(params.storeId ? { storeId: params.storeId } : {}),
    ...(params.vendorId ? { vendorId: params.vendorId } : {}),
    ...(params.status && params.status !== 'ALL' ? { status: params.status } : {}),
    ...(params.q
      ? { OR: [{ code: { contains: params.q } }, { vendorName: { contains: params.q } }, { invoiceNo: { contains: params.q } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        status: true,
        purchaseDate: true,
        vendorName: true,
        declaredTotal: true,
        extraCharge: true,
        store: { select: { name: true } },
        _count: { select: { lines: true } },
        lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true } },
      },
    }),
    prisma.purchase.count({ where }),
  ]);
  return { rows, total };
}

/** Sum of receipt line totals — the real recorded cost of received goods. */
export function receivedValueOf(receipts: Array<{ lines: Array<{ lineTotal: Prisma.Decimal }> }>): Prisma.Decimal {
  return receipts.reduce(
    (total, receipt) => total.add(receipt.lines.reduce((inner, line) => inner.add(line.lineTotal), dec(0))),
    dec(0),
  );
}

export { pendingOf as pendingQuantityOf };
