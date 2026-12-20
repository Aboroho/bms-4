import 'server-only';

import type { Prisma } from '@prisma/client';
import { NotFoundError } from '@/lib/errors';
import { businessDateKey } from '@/lib/dates';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { computeOrderFinancials } from '@/features/financials/shared';

/** Shared order P/L plus an outcome-classified line breakdown. */
export type OrderProfit = Awaited<ReturnType<typeof orderProfitDetail>>;

function realisedLineRevenue(line: { quantity: number; lineTotal: Prisma.Decimal }) {
  if (line.quantity <= 0) return dec(0);
  return money(dec(line.lineTotal));
}

const QUALIFYING_COST_STATUSES = new Set(['DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING']);

export async function orderProfitDetail(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      orderDate: true,
      channel: true,
      status: true,
      courierStatus: true,
      isExchange: true,
      originalOrderId: true,
      store: { select: { name: true } },
      collectable: { select: { amount: true } },
      collections: { orderBy: { collectedAt: 'asc' }, select: { id: true, amount: true, source: true, paymentMethod: true, sourceKey: true, collectedAt: true } },
      charges: { orderBy: { chargedAt: 'asc' }, select: { id: true, amount: true, chargeType: true, source: true, sourceKey: true, chargedAt: true } },
      deliveryCharge: true,
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          position: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          imageUrl: true,
          quantity: true,
          lineTotal: true,
          status: true,
          returnedQuantity: true,
          exchangedQuantity: true,
          productCostSnapshot: true,
        },
      },
      refunds: { select: { id: true, code: true, amount: true, reasonKind: true } },
      exchangeLinksAsNew: {
        where: { status: { not: 'CANCELLED' } },
        select: { id: true, quantity: true, status: true, originalUnitCostSnapshot: true, originalCostSnapshot: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');

  const snapshot = computeOrderFinancials({
    id: order.id,
    channel: order.channel,
    isExchange: order.isExchange,
    originalOrderId: order.originalOrderId,
    collectable: order.collectable?.amount ?? null,
    collections: order.collections,
    charges: order.charges,
    refunds: order.refunds,
    lines: order.lines,
    exchangeLinks: order.exchangeLinksAsNew,
  });
  const lines = order.lines.map((line) => {
    const delivered = line.status === 'DELIVERED' || line.status === 'EXCHANGED';
    const soldUnits = delivered ? line.quantity : 0;
    const costUnits = QUALIFYING_COST_STATUSES.has(line.status) && line.quantity > 0 ? line.quantity : 0;
    const cost = dec(line.productCostSnapshot).times(costUnits);
    const revenue = delivered ? realisedLineRevenue(line) : dec(0);
    return { ...line, delivered, soldUnits, revenue, cost, contribution: revenue.minus(cost) };
  });

  const lineRevenue = lines.reduce((sum, line) => sum.plus(line.revenue), dec(0));
  const courierCharge = snapshot.courierDeliveryCharge.plus(snapshot.courierCodCharge);
  const refunds = snapshot.totalRefunds;
  const profit = snapshot.profitLoss;
  const inStore = order.channel === 'IN_STORE';

  return {
    order: {
      id: order.id,
      code: order.code,
      date: businessDateKey(order.orderDate),
      channel: order.channel,
      mode: inStore ? ('In store' as const) : ('Online' as const),
      status: order.status,
      courierStatus: order.courierStatus,
      storeName: order.store.name,
    },
    lines,
    refunds: order.refunds,
    totals: {
      collected: snapshot.totalCollected,
      netReceived: snapshot.netReceived,
      lineRevenue,
      productCost: snapshot.productCost,
      originalExchangedCost: snapshot.originalExchangedCost,
      courierCharge,
      courierDeliveryCharge: snapshot.courierDeliveryCharge,
      codCharge: snapshot.courierCodCharge,
      // Customer-billed delivery is context only and does not change shared P/L.
      customerDeliveryCharge: dec(order.deliveryCharge),
      refunds,
      profit,
      resolved: snapshot.resolved,
      unresolvedReasons: snapshot.unresolvedReasons,
      marginOnNetReceived: snapshot.netReceived.isZero() ? null : Number(profit.div(snapshot.netReceived).times(100).toFixed(1)),
    },
    formula: 'Σ collections − Σ charges − Σ refunds − historical cost of Delivered/Exchanged/Exchange Processing quantities + original exchanged item cost captured at exchange creation',
  };
}

/** What a row-level drill could show without a second round trip. */
export type OrderProfitSummary = { orderId: string; code: string; profit: Prisma.Decimal };
