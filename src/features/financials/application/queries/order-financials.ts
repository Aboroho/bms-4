import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { dec, money, sum } from '@/lib/money';
import { computeOrderFinancials, type OrderFinancialInput, type OrderFinancials } from '@/features/financials/domain/order-financials';

/**
 * Financial read model.
 *
 * Every financial projection in the app loads the authoritative records through
 * this module so a single select shape feeds the single calculation in
 * `domain/order-financials`. Queries that need many orders (lists, reports,
 * payment reconciliation) use `loadOrderFinancialsForOrders` and must include
 * the same relations in their own select.
 */

export const ORDER_FINANCIAL_SELECT = {
  id: true,
  code: true,
  channel: true,
  status: true,
  storeId: true,
  orderDate: true,
  customerName: true,
  isExchange: true,
  originalOrderId: true,
  hasIncompleteCost: true,
  paymentBatchOrder: { select: { id: true, paymentBatchId: true } },
  consignment: { select: { codAmount: true } },
  collectable: { select: { amount: true } },
  collections: {
    orderBy: { collectedAt: 'asc' },
    select: {
      id: true,
      amount: true,
      source: true,
      paymentMethod: true,
      sourceKey: true,
      externalRef: true,
      collectedAt: true,
      metadata: true,
    },
  },
  charges: {
    orderBy: { chargedAt: 'asc' },
    select: {
      id: true,
      amount: true,
      chargeType: true,
      source: true,
      sourceKey: true,
      externalRef: true,
      chargedAt: true,
      metadata: true,
    },
  },
  refunds: {
    orderBy: { refundDate: 'asc' },
    select: { id: true, code: true, amount: true, method: true, refundDate: true },
  },
  lines: {
    orderBy: { position: 'asc' },
    select: {
      id: true,
      status: true,
      quantity: true,
      productCostSnapshot: true,
      lineTotal: true,
      productTitle: true,
      sku: true,
    },
  },
  exchangeLinks: {
    where: { status: { not: 'CANCELLED' } },
    select: {
      id: true,
      quantity: true,
      status: true,
      originalUnitCostSnapshot: true,
      originalCostSnapshot: true,
    },
  },
} satisfies Prisma.OrderSelect;

export type OrderFinancialRow = Prisma.OrderGetPayload<{ select: typeof ORDER_FINANCIAL_SELECT }>;

/** Convert a loaded order row into the pure domain input. */
export function toOrderFinancialInput(order: OrderFinancialRow): OrderFinancialInput {
  return {
    id: order.id,
    channel: order.channel,
    isExchange: order.isExchange,
    originalOrderId: order.originalOrderId,
    collectable: order.collectable?.amount ?? null,
    collections: order.collections,
    charges: order.charges,
    refunds: order.refunds,
    lines: order.lines,
    exchangeLinks: order.exchangeLinks,
  };
}

export function orderFinancialsFromRow(order: OrderFinancialRow): OrderFinancials {
  return computeOrderFinancials(toOrderFinancialInput(order));
}

type FinancialClient = Pick<typeof prisma, 'order'> | Pick<Tx, 'order'>;

/**
 * Load the financial summary for one order. `prisma` and a transaction client are
 * both accepted so callers keep row-locking and atomicity.
 */
export async function loadOrderFinancials(client: FinancialClient, orderId: string): Promise<OrderFinancials | null> {
  const order = await client.order.findUnique({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
  return order ? orderFinancialsFromRow(order) : null;
}

export async function loadOrderFinancialsOrThrow(client: FinancialClient, orderId: string): Promise<OrderFinancials> {
  const order = await client.order.findUniqueOrThrow({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
  return orderFinancialsFromRow(order);
}

/**
 * Batch variant used by lists and reports. Returns plain data only, so it never
 * leaks a Prisma payload shape into UI code.
 */
export async function loadOrderFinancialsForOrders(
  client: FinancialClient,
  orderIds: string[],
): Promise<Map<string, OrderFinancials>> {
  const result = new Map<string, OrderFinancials>();
  if (orderIds.length === 0) return result;
  const unique = [...new Set(orderIds)];
  const rows = await client.order.findMany({
    where: { id: { in: unique } },
    select: ORDER_FINANCIAL_SELECT,
  });
  for (const row of rows) result.set(row.id, orderFinancialsFromRow(row));
  return result;
}

/** Aggregated totals used by summary cards and payment batch snapshots. */
export function summarizeFinancials(rows: OrderFinancials[]) {
  return {
    totalCollected: money(sum(rows.map((row) => row.totalCollected))),
    totalCharges: money(sum(rows.map((row) => row.totalCharges))),
    netReceived: money(sum(rows.map((row) => row.netReceived))),
    totalRefunds: money(sum(rows.map((row) => row.totalRefunds))),
    productCost: money(sum(rows.map((row) => row.productCost))),
    originalExchangedCost: money(sum(rows.map((row) => row.originalExchangedCost))),
    profitLoss: money(sum(rows.map((row) => row.profitLoss))),
    resolved: rows.every((row) => row.resolved),
    unresolvedCount: rows.filter((row) => !row.resolved).length,
  };
}

/**
 * Settlement status for an order, derived from collections and the active
 * courier association. Kept beside the read model so every writer refreshes it
 * the same way.
 */
export async function deriveOrderSettlement(
  client: FinancialClient & Pick<typeof prisma, 'orderPaymentAssociation'>,
  orderId: string,
): Promise<'SETTLED' | 'IN_PAYMENT' | 'UNSETTLED'> {
  const [order, association] = await Promise.all([
    client.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        channel: true,
        collectable: { select: { amount: true } },
        collections: { select: { amount: true } },
      },
    }),
    client.orderPaymentAssociation.findFirst({
      where: { orderId, isActive: true },
      select: { courierPaymentId: true },
    }),
  ]);
  const collected = money(sum(order.collections.map((collection) => collection.amount)));
  const collectable = order.collectable ? dec(order.collectable.amount) : null;
  if (collectable !== null && collected.greaterThanOrEqualTo(collectable)) return 'SETTLED';
  if (association?.courierPaymentId) return 'SETTLED';
  return collected.greaterThan(0) ? 'IN_PAYMENT' : 'UNSETTLED';
}
