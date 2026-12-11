import 'server-only';

import { prisma } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import type { MovementType, StockBucket } from '@prisma/client';

/**
 * Variant movement history (spec 4.2). Rows are the immutable ledger: nothing
 * here can be edited or deleted, a mistake is corrected by a further movement.
 *
 * Reservation and Reservation Release rows do not change on-hand, so they are
 * hidden unless the reader explicitly turns them on.
 */
const RESERVATION_TYPES: MovementType[] = ['RESERVATION', 'RESERVATION_RELEASE'];

/** Spec 4.2 movement type labels, in the ledger's own vocabulary. */
export const MOVEMENT_LABELS: Record<MovementType, string> = {
  PURCHASE_RECEIPT: 'Purchase Receipt',
  SALE: 'Order Dispatch',
  SALE_RETURN: 'Sale Return',
  RETURN_RECEIPT: 'Return Receipt',
  INSPECTION_RESTOCK: 'Inspection Restock',
  INSPECTION_DAMAGE: 'Inspection Damaged',
  ADJUSTMENT_IN: 'Adjustment',
  ADJUSTMENT_OUT: 'Adjustment',
  DAMAGE_WRITE_OFF: 'Damaged Write-off',
  TRANSFER_OUT: 'Transfer Out',
  TRANSFER_IN: 'Transfer In',
  RESERVATION: 'Reservation',
  RESERVATION_RELEASE: 'Reservation Release',
  EXCHANGE_OUT: 'Exchange Receipt',
  EXCHANGE_GOODS_RECEIVED: 'Exchange Goods Received',
  DELIVERY_REVERSAL: 'Return/Exchange Delivery Reversal',
};

export const BUCKET_LABELS: Record<StockBucket, string> = {
  SELLABLE: 'On-hand',
  PENDING_INSPECTION: 'Pending Inspection',
  DAMAGED: 'Damaged',
};

export async function getMovementContext(stockItemId: string) {
  const stockItem = await prisma.stockItem.findUnique({
    where: { id: stockItemId },
    select: {
      id: true,
      sku: true,
      title: true,
      variantLabel: true,
      averageCost: true,
      productId: true,
      variant: {
        select: {
          purchaseCost: true,
          attributes: { select: { attributeValue: { select: { value: true } } } },
          product: { select: { title: true } },
        },
      },
      product: { select: { title: true } },
      stockBalances: {
        select: { onHand: true, reserved: true, pendingInspection: true, damaged: true, storeId: true },
      },
    },
  });
  if (!stockItem) throw new DomainError('Stock item not found.', 'NOT_FOUND');

  const inTransit = await prisma.transferLine.aggregate({
    where: { stockItemId, transfer: { status: 'IN_TRANSIT' } },
    _sum: { quantity: true },
  });

  const totals = stockItem.stockBalances.reduce(
    (acc, balance) => ({
      onHand: acc.onHand + balance.onHand,
      reserved: acc.reserved + balance.reserved,
      pendingInspection: acc.pendingInspection + balance.pendingInspection,
      damaged: acc.damaged + balance.damaged,
    }),
    { onHand: 0, reserved: 0, pendingInspection: 0, damaged: 0 },
  );

  return {
    id: stockItem.id,
    productId: stockItem.productId,
    // A regular product has no variant row, so fall back to the product title.
    productTitle: stockItem.variant?.product.title ?? stockItem.product.title,
    variantLabel: stockItem.variantLabel,
    sku: stockItem.sku,
    attributes: stockItem.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
    purchaseCost: stockItem.variant?.purchaseCost ?? null,
    averageCost: stockItem.averageCost,
    balances: {
      onHand: totals.onHand,
      reserved: totals.reserved,
      available: totals.onHand - totals.reserved,
      pendingInspection: totals.pendingInspection,
      damaged: totals.damaged,
      inTransit: inTransit._sum.quantity ?? 0,
    },
  };
}

export async function listMovements(params: {
  stockItemId: string;
  storeId?: string;
  bucket?: string;
  movementType?: string;
  from?: string;
  to?: string;
  actorId?: string;
  includeReservations: boolean;
  page: number;
  pageSize: number;
}) {
  const where = {
    stockItemId: params.stockItemId,
    ...(params.storeId ? { storeId: params.storeId } : {}),
    ...(params.bucket ? { bucket: params.bucket as StockBucket } : {}),
    ...(params.movementType ? { movementType: params.movementType as MovementType } : {}),
    ...(params.actorId ? { actorId: params.actorId } : {}),
    ...(params.from || params.to
      ? {
          createdAt: {
            ...(params.from ? { gte: new Date(`${params.from}T00:00:00.000Z`) } : {}),
            ...(params.to ? { lte: new Date(`${params.to}T23:59:59.999Z`) } : {}),
          },
        }
      : {}),
    ...(params.includeReservations ? {} : { movementType: params.movementType ? (params.movementType as MovementType) : { notIn: RESERVATION_TYPES } }),
  };

  const [rows, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        bucket: true,
        quantity: true,
        balanceAfter: true,
        movementType: true,
        referenceType: true,
        referenceId: true,
        referenceNumber: true,
        reason: true,
        note: true,
        actorName: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
    prisma.inventoryMovement.count({ where }),
  ]);

  // Resolve a link target for each reference so the table can point at the
  // order, purchase, transfer or adjustment that caused the movement.
  const links = new Map<string, string>();
  for (const row of rows) {
    if (!row.referenceId || !row.referenceType) continue;
    const prefix =
      row.referenceType === 'Order'
        ? '/orders/'
        : row.referenceType === 'Purchase'
          ? '/purchases/'
          : row.referenceType === 'Transfer'
            ? '/transfers/'
            : row.referenceType === 'InventoryAdjustment'
              ? '/inventory/adjustments/'
              : null;
    if (prefix) links.set(row.id, `${prefix}${row.referenceId}`);
  }

  return {
    rows: rows.map((row) => ({ ...row, href: links.get(row.id) ?? null })),
    total,
  };
}

/** Stores offered by the movement filters. */
export async function movementStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

/** Distinct actors seen on this item, for the User filter. */
export async function movementActors(stockItemId: string) {
  const rows = await prisma.inventoryMovement.findMany({
    where: { stockItemId, actorId: { not: null } },
    distinct: ['actorId'],
    select: { actorId: true, actorName: true },
  });
  return rows.filter((row): row is { actorId: string; actorName: string | null } => Boolean(row.actorId));
}
