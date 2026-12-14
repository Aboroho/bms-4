import 'server-only';

import { prisma } from '@/lib/db';
import type { Bucket } from '@/features/inventory/buckets';

/**
 * Inventory reconciliation.
 *
 * Balances are projections of the movement ledger. This service rebuilds every
 * projected balance from the ledger (sum of inflows minus outflows since the
 * beginning) and compares it with the stored balance row.
 *
 * The invariant that makes the rebuild valid: every store's every bucket must
 * reconcile from zero, i.e. the first time stock enters a store bucket it comes
 * from NULL or a vendor bucket. There are no opening balances.
 */

export type BalanceCheck = {
  variantId: string;
  sku: string;
  scope: 'BUSINESS' | 'STORE';
  storeId: string | null;
  storeName: string | null;
  bucket: Bucket;
  stored: number;
  expected: number;
  difference: number;
};

export type ReconciliationReport = {
  checked: number;
  mismatches: BalanceCheck[];
  negativeBalances: BalanceCheck[];
  totalVariants: number;
  runAt: string;
};

export async function reconcileInventory(options: { variantIds?: string[]; limit?: number } = {}): Promise<ReconciliationReport> {
  const limit = Math.min(5000, Math.max(100, options.limit ?? 2000));
  const variants = await prisma.productVariant.findMany({
    where: options.variantIds?.length ? { id: { in: options.variantIds } } : undefined,
    select: { id: true, sku: true },
    take: limit,
    orderBy: { sku: 'asc' },
  });
  const variantIds = variants.map((variant) => variant.id);
  if (variantIds.length === 0) {
    return { checked: 0, mismatches: [], negativeBalances: [], totalVariants: 0, runAt: new Date().toISOString() };
  }
  const skuOf = new Map(variants.map((variant) => [variant.id, variant.sku]));

  const [businessRows, storeRows, storeNames] = await Promise.all([
    prisma.businessBalance.findMany({ where: { variantId: { in: variantIds } } }),
    prisma.storeBalance.findMany({ where: { variantId: { in: variantIds } } }),
    prisma.store.findMany({ select: { id: true, name: true } }),
  ]);
  const nameOf = new Map(storeNames.map((store) => [store.id, store.name]));

  // Expected projections, rebuilt from the ledger with grouped SQL so the whole
  // inventory is never pulled into memory.
  const businessDelta = new Map<string, number>();
  const storeDelta = new Map<string, number>();
  const [inflowBusiness, outflowBusiness, inflowStore, outflowStore] = await Promise.all([
    prisma.inventoryMovement.groupBy({
      by: ['toVariantId', 'toBucket'],
      where: { toVariantId: { in: variantIds }, toStoreId: null },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['variantId', 'fromBucket'],
      where: { variantId: { in: variantIds }, fromStoreId: null },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['toVariantId', 'toStoreId', 'toBucket'],
      where: { toVariantId: { in: variantIds }, toStoreId: { not: null } },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['variantId', 'fromStoreId', 'fromBucket'],
      where: { variantId: { in: variantIds }, fromStoreId: { not: null } },
      _sum: { quantity: true },
    }),
  ]);
  const bump = (map: Map<string, number>, key: string, amount: number) => map.set(key, (map.get(key) ?? 0) + amount);
  for (const row of inflowBusiness) bump(businessDelta, `${row.toVariantId}|${row.toBucket}`, row._sum.quantity ?? 0);
  for (const row of outflowBusiness) bump(businessDelta, `${row.variantId}|${row.fromBucket}`, -(row._sum.quantity ?? 0));
  for (const row of inflowStore) bump(storeDelta, `${row.toVariantId}|${row.toStoreId}|${row.toBucket}`, row._sum.quantity ?? 0);
  for (const row of outflowStore) bump(storeDelta, `${row.variantId}|${row.fromStoreId}|${row.fromBucket}`, -(row._sum.quantity ?? 0));

  const mismatches: BalanceCheck[] = [];
  const negativeBalances: BalanceCheck[] = [];
  let checked = 0;
  for (const row of businessRows) {
    checked += 1;
    const expected = businessDelta.get(`${row.variantId}|${row.bucket}`) ?? 0;
    if (expected !== row.quantity) {
      mismatches.push({
        variantId: row.variantId,
        sku: skuOf.get(row.variantId) ?? row.variantId,
        scope: 'BUSINESS',
        storeId: null,
        storeName: null,
        bucket: row.bucket as Bucket,
        stored: row.quantity,
        expected,
        difference: row.quantity - expected,
      });
    }
    // NULL is the imaginary balancing bucket: it is *expected* to be negative.
    // Only a negative real bucket is an integrity problem.
    if (row.quantity < 0 && row.bucket !== 'NULL') {
      negativeBalances.push({
        variantId: row.variantId,
        sku: skuOf.get(row.variantId) ?? row.variantId,
        scope: 'BUSINESS',
        storeId: null,
        storeName: null,
        bucket: row.bucket as Bucket,
        stored: row.quantity,
        expected,
        difference: row.quantity - expected,
      });
    }
  }
  for (const row of storeRows) {
    checked += 1;
    const expected = storeDelta.get(`${row.variantId}|${row.storeId}|${row.bucket}`) ?? 0;
    if (expected !== row.quantity) {
      mismatches.push({
        variantId: row.variantId,
        sku: skuOf.get(row.variantId) ?? row.variantId,
        scope: 'STORE',
        storeId: row.storeId,
        storeName: nameOf.get(row.storeId) ?? row.storeId,
        bucket: row.bucket as Bucket,
        stored: row.quantity,
        expected,
        difference: row.quantity - expected,
      });
    }
    if (row.quantity < 0) {
      negativeBalances.push({
        variantId: row.variantId,
        sku: skuOf.get(row.variantId) ?? row.variantId,
        scope: 'STORE',
        storeId: row.storeId,
        storeName: nameOf.get(row.storeId) ?? row.storeId,
        bucket: row.bucket as Bucket,
        stored: row.quantity,
        expected,
        difference: row.quantity - expected,
      });
    }
  }

  return {
    checked,
    mismatches,
    negativeBalances,
    totalVariants: variants.length,
    runAt: new Date().toISOString(),
  };
}

export type MovementPage = {
  rows: Array<{
    id: string;
    createdAt: Date;
    variantId: string;
    sku: string;
    productTitle: string;
    variantLabel: string | null;
    fromBucket: string;
    toBucket: string;
    fromStoreName: string | null;
    toStoreName: string | null;
    quantity: number;
    referenceType: string;
    referenceNumber: string | null;
    referenceId: string;
    reason: string;
    actorName: string;
    isSystem: boolean;
    reversalOfId: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
};

export async function listMovements(filters: {
  variantId?: string;
  storeId?: string | null;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}): Promise<MovementPage> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const where: Record<string, unknown> = {};
  if (filters.variantId) where.variantId = filters.variantId;
  if (filters.storeId) where.OR = [{ fromStoreId: filters.storeId }, { toStoreId: filters.storeId }];
  if (filters.from || filters.to) {
    const createdAt: Record<string, Date> = {};
    if (filters.from) createdAt.gte = new Date(`${filters.from}T00:00:00Z`);
    if (filters.to) createdAt.lt = new Date(new Date(`${filters.to}T00:00:00Z`).getTime() + 24 * 60 * 60 * 1000);
    where.createdAt = createdAt;
  }
  const [rows, total] = await Promise.all([
    prisma.inventoryMovement.findMany({
      where,
      include: {
        variant: { select: { sku: true, label: true, product: { select: { title: true } } } },
        fromStore: { select: { name: true } },
        toStore: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.inventoryMovement.count({ where }),
  ]);
  return {
    rows: rows.map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      variantId: row.variantId,
      sku: row.variant.sku,
      productTitle: row.variant.product.title,
      variantLabel: row.variant.label,
      fromBucket: row.fromBucket,
      toBucket: row.toBucket,
      fromStoreName: row.fromStore?.name ?? null,
      toStoreName: row.toStore?.name ?? null,
      quantity: row.quantity,
      referenceType: row.referenceType,
      referenceNumber: row.referenceNumber,
      referenceId: row.referenceId,
      reason: row.reason,
      actorName: row.actorName,
      isSystem: row.isSystem,
      reversalOfId: row.reversalOfId,
    })),
    total,
    page,
    pageSize,
  };
}
