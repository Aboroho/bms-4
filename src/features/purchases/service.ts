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
import { applyMovements } from '@/features/inventory/service';
import type { MovementInput } from '@/features/inventory/types';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '@/features/catalogue/image-inheritance';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { PurchaseHeaderInput, PurchaseInput, ReceivePurchaseInput } from '@/features/purchases/schemas';

/**
 * Purchase management (policy §10).
 *
 *  - A purchase has a header and lines; each line satisfies
 *    Ordered = Received + Pending + Lost at all times.
 *  - Creating the purchase moves the ordered quantity Null → In air.
 *  - Every receipt moves In air → the receiving store's On hand and records the
 *    purchase-time unit cost on the receipt line. That cost is historical and
 *    never rewrites the variant's cost.
 *  - Completing a purchase moves every remaining pending unit In air → Lost in
 *    air, atomically and exactly once.
 */

export type PurchaseLineSnapshot = {
  stockItemId: string;
  quantity: number;
  unitCost: string | null;
};

function canViewCosts(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('costs.view') || user.permissions.has('inventory.cost.view');
}

/** Ordered = received + pending + lost. Pending is the remainder. */
export function pendingOf(line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number }): number {
  return line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
}

export async function createPurchase(user: SessionUser, input: PurchaseInput): Promise<{ id: string; code: string }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.create')) {
    throw new ForbiddenError('You need the "purchases.create" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.create');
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
        destinationStoreId: null,
        quantity: line.orderedQuantity,
        type: 'PURCHASE_ORDER' as const,
        referenceType: 'Purchase',
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        referenceLineId: line.id,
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

export async function updatePurchase(user: SessionUser, input: PurchaseHeaderInput): Promise<void> {
  const showCosts = canViewCosts(user);
  await withTransaction(async (tx) => {
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: { id: true, version: true, status: true, code: true },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.version !== input.expectedVersion) throw new VersionConflictError('purchase');
    if (purchase.status === 'COMPLETE') throw new DomainError('A completed purchase cannot be edited.', 'INVALID_STATUS');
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
  });
}

/**
 * Makes sure the ordered, not-yet-received units of a purchase are In air.
 *
 * Every line of a purchase posts `Null → In air` when it is ordered, so a
 * receipt can move the units `In air → On hand`. Purchases that predate the
 * inventory-ledger policy (imported rows, or documents created by an older
 * build) have no such movement, which used to make them impossible to receive:
 * the receipt was refused with "Not enough stock in In air (business-wide)".
 *
 * The quantity actually in air is what the purchase's own movements say: units
 * that entered In air minus units that left it. Any gap against
 * `ordered − received − lost` is posted now, from Null, which is the bucket
 * that absorbs what the business declares into stock. This is a repair, so it
 * is written once and is idempotent: after it runs the ledger says In air for
 * exactly the pending quantity.
 */
async function ensurePurchaseInAir(tx: Tx, purchase: {
  id: string;
  code: string;
  lines: Array<{ id: string; stockItemId: string; orderedQuantity: number; receivedQuantity: number; lostQuantity: number }>;
}): Promise<number> {
  const movements = await tx.inventoryMovement.findMany({
    where: { referenceType: 'Purchase', referenceId: purchase.id, referenceLineId: { in: purchase.lines.map((line) => line.id) } },
    select: { stockItemId: true, referenceLineId: true, sourceBucket: true, destinationBucket: true, quantity: true },
  });
  const inAirByKey = new Map<string, number>();
  const key = (stockItemId: string, lineId: string | null) => `${stockItemId}:${lineId ?? ''}`;
  for (const movement of movements) {
    const k = key(movement.stockItemId, movement.referenceLineId);
    let delta = 0;
    if (movement.destinationBucket === 'IN_AIR') delta += movement.quantity;
    if (movement.sourceBucket === 'IN_AIR') delta -= movement.quantity;
    inAirByKey.set(k, (inAirByKey.get(k) ?? 0) + delta);
  }

  const repairs: MovementInput[] = [];
  for (const line of purchase.lines) {
    const pending = pendingOf(line);
    if (pending <= 0) continue;
    const alreadyInAir = inAirByKey.get(key(line.stockItemId, line.id)) ?? 0;
    if (alreadyInAir >= pending) continue;
    repairs.push({
      stockItemId: line.stockItemId,
      sourceBucket: 'NULL',
      destinationBucket: 'IN_AIR',
      sourceStoreId: null,
      destinationStoreId: null,
      quantity: pending - alreadyInAir,
      type: 'PURCHASE_ORDER',
      referenceType: 'Purchase',
      referenceId: purchase.id,
      referenceNumber: purchase.code,
      referenceLineId: line.id,
      reason: 'Purchase opened before the ledger policy: ordered units restored to In air',
    });
  }
  if (repairs.length === 0) return 0;
  await applyMovements(tx, repairs, { referenceLabel: purchase.code, isSystem: true });
  return repairs.reduce((sum, movement) => sum + movement.quantity, 0);
}

export type ReceiptResult = { receiptId: string; code: string; overReceived: boolean };

/**
 * Receives quantity at any store. Over-receipt needs `purchases.receive_over`
 * and a reason; a receipt never changes the ordered quantity.
 */
export async function receivePurchase(canReceiveOver: boolean, user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiptResult> {
  if (!user.isAdministrator && !user.permissions.has('purchases.receive')) {
    throw new ForbiddenError('You need the "purchases.receive" permission.');
  }
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the receiving store.');
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active receiving store.');

    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        lines: { select: { id: true, stockItemId: true, orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true, snapshotSku: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.status === 'COMPLETE') throw new DomainError('This purchase is already complete.', 'INVALID_STATUS');

    // Purchases created before the ledger policy never posted their In-air leg;
    // bring them in line before the receipt debits that bucket.
    await ensurePurchaseInAir(tx, purchase);

    const requested = input.lines.filter((line) => line.quantity > 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one received quantity.');

    let overReceived = false;
    const movements: Parameters<typeof applyMovements>[1] = [];
    const receiptLines: Array<{ purchaseLineId: string; stockItemId: string; quantity: number; unitCost: Prisma.Decimal; lineTotal: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];

    for (const line of requested) {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt lines no longer belongs to this purchase.');
      const pending = pendingOf(purchaseLine);
      if (line.quantity > pending) {
        if (!canReceiveOver) {
          throw new DomainError(`Receiving ${line.quantity} would exceed the ordered ${purchaseLine.orderedQuantity} (received ${purchaseLine.receivedQuantity}, lost ${purchaseLine.lostQuantity}). You need the "purchases.receive_over" permission.`, 'OVER_RECEIPT');
        }
        if (!input.overReceiptReason || input.overReceiptReason.trim().length < 5) {
          throw new ValidationError('A reason is required when receiving above the ordered quantity.', { overReceiptReason: ['Provide a reason of at least 5 characters'] });
        }
        overReceived = true;
      }
      const unitCost = dec(line.unitCost ?? purchaseLine.unitCost ?? 0);
      if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
      movements.push({
        stockItemId: purchaseLine.stockItemId,
        sourceBucket: 'IN_AIR',
        destinationBucket: 'ON_HAND',
        sourceStoreId: null,
        destinationStoreId: store.id,
        quantity: line.quantity,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'Purchase',
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        referenceLineId: purchaseLine.id,
        reason: `Received at ${store.name}`,
      });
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
        storeId: store.id,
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
            unitCost: line.unitCost,
            lineTotal: line.lineTotal,
            snapshotTitle: line.snapshotTitle,
            snapshotSku: line.snapshotSku,
          })),
        },
      },
      select: { id: true, code: true },
    });

    // The movement only needs to exist for the pending units; an over-receipt
    // creates stock that was never In air, so it is booked against Null instead.
    const adjusted = movements.map((movement) => {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === movement.referenceLineId)!;
      const receivedFromAir = Math.min(movement.quantity, pendingOf(purchaseLine));
      const overQuantity = movement.quantity - receivedFromAir;
      return { movement, receivedFromAir, overQuantity };
    });
    const finalMovements: Parameters<typeof applyMovements>[1] = [];
    for (const { movement, receivedFromAir, overQuantity } of adjusted) {
      if (receivedFromAir > 0) finalMovements.push({ ...movement, quantity: receivedFromAir });
      if (overQuantity > 0) {
        finalMovements.push({
          ...movement,
          sourceBucket: 'NULL',
          quantity: overQuantity,
          reason: `Over-receipt beyond the ordered quantity: ${input.overReceiptReason ?? ''}`.slice(0, 500),
        });
      }
    }
    await applyMovements(tx, finalMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });

    for (const line of receiptLines) {
      await tx.purchaseLine.update({ where: { id: line.purchaseLineId }, data: { receivedQuantity: { increment: line.quantity } } });
    }
    await refreshPurchaseStatus(tx, purchase.id);

    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: overReceived ? 'PURCHASE_RECEIVED_OVER' : 'PURCHASE_RECEIVED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: store.id,
      reason: overReceived ? input.overReceiptReason : null,
      afterData: { receipt: receipt.code, lines: receiptLines.map((line) => ({ sku: line.snapshotSku, quantity: line.quantity, cost: line.unitCost.toString() })) },
    });
    return { receiptId: receipt.id, code: receipt.code, overReceived };
  });
}

/** Recomputes Partially received / Complete from the line invariants. */
async function refreshPurchaseStatus(tx: Tx, purchaseId: string): Promise<PurchaseStatus> {
  const lines = await tx.purchaseLine.findMany({ where: { purchaseId }, select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true } });
  const anyReceived = lines.some((line) => line.receivedQuantity > 0);
  const allAccounted = lines.every((line) => pendingOf(line) === 0);
  const next: PurchaseStatus = allAccounted && anyReceived ? 'COMPLETE' : anyReceived ? 'PARTIALLY_RECEIVED' : 'PENDING';
  await tx.purchase.update({ where: { id: purchaseId }, data: { status: next, version: { increment: 1 } } });
  return next;
}

/**
 * Completes a purchase: every remaining pending unit becomes Lost in air in one
 * atomic step, exactly once. Repeat calls are idempotent at the header level.
 */
export async function completePurchase(user: SessionUser, input: { purchaseId: string; reason?: string | null; idempotencyKey?: string | null }): Promise<{ lost: number; alreadyComplete: boolean }> {
  if (!user.isAdministrator && !user.permissions.has('purchases.complete')) {
    throw new ForbiddenError('You need the "purchases.complete" permission.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.complete');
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
    if (purchase.status === 'COMPLETE') {
      if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
      return { lost: 0, alreadyComplete: true };
    }

    // A pre-policy purchase has no In air to write off; restore the leg first.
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
          sourceStoreId: null,
          destinationStoreId: null,
          quantity: line.pending,
          type: 'PURCHASE_COMPLETION' as const,
          referenceType: 'Purchase',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          referenceLineId: line.id,
          reason: input.reason ?? 'Purchase completed; remaining quantity recorded as lost in air',
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: purchase.code },
      );
      for (const line of pendingLines) {
        await tx.purchaseLine.update({ where: { id: line.id }, data: { lostQuantity: { increment: line.pending } } });
      }
    }

    const claimed = await tx.purchase.updateMany({
      where: { id: purchase.id, status: { not: 'COMPLETE' } },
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

export async function getPurchaseDetail(id: string) {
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
          lines: { select: { id: true, quantity: true, unitCost: true, lineTotal: true, snapshotSku: true, snapshotTitle: true } },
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
        lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true } },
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
