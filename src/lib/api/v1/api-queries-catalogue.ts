import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { type SessionUser } from '@/lib/auth/session';
import { getAvailability } from '@/features/inventory/server';
import { listProducts } from '@/features/catalogue/server';
import { getProductDetail } from '@/features/catalogue/server';
import { requireApiPermission } from '@/lib/api/http';
import { canViewCosts, pageParams, scopedStoreContext, stripFields, text } from './api-query-shared';
export async function productsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'products.view');
  const id = text(url, 'id');
  if (id) {
    const [product, context] = await Promise.all([getProductDetail(id, user), scopedStoreContext(user, url, 'store')]);
    const scopedStores = context.isAllStores
      ? context.stores
      : context.stores.filter((store) => store.id === context.activeStoreId);
    const scopedStoreIds = scopedStores.map((store) => store.id);
    // Nine-bucket ledger read per store through the inventory service (policy §9).
    const stockItemIds = product.stockItems.map((item) => item.id);
    const availabilityByStore = await Promise.all(
      scopedStores.map(async (store) => ({ store, availability: await getAvailability(store.id, stockItemIds) })),
    );
    const balances = product.stockItems.flatMap((item) => {
      const storeRows = availabilityByStore.map(({ store, availability }) => {
        const balance = availability.get(item.id);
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
          isAggregateTotal: false,
        };
      });
      const total = storeRows.reduce((sum, balance) => ({
        onHand: sum.onHand + balance.onHand,
        booked: sum.booked + balance.booked,
        available: sum.available + balance.available,
        damaged: sum.damaged + balance.damaged,
        incomingTransit: sum.incomingTransit + balance.incomingTransit,
        outgoingTransit: sum.outgoingTransit + balance.outgoingTransit,
        complete: sum.complete + balance.complete,
        lost: sum.lost + balance.lost,
      }), { onHand: 0, booked: 0, available: 0, damaged: 0, incomingTransit: 0, outgoingTransit: 0, complete: 0, lost: 0 });
      return [...storeRows, {
        stockItemId: item.id,
        storeId: `total:${item.id}`,
        storeName: context.isAllStores ? 'Business-wide total' : 'Selected-store total',
        ...total,
        isBusinessWideTotal: context.isAllStores,
        isAggregateTotal: true,
      }];
    });
    const scopedBalances = balances.filter((balance) => !balance.isAggregateTotal);
    const canViewMovements = user.isAdministrator || user.permissions.has('inventory.movements.view');
    const movements = canViewMovements
      ? await prisma.inventoryMovement.findMany({
          where: {
            stockItemId: { in: stockItemIds },
            OR: [{ sourceStoreId: { in: scopedStoreIds } }, { destinationStoreId: { in: scopedStoreIds } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 30,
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
        })
      : [];
    return {
      product,
      balances,
      scopedBalances,
      totalStock: scopedBalances.reduce((sum, balance) => sum + balance.onHand, 0),
      movements,
    };
  }
  const context = await scopedStoreContext(user, url);
  const paging = pageParams(url, 20);
  const status = text(url, 'status') ?? 'ALL';
  const type = text(url, 'type') ?? 'ALL';
  const stock = text(url, 'stock') ?? 'ALL';
  const params = z.object({
    status: z.enum(['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED']).default('ALL'),
    type: z.enum(['ALL', 'REGULAR', 'VARIANT']).default('ALL'),
    stock: z.enum(['ALL', 'IN_STOCK', 'LOW', 'OUT']).default('ALL'),
  }).parse({ status, type, stock });
  const result = await listProducts({
    q: text(url, 'q'),
    categoryId: text(url, 'categoryId'),
    brandId: text(url, 'brandId'),
    ...params,
    storeId: context.isAllStores ? null : context.activeStoreId,
    ...paging,
  });
  return {
    ...result,
    rows: result.rows.map((row) =>
      canViewCosts(user)
        ? row
        : stripFields(row as unknown as Record<string, unknown>, ['purchaseCost']),
    ),
    page: paging.page,
    pageSize: paging.pageSize,
  };
}
