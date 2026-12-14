import 'server-only';

import type { InventoryBucket } from '@prisma/client';
import { prisma } from '@/lib/db';
import { BUCKET_LABELS, MOVEMENT_TYPE_LABELS } from '@/features/inventory/types';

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

/** Signature the movement screens call: `(filters)` (bucket list + actor optional). */
export type MovementListFilters = MovementFilters & {
  bucket?: string | InventoryBucket | null;
  actorId?: string | null;
  includeReservations?: boolean;
};

export async function listMovements(filters: MovementFilters & { actorId?: string | null }) {
  const conditions: Record<string, unknown>[] = [];
  if (filters.stockItemId) conditions.push({ stockItemId: filters.stockItemId });
  if (filters.storeId) {
    conditions.push({ OR: [{ sourceStoreId: filters.storeId }, { destinationStoreId: filters.storeId }] });
  }
  if (filters.bucket) conditions.push({ OR: [{ sourceBucket: filters.bucket }, { destinationBucket: filters.bucket }] });
  if (filters.movementType) conditions.push({ movementType: filters.movementType });
  if (filters.referenceType) conditions.push({ referenceType: filters.referenceType });
  if (filters.referenceId) conditions.push({ referenceId: filters.referenceId });
  if (filters.actorId) conditions.push({ actorId: filters.actorId });
  if (filters.q) {
    conditions.push({
      OR: [
        { referenceNumber: { contains: filters.q } },
        { reason: { contains: filters.q } },
        { stockItem: { is: { sku: { contains: filters.q } } } },
        { stockItem: { is: { title: { contains: filters.q } } } },
      ],
    });
  }
  const where = conditions.length > 0 ? { AND: conditions } : {};

  const [rows, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      skip: (filters.page - 1) * filters.pageSize,
      take: filters.pageSize,
      orderBy: { createdAt: 'desc' },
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
        createdAt: true,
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
      product: { select: { title: true, baseSku: true, primaryImage: true } },
      variant: {
        select: {
          label: true,
          cost: true,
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
    unitCost: item.variant?.cost ?? null,
  };
}

/** Distinct actors that appear in one variant's ledger, for the filter. */
export async function movementActors(stockItemId: string) {
  const rows = await prisma.inventoryMovement.groupBy({ by: ['actorId', 'actorName'], where: { stockItemId, actorId: { not: null } } });
  return rows
    .filter((row) => row.actorId)
    .map((row) => ({ id: row.actorId!, name: row.actorName ?? 'Staff' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Stores a movement can be filtered by. */
export async function movementStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

/** Per-variant history used by the inventory drill-down. */
export async function recentMovements(stockItemId: string, take = 15) {
  return prisma.inventoryMovement.findMany({
    where: { stockItemId },
    orderBy: { createdAt: 'desc' },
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
  const [balances, inbound, outbound] = await Promise.all([
    prisma.inventoryBalance.findMany({
      where: options.storeId ? { OR: [{ storeId: options.storeId }, { storeId: null }] } : {},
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
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId', 'sourceBucket', 'sourceStoreId'],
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
  return { checked: balances.length, mismatches: rows };
}
