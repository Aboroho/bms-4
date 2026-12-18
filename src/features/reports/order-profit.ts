import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDateKey } from '@/lib/dates';
import { NotFoundError } from '@/lib/errors';

/**
 * Profit per order (spec 3), line by line.
 *
 * Online:
 *   collected (courier collected + any up-front payment)
 *   − outcome-classified line cost (Delivered, return/exchange in progress,
 *     Exchanged, Damaged, or Lost; restocked Returned releases cost)
 *   − customer delivery charge (what we billed for delivery)
 *   − courier deductions (what the courier took from the parcel)
 * In store:
 *   collected − outcome-classified line cost
 *
 * Dispatched and Ready Parcel-Packaged quantities remain outcome-unclassified
 * here until a courier outcome; aggregate P&L separately presents carried cost
 * for dispatched units and rack-out packages awaiting handoff. Damaged units keep
 * cost, so a write-off remains a loss.
 */

export type OrderProfit = Awaited<ReturnType<typeof orderProfitDetail>>;

/**
 * Realised sales value of a line: what the customer actually kept.
 *
 * Line totals exclude delivery, which is billed separately on the order. A line
 * holds one status per quantity (§7), so a fully returned line is its own row
 * with status RETURNED and earns nothing; a partly returned one was split into a
 * Delivered row and a Returned row.
 */
function realisedLineRevenue(line: { quantity: number; lineTotal: Prisma.Decimal }) {
  if (line.quantity === 0) return dec(0);
  return money(dec(line.lineTotal));
}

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
      store: { select: { name: true } },
      customerCollectable: true,
      amountPaid: true,
      collectedAmount: true,
      deliveryCharge: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      courierDeductionOther: true,
      courierDeductionReturn: true,
      refundedAmount: true,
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

  const inStore = order.channel === 'IN_STORE';
  const lines = order.lines.map((line) => {
    const delivered = line.status === 'DELIVERED' || line.status === 'EXCHANGED';
    /*
     * A line that is only Dispatched is still awaiting a courier outcome, so it
     * is neither realized revenue nor outcome-classified cost in this detail
     * view. Ready Parcel leaves the line status as Packaged while the order is
     * still awaiting courier handoff; those quantities are also unclassified
     * here even though aggregate P&L includes their packaged cost exposure.
     */
    const costBearing = ['DELIVERED', 'EXCHANGE_PROCESSING', 'EXCHANGED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST'].includes(line.status);
    // The snapshot is per unit and survives a split unchanged. A restocked
    // return has released its cost through the ledger, so RETURNED carries none.
    const perUnit = dec(line.productCostSnapshot);
    const costUnits = costBearing && line.status !== 'RETURNED' ? line.quantity : 0;
    const soldUnits = delivered ? line.quantity : 0;
    const cost = perUnit.times(costUnits);
    const revenue = delivered ? realisedLineRevenue(line) : dec(0);
    return {
      ...line,
      delivered,
      soldUnits,
      revenue,
      cost,
      contribution: revenue.minus(cost),
    };
  });

  const deliveredLines = lines.filter((line) => line.delivered);
  const productCost = lines.reduce((sum, line) => sum.plus(line.cost), dec(0));
  const lineRevenue = deliveredLines.reduce((sum, line) => sum.plus(line.revenue), dec(0));

  // Collected: what actually reached the business. In store that is the till
  // (recorded as the amount paid at creation or later as collected); online it
  // is the courier's remittance, and only once something was delivered.
  const collected = inStore
    ? dec(order.collectedAmount ?? order.amountPaid ?? 0)
    : deliveredLines.length === 0
      ? dec(0)
      : dec(order.collectedAmount ?? order.amountPaid ?? 0);

  const courierCharge = inStore
    ? dec(0)
    : dec(order.courierDeductionDelivery).plus(dec(order.courierDeductionCod)).plus(dec(order.courierDeductionOther)).plus(dec(order.courierDeductionReturn));
  // Only a parcel that reached the customer was charged the delivery fee — and
  // only then can the fee be a cost.
  const deliveryCharge = inStore || deliveredLines.length === 0 ? dec(0) : dec(order.deliveryCharge);
  const refunds = dec(order.refundedAmount);
  const profit = inStore
    ? collected.minus(productCost).minus(refunds)
    : collected.minus(productCost).minus(courierCharge).minus(deliveryCharge).minus(refunds);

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
      collected,
      lineRevenue,
      productCost,
      courierCharge,
      deliveryCharge,
      refunds,
      profit,
      marginOnCollected: collected.isZero() ? null : Number(profit.div(collected).times(100).toFixed(1)),
    },
    formula: inStore
      ? 'Collected − outcome-classified product cost − refunds'
      : 'Collected − outcome-classified product cost − courier charge − delivery charge − refunds',
  };
}

/** What a row-level drill could show without a second round trip. */
export type OrderProfitSummary = { orderId: string; code: string; profit: Prisma.Decimal };
