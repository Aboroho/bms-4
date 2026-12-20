import 'server-only';

import type { Prisma } from '@prisma/client';
import { NotFoundError } from '@/lib/errors';
import { businessDateKey } from '@/lib/dates';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';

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
      customerCollectable: true,
      amountPaid: true,
      collectedAmount: true,
      deliveryCharge: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      refundedAmount: true,
      exchangeItemCost: true,
      exchangeLinksAsNew: {
        where: { status: { not: 'CANCELLED' } },
        select: { quantity: true, status: true, originalLine: { select: { productCostSnapshot: true } } },
      },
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
      refunds: { select: { code: true, amount: true, reasonKind: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');

  const snapshot = computeOrderProfitSnapshot(order);
  const lines = order.lines.map((line) => {
    const delivered = line.status === 'DELIVERED' || line.status === 'EXCHANGED';
    const soldUnits = delivered ? line.quantity : 0;
    const costUnits = QUALIFYING_COST_STATUSES.has(line.status) && line.quantity > 0 ? line.quantity : 0;
    const cost = dec(line.productCostSnapshot).times(costUnits);
    const revenue = delivered ? realisedLineRevenue(line) : dec(0);
    return { ...line, delivered, soldUnits, revenue, cost, contribution: revenue.minus(cost) };
  });

  const lineRevenue = lines.reduce((sum, line) => sum.plus(line.revenue), dec(0));
  const courierCharge = snapshot.courierDeliveryCharge;
  const refunds = snapshot.refundedAmount;
  const profit = snapshot.profitLossAmount;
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
      lineRevenue,
      productCost: snapshot.resolvedLineItemCost,
      exchangeItemCost: snapshot.exchangeItemCost,
      courierCharge,
      courierDeliveryCharge: snapshot.courierDeliveryCharge,
      codCharge: snapshot.codCharge,
      // Customer-billed delivery is context only and does not change shared P/L.
      customerDeliveryCharge: dec(order.deliveryCharge),
      refunds,
      profit,
      resolved: snapshot.resolved,
      marginOnCollected: snapshot.totalCollected.isZero() ? null : Number(profit.div(snapshot.totalCollected).times(100).toFixed(1)),
    },
    formula: 'Total collected (pre-collected amount counted once) + linked original exchange-item cost − courier delivery charge − historical cost of Delivered, Exchanged, and Exchange Processing quantities. COD charge is excluded.',
  };
}

/** What a row-level drill could show without a second round trip. */
export type OrderProfitSummary = { orderId: string; code: string; profit: Prisma.Decimal };
