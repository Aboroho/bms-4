import 'server-only';

import { Prisma } from '@prisma/client';

import { getProductDetail, type ProductDetailWithProtection, type Actor } from './product-detail';
import { costVisible } from '../../domain/policies/cost-visibility.policy';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { getProductLedgerMovements } from '@/features/inventory/server';
import { prisma } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { notFound } from 'next/navigation';
import { getStoresWithPermission, requirePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/** One store's figures for one stock item, plus the scoped total rows. */
export type StockBalanceRow = {
  stockItemId: string;
  storeId: string;
  storeName: string;
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  isBusinessWideTotal: boolean;
};

export type ProductLedgerMovement = Awaited<ReturnType<typeof getProductLedgerMovements>>[number];

export type ProductDetailPageData = {
  user: SessionUser;
  showCosts: boolean;
  canViewMovements: boolean;
  /** Stores whose stock balances may be shown (inventory.stock.view per store). */
  stockStores: Array<{ id: string; name: string }>;
  product: ProductDetailWithProtection;
  balances: StockBalanceRow[];
  scopedBalances: StockBalanceRow[];
  movements: ProductLedgerMovement[];
  totalStock: number;
  estimatedValue: Prisma.Decimal;
};

type BucketTotals = {
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
};

const ZERO: BucketTotals = { onHand: 0, booked: 0, available: 0, damaged: 0, incomingTransit: 0, outgoingTransit: 0, complete: 0, lost: 0 };

/**
 * Read model for the product detail route: product projection, per-store
 * availability with totals, the recent ledger excerpt and the valuation
 * estimate. Route components render it; they never query the database.
 *
 * Stock balances are permission-scoped per store (`inventory.stock.view`) and
 * movements per store (`inventory.movements.view`); neither follows the
 * active-store selection, so the view never switches stores as a side effect
 * of the global store selector. Product information stays visible with plain
 * `products.view`, and cost figures follow `costs.view`.
 */
export async function loadProductDetailPage(id: string): Promise<ProductDetailPageData> {
  const user = await requirePermission('products.view');
  return buildProductDetailPage(user, id);
}

/** The permission-scoped body of {@link loadProductDetailPage}, testable with a caller-supplied user. */
export async function buildProductDetailPage(user: SessionUser, id: string): Promise<ProductDetailPageData> {
  const showCosts = costVisible(user);
  const stockStoreIds = getStoresWithPermission(user, 'inventory.stock.view');
  const movementStoreIds = getStoresWithPermission(user, 'inventory.movements.view');
  const canViewMovements = movementStoreIds.length > 0;

  let product: ProductDetailWithProtection;
  try {
    product = await getProductDetail(id, user as Actor);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }

  const stockItemIds = product.stockItems.map((item) => item.id);
  const storeRows = await prismaStoreNames(stockStoreIds);
  const stockStores = stockStoreIds
    .map((storeId) => storeRows.get(storeId))
    .filter((store): store is { id: string; name: string } => Boolean(store));

  // One batched read for every visible store instead of one query per store.
  const availability = await getAvailabilityForStores(stockStoreIds, stockItemIds);

  const balances: StockBalanceRow[] = product.stockItems.flatMap((item) => {
    const storeBalanceRows: StockBalanceRow[] = stockStores.map((store) => {
      const balance = availability.get(store.id, item.id);
      return {
        stockItemId: item.id,
        storeId: store.id,
        storeName: store.name,
        onHand: balance?.onHand ?? 0,
        booked: balance?.booked ?? 0,
        available: balance?.available ?? 0,
        damaged: balance?.damaged ?? 0,
        incomingTransit: balance?.incomingTransit ?? 0,
        outgoingTransit: balance?.outgoingTransit ?? 0,
        complete: balance?.complete ?? 0,
        lost: balance?.lost ?? 0,
        isBusinessWideTotal: false,
      };
    });
    const total = storeBalanceRows.reduce<BucketTotals>(
      (sum, balance) => ({
        onHand: sum.onHand + balance.onHand,
        booked: sum.booked + balance.booked,
        available: sum.available + balance.available,
        damaged: sum.damaged + balance.damaged,
        incomingTransit: sum.incomingTransit + balance.incomingTransit,
        outgoingTransit: sum.outgoingTransit + balance.outgoingTransit,
        complete: sum.complete + balance.complete,
        lost: sum.lost + balance.lost,
      }),
      { ...ZERO },
    );
    return [
      ...storeBalanceRows,
      {
        stockItemId: item.id,
        storeId: `total:${item.id}`,
        storeName: user.isSuperAdmin ? 'Business-wide total' : 'Visible-store total',
        ...total,
        isBusinessWideTotal: true,
      },
    ];
  });

  const scopedBalances = balances.filter((balance) => !balance.isBusinessWideTotal);

  const movements = canViewMovements
    ? await getProductLedgerMovements({
        stockItemIds,
        storeIds: movementStoreIds,
        take: 30,
      })
    : [];

  const totalStock = scopedBalances.reduce((sum, balance) => sum + balance.onHand, 0);

  // Latest variant cost × on-hand units, per stock item (estimate only, §6).
  const costByStockItem = new Map(
    product.variants.flatMap((variant) =>
      variant.stockItem ? [[variant.stockItem.id, variant.stockItem.currentCost] as const] : [],
    ),
  );
  const estimatedValue = scopedBalances.reduce((sum, balance) => {
    const cost = costByStockItem.get(balance.stockItemId);
    return cost ? sum.plus(cost.mul(balance.onHand)) : sum;
  }, new Prisma.Decimal(0));

  return {
    user,
    showCosts,
    canViewMovements,
    stockStores,
    product,
    balances,
    scopedBalances,
    movements,
    totalStock,
    estimatedValue,
  };
}

async function prismaStoreNames(storeIds: string[]): Promise<Map<string, { id: string; name: string }>> {
  const rows = await prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } });
  return new Map(rows.map((row) => [row.id, row]));
}
