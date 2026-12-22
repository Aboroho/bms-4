import 'server-only';

import { Prisma } from '@prisma/client';

import { getProductDetail, type ProductDetail, type Actor } from './product-detail';
import { costVisible } from '../../domain/policies/cost-visibility.policy';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { getProductLedgerMovements } from '@/features/inventory/server';
import { DomainError } from '@/lib/errors';
import { notFound } from 'next/navigation';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';
import { type SessionUser, type StoreContext } from '@/lib/auth/session';

/** One store's figures for one stock item, plus the business-wide total rows. */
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
  context: StoreContext;
  storeId: string | null;
  showCosts: boolean;
  canViewMovements: boolean;
  product: ProductDetail;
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
 */
export async function loadProductDetailPage(id: string): Promise<ProductDetailPageData> {
  const user = await requirePermission('products.view');
  const context = await getStoreContext();
  const showCosts = costVisible(user);
  const canViewMovements = user.isSuperAdmin || can(user, 'inventory.movements.view');

  let product: ProductDetail;
  try {
    product = await getProductDetail(id, user as Actor);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }

  const storeId = context.isAllStores ? null : context.activeStoreId;
  const stockItemIds = product.stockItems.map((item) => item.id);

  // One batched read for every visible store instead of one query per store.
  const availability = await getAvailabilityForStores(context.stores.map((store) => store.id), stockItemIds);

  const balances: StockBalanceRow[] = product.stockItems.flatMap((item) => {
    const storeRows: StockBalanceRow[] = context.stores.map((store) => {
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
    const total = storeRows.reduce<BucketTotals>(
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
      ...storeRows,
      {
        stockItemId: item.id,
        storeId: `total:${item.id}`,
        storeName: user.isSuperAdmin ? 'Business-wide total' : 'Visible-store total',
        ...total,
        isBusinessWideTotal: true,
      },
    ];
  });

  const scopedBalances = balances.filter((balance) => !balance.isBusinessWideTotal && (!storeId || balance.storeId === storeId));

  const movements = canViewMovements
    ? await getProductLedgerMovements({
        stockItemIds,
        storeIds: context.stores.map((store) => store.id),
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
    context,
    storeId,
    showCosts,
    canViewMovements,
    product,
    balances,
    scopedBalances,
    movements,
    totalStock,
    estimatedValue,
  };
}
