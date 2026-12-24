import 'server-only';

import type { InventoryBucket } from '@prisma/client';
import { prisma } from '@/lib/db';
import { BUCKET_LABELS, MOVEMENT_TYPE_LABELS } from '@/features/inventory/domain/types';
import { can } from '@/lib/auth/authorize';

/**
 * Inventory movement history and reconciliation (policy §5.3, §17).
 *
 * The ledger is append-only; these helpers only read it. Everything is paginated
 * and server-filtered so a variant with years of history never lands in the
 * browser in one query.
 */

/** Labels used by the movement screens; kept next to the read model. */
export const MOVEMENT_LABELS = MOVEMENT_TYPE_LABELS;
export { BUCKET_LABELS };

export type MovementFilters = {
  storeId?: string | null;
  /** Optional allowlist when the caller can see several stores at once. */
  storeIds?: string[];
  stockItemId?: string | null;
  bucket?: string | null;
  movementType?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  q?: string;
  page: number;
  pageSize: number;
};

export type Movement = Awaited<ReturnType<typeof listMovements>>['rows'][number];

/**
 * The document line a movement came from, ready to link (policy §2.2: "from any
 * movement open the document line"). Exactly one typed line id is set.
 */
export type MovementLineLink = {
  kind: 'ORDER' | 'PURCHASE' | 'ADJUSTMENT' | 'TRANSFER';
  lineId: string;
  label: string;
  href: string;
};

const MOVEMENT_LINE_SELECT = {
  orderLineId: true,
  orderLine: { select: { orderId: true, order: { select: { code: true } } } },
  purchaseLineId: true,
  purchaseLine: { select: { purchaseId: true, snapshotSku: true, purchase: { select: { code: true } } } },
  receiptLineId: true,
  receiptLine: { select: { snapshotSku: true, receipt: { select: { id: true, code: true, purchaseId: true, purchase: { select: { code: true } } } } } },
  adjustmentLineId: true,
  adjustmentLine: { select: { adjustmentId: true, adjustment: { select: { code: true } } } },
  transferLineId: true,
  transferLine: { select: { transferId: true, snapshotSku: true, transfer: { select: { code: true } } } },
} as const;

type MovementLineSource = {
  orderLineId: string | null;
  orderLine: { orderId: string; order: { code: string } } | null;
  purchaseLineId: string | null;
  purchaseLine: { purchaseId: string; snapshotSku: string; purchase: { code: string } } | null;
  receiptLineId: string | null;
  receiptLine: {
    snapshotSku: string;
    receipt: { id: string; code: string; purchaseId: string; purchase: { code: string } };
  } | null;
  adjustmentLineId: string | null;
  adjustmentLine: { adjustmentId: string; adjustment: { code: string } } | null;
  transferLineId: string | null;
  transferLine: { transferId: string; snapshotSku: string; transfer: { code: string } } | null;
};

export function movementLineLink(row: MovementLineSource | null | undefined): MovementLineLink | null {
  if (!row) return null;
  if (row.orderLineId && row.orderLine) {
    return { kind: 'ORDER', lineId: row.orderLineId, label: row.orderLine.order.code, href: `/orders/${row.orderLine.orderId}` };
  }
  if (row.receiptLineId && row.receiptLine) {
    return {
      kind: 'PURCHASE',
      lineId: row.receiptLineId,
      label: `${row.receiptLine.receipt.purchase.code} · ${row.receiptLine.receipt.code}`,
      href: `/purchases/${row.receiptLine.receipt.purchaseId}`,
    };
  }
  if (row.purchaseLineId && row.purchaseLine) {
    return { kind: 'PURCHASE', lineId: row.purchaseLineId, label: row.purchaseLine.purchase.code, href: `/purchases/${row.purchaseLine.purchaseId}` };
  }
  if (row.adjustmentLineId && row.adjustmentLine) {
    return { kind: 'ADJUSTMENT', lineId: row.adjustmentLineId, label: row.adjustmentLine.adjustment.code, href: `/inventory/adjustments?adjustment=${row.adjustmentLine.adjustmentId}` };
  }
  if (row.transferLineId && row.transferLine) {
    return { kind: 'TRANSFER', lineId: row.transferLineId, label: row.transferLine.transfer.code, href: `/transfers/${row.transferLine.transferId}` };
  }
  return null;
}

/** Signature the movement screens call: `(filters)` (bucket list + actor optional). */
export type MovementListFilters = MovementFilters & {
  bucket?: string | InventoryBucket | null;
  actorId?: string | null;
  includeReservations?: boolean;
};

export async function listMovements(filters: MovementFilters & { actorId?: string | null }) {
  if (!filters.storeId && filters.storeIds?.length === 0) return { rows: [], total: 0 };
  const conditions: Record<string, unknown>[] = [];
  if (filters.stockItemId) conditions.push({ stockItemId: filters.stockItemId });
  if (filters.storeId) {
    conditions.push({ OR: [{ sourceStoreId: filters.storeId }, { destinationStoreId: filters.storeId }] });
  } else if (filters.storeIds) {
    conditions.push({ OR: [{ sourceStoreId: { in: filters.storeIds } }, { destinationStoreId: { in: filters.storeIds } }] });
  }
  if (filters.bucket) conditions.push({ OR: [{ sourceBucket: filters.bucket }, { destinationBucket: filters.bucket }] });
  if (filters.movementType) conditions.push({ movementType: filters.movementType });
  if (filters.referenceType) conditions.push({ referenceType: filters.referenceType });
  if (filters.referenceId) conditions.push({ referenceId: filters.referenceId });
  if (filters.actorId) conditions.push({ actorId: filters.actorId });
  if (filters.q) {
    conditions.push({
      OR: [
        { referenceNumber: { contains: filters.q, mode: 'insensitive' } },
        { reason: { contains: filters.q, mode: 'insensitive' } },
        { stockItem: { is: { sku: { contains: filters.q, mode: 'insensitive' } } } },
        { stockItem: { is: { title: { contains: filters.q, mode: 'insensitive' } } } },
      ],
    });
  }
  const where = conditions.length > 0 ? { AND: conditions } : {};

  const [rows, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      skip: (filters.page - 1) * filters.pageSize,
      take: filters.pageSize,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        quantity: true,
        sourceBucket: true,
        destinationBucket: true,
        movementType: true,
        referenceType: true,
        referenceId: true,
        referenceNumber: true,
        reason: true,
        actorName: true,
        isSystem: true,
        reversesMovementId: true,
        operationId: true,
        createdAt: true,
        ...MOVEMENT_LINE_SELECT,
        sourceStore: { select: { id: true, name: true } },
        destinationStore: { select: { id: true, name: true } },
        stockItem: { select: { id: true, sku: true, title: true, variantLabel: true } },
      },
    }),
    prisma.inventoryMovement.count({ where }),
  ]);
  return { rows, total };
}

/** The stock item, its product and current labels, for the movement drill-down header. */
export async function getMovementContext(stockItemId: string) {
  const item = await prisma.stockItem.findUnique({
    where: { id: stockItemId },
    select: {
      id: true,
      sku: true,
      title: true,
      variantLabel: true,
      imageUrl: true,
      productId: true,
      currentCost: true,
      product: { select: { title: true, baseSku: true, primaryImage: true } },
      variant: {
        select: {
          label: true,
          attributes: { select: { attributeValue: { select: { value: true } } } },
        },
      },
    },
  });
  if (!item) return null;
  return {
    stockItemId: item.id,
    sku: item.sku,
    title: item.title,
    variantLabel: item.variant?.label ?? item.variantLabel,
    attributes: item.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
    imageUrl: item.imageUrl ?? item.product.primaryImage,
    productId: item.productId,
    productTitle: item.product.title,
    baseSku: item.product.baseSku,
    unitCost: item.currentCost,
  };
}

/** Distinct actors that appear in one variant's ledger, for the filter. */
export async function movementActors(stockItemId: string, storeId?: string | null, storeIds?: string[]) {
  if (!storeId && storeIds?.length === 0) return [];
  const storeScope = storeId
    ? { OR: [{ sourceStoreId: storeId }, { destinationStoreId: storeId }] }
    : storeIds
      ? { OR: [{ sourceStoreId: { in: storeIds } }, { destinationStoreId: { in: storeIds } }] }
      : {};
  const rows = await prisma.inventoryMovement.groupBy({
    by: ['actorId', 'actorName'],
    where: {
      stockItemId,
      actorId: { not: null },
      ...storeScope,
    },
  });
  return rows
    .filter((row) => row.actorId)
    .map((row) => ({ id: row.actorId!, name: row.actorName ?? 'Staff' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Stores a movement can be filtered by. */
export async function movementStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true, deletedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

/** Per-variant history used by the inventory drill-down. */
export async function recentMovements(stockItemId: string, take = 15, storeId?: string | null) {
  return prisma.inventoryMovement.findMany({
    where: {
      stockItemId,
      ...(storeId ? { OR: [{ sourceStoreId: storeId }, { destinationStoreId: storeId }] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: {
      id: true,
      quantity: true,
      sourceBucket: true,
      destinationBucket: true,
      movementType: true,
      referenceType: true,
      referenceId: true,
      referenceNumber: true,
      sourceStore: { select: { name: true } },
      destinationStore: { select: { name: true } },
      createdAt: true,
    },
  });
}

/**
 * Compares every balance against the ledger that produced it.
 *
 * Position is the sum of everything that entered a bucket minus everything that
 * left it. A non-zero difference means a balance was written without a movement
 * (or the contrary), which the movement service forbids — so any finding is a
 * real integrity incident and must be investigated, never "corrected" silently.
 */
export type ReconciliationRow = {
  stockItemId: string;
  sku: string;
  title: string;
  bucket: string;
  storeId: string | null;
  storeName: string | null;
  balance: number;
  ledger: number;
  difference: number;
};

export async function reconcileInventory(options: { storeId?: string | null; limit?: number } = {}) {
  /*
   * Policy §6: reconciliation compares stored balances with the movement sums.
   * Null never enters the comparison, because it is a black hole with no balance
   * to check: every Null-side leg is simply the counterpart of a real one.
   */
  const [balances, inbound, outbound] = await Promise.all([
    prisma.inventoryBalance.findMany({
      where: {
        bucket: { not: 'NULL' },
        ...(options.storeId ? { storeId: options.storeId } : {}),
      },
      select: {
        stockItemId: true,
        bucket: true,
        storeId: true,
        quantity: true,
        store: { select: { name: true } },
        stockItem: { select: { sku: true, title: true } },
      },
      take: options.limit ?? 5000,
    }),
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId', 'destinationBucket', 'destinationStoreId'],
      where: {
        destinationBucket: { not: 'NULL' },
        ...(options.storeId ? { destinationStoreId: options.storeId } : {}),
      },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId', 'sourceBucket', 'sourceStoreId'],
      where: {
        sourceBucket: { not: 'NULL' },
        ...(options.storeId ? { sourceStoreId: options.storeId } : {}),
      },
      _sum: { quantity: true },
    }),
  ]);

  const position = new Map<string, number>();
  const key = (stockItemId: string, bucket: string, storeId: string | null) => `${stockItemId}|${bucket}|${storeId ?? ''}`;
  for (const row of inbound) {
    const k = key(row.stockItemId, row.destinationBucket, row.destinationStoreId);
    position.set(k, (position.get(k) ?? 0) + (row._sum.quantity ?? 0));
  }
  for (const row of outbound) {
    const k = key(row.stockItemId, row.sourceBucket, row.sourceStoreId);
    position.set(k, (position.get(k) ?? 0) - (row._sum.quantity ?? 0));
  }

  const rows: ReconciliationRow[] = [];
  for (const balance of balances) {
    const ledger = position.get(key(balance.stockItemId, balance.bucket, balance.storeId)) ?? 0;
    if (ledger !== balance.quantity) {
      rows.push({
        stockItemId: balance.stockItemId,
        sku: balance.stockItem.sku,
        title: balance.stockItem.title,
        bucket: balance.bucket,
        storeId: balance.storeId,
        storeName: balance.store?.name ?? null,
        balance: balance.quantity,
        ledger,
        difference: balance.quantity - ledger,
      });
    }
  }
  const balanceKeys = new Set(balances.map((balance) => key(balance.stockItemId, balance.bucket, balance.storeId)));
  for (const [k, ledger] of position) {
    if (balanceKeys.has(k) || ledger === 0) continue;
    const [stockItemId, bucket, storeId] = k.split('|');
    rows.push({
      stockItemId: stockItemId!,
      sku: '—',
      title: 'Variant has ledger history but no balance row',
      bucket: bucket!,
      storeId: storeId || null,
      storeName: null,
      balance: 0,
      ledger,
      difference: -ledger,
    });
  }
  const limit = Math.max(0, options.limit ?? 5000);
  return { checked: balances.length, mismatchCount: rows.length, mismatches: rows.slice(0, limit), truncated: rows.length > limit };
}

/** Ledger excerpt shown on the product detail page across every visible store. */
export async function getProductLedgerMovements(options: { stockItemIds: string[]; storeIds: string[]; take?: number }) {
  if (options.stockItemIds.length === 0 || options.storeIds.length === 0) return [];
  return prisma.inventoryMovement.findMany({
    where: {
      stockItemId: { in: options.stockItemIds },
      OR: [{ sourceStoreId: { in: options.storeIds } }, { destinationStoreId: { in: options.storeIds } }],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: options.take ?? 30,
    select: {
      id: true,
      movementType: true,
      quantity: true,
      sourceBucket: true,
      destinationBucket: true,
      reason: true,
      referenceNumber: true,
      createdAt: true,
      sourceStore: { select: { name: true } },
      destinationStore: { select: { name: true } },
      stockItem: { select: { sku: true } },
      actorName: true,
    },
  });
}
