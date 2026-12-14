import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertPermission } from '@/lib/authz';
import type { SessionUser } from '@/lib/auth/session';
import { balancesForVariants, type VariantBalances } from '@/features/inventory/movement-service';

/**
 * Inventory balance reads.
 *
 * Balances are never computed in the browser and never loaded in full: every
 * list is paginated and filtered in SQL. Availability is derived
 * (ON_HAND - BOOKED) from the projection, never stored as its own number, so it
 * cannot drift from the ledger.
 */

export type StockRow = {
  variantId: string;
  sku: string;
  barcode: string | null;
  productTitle: string;
  variantLabel: string;
  sellingPrice: string | null;
  purchaseCost: string | null;
  balances: VariantBalances;
};

export type StockFilters = {
  q?: string;
  /** Only return variants whose scoped store holds a positive quantity in this bucket. */
  bucket?: string;
  storeId?: string | null;
  page?: number;
  pageSize?: number;
  /** Show only rows with negative or zero availability. */
  lowStock?: boolean;
};

/** Buckets the stock list can filter by; a store bucket needs a store scope. */
const FILTERABLE_BUCKETS = new Set([
  'ON_HAND',
  'BOOKED',
  'INCOMING_TRANSIT',
  'OUTGOING_TRANSIT',
  'DAMAGED',
  'COMPLETE',
  'LOST',
  'IN_AIR',
  'LOST_IN_AIR',
  'NULL',
]);

export async function listStock(
  user: SessionUser,
  filters: StockFilters,
): Promise<{ rows: StockRow[]; total: number; page: number; pageSize: number }> {
  assertPermission(user, 'inventory.view');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const storeId = filters.storeId ?? null;
  const query = filters.q?.trim() ?? '';

  const where: Prisma.ProductVariantWhereInput = { isActive: true, product: { status: 'ACTIVE' } };
  if (query) {
    where.OR = [
      { sku: { contains: query } },
      { barcode: { contains: query } },
      { label: { contains: query } },
      { product: { title: { contains: query } } },
    ];
  }

  // A bucket filter constrains the *balance projection*, so it is applied with a
  // relation filter (an EXISTS subquery) rather than after fetching the page.
  const bucket = filters.bucket && FILTERABLE_BUCKETS.has(filters.bucket) ? filters.bucket : undefined;
  if (bucket === 'NULL' || bucket === 'IN_AIR' || bucket === 'LOST_IN_AIR') {
    where.businessBalances = { some: { bucket: bucket as never, quantity: { gt: 0 } } };
  } else if (bucket) {
    where.storeBalances = {
      some: { bucket: bucket as never, quantity: { gt: 0 }, ...(storeId ? { storeId } : {}) },
    };
  } else if (storeId) {
    // Scoped to one store: only variants that actually hold stock there, or are
    // in air for the business, are interesting on that store's list.
    where.OR = [...(where.OR ?? []), { storeBalances: { some: { storeId } } }, { businessBalances: { some: { quantity: { gt: 0 } } } }];
  }

  const [variants, total] = await Promise.all([
    prisma.productVariant.findMany({
      where,
      orderBy: { sku: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        sku: true,
        barcode: true,
        label: true,
        sellingPrice: true,
        purchaseCost: true,
        product: { select: { title: true } },
      },
    }),
    prisma.productVariant.count({ where }),
  ]);

  const balances = await balancesForVariants(
    variants.map((variant) => variant.id),
    storeId ? [storeId] : undefined,
  );

  const rows: StockRow[] = variants.map((variant) => ({
    variantId: variant.id,
    sku: variant.sku,
    barcode: variant.barcode,
    productTitle: variant.product.title,
    variantLabel: variant.label,
    sellingPrice: variant.sellingPrice ? variant.sellingPrice.toFixed(2) : null,
    purchaseCost: variant.purchaseCost ? variant.purchaseCost.toFixed(2) : null,
    balances:
      balances.get(variant.id) ??
      ({ variantId: variant.id, business: { NULL: 0, IN_AIR: 0, LOST_IN_AIR: 0 }, stores: {}, available: {} } satisfies VariantBalances),
  }));

  return { rows, total, page, pageSize };
}

/** One variant's balances plus its identifying header, for the detail page. */
export async function variantStock(user: SessionUser, variantId: string) {
  assertPermission(user, 'inventory.view');
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: {
      id: true,
      sku: true,
      barcode: true,
      label: true,
      sellingPrice: true,
      purchaseCost: true,
      isActive: true,
      product: { select: { id: true, title: true } },
    },
  });
  if (!variant) return null;
  const balances = await balancesForVariants([variantId]);
  const stores = await prisma.store.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, code: true } });
  return {
    variant,
    balances: balances.get(variantId) ?? null,
    stores,
  };
}

/** Aggregate stock health for the list header. One query, not one per row. */
export async function stockSummary(storeId: string | null): Promise<{ onHand: number; booked: number; inAir: number; variants: number }> {
  const [storeRows, businessRows, variants] = await Promise.all([
    prisma.storeBalance.groupBy({
      by: ['bucket'],
      where: { ...(storeId ? { storeId } : {}), bucket: { in: ['ON_HAND', 'BOOKED'] as never } },
      _sum: { quantity: true },
    }),
    prisma.businessBalance.aggregate({ where: { bucket: 'IN_AIR' }, _sum: { quantity: true } }),
    prisma.productVariant.count({ where: { isActive: true, product: { status: 'ACTIVE' } } }),
  ]);
  const sumOf = (bucket: string) =>
    storeRows.filter((row) => row.bucket === bucket).reduce((sum, row) => sum + (row._sum.quantity ?? 0), 0);
  return { onHand: sumOf('ON_HAND'), booked: sumOf('BOOKED'), inAir: businessRows._sum.quantity ?? 0, variants };
}
