import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { dec } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import {
  COURIER_STATUS_LABELS,
  LINE_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  SETTLEMENT_STATUS_LABELS,
} from '@/features/orders/domain/policies/order-status.policy';
import {
  computeCollectableAmount,
  computeOrderFinancials,
  type OrderFinancialInput,
} from '@/features/financials/domain/order-financials';
import type { OrderSnapshotValues } from '../../domain/template-renderer';

/**
 * The prepared order snapshot: one flat path → value map covering exactly
 * the field registry. Loaded with a single bounded select (no per-field or
 * per-line queries); money comes from the single authoritative financial
 * calculation in the financials domain. Statuses are the persisted BMS
 * dimensions — never re-derived here.
 */

export const ORDER_SNAPSHOT_SELECT = {
  id: true,
  code: true,
  channel: true,
  orderDate: true,
  holdUntil: true,
  createdAt: true,
  updatedAt: true,
  dispatchedAt: true,
  status: true,
  courierStatus: true,
  settlementStatus: true,
  version: true,
  cancelReason: true,
  internalNote: true,
  courierNote: true,
  customerName: true,
  customerPhone: true,
  customerAltPhone: true,
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
  deliveryNote: true,
  grossAmount: true,
  lineDiscountTotal: true,
  orderDiscountAmount: true,
  deliveryCharge: true,
  storeId: true,
  store: { select: { name: true, code: true } },
  collectable: { select: { amount: true } },
  consignment: {
    select: {
      provider: true,
      consignmentId: true,
      trackingCode: true,
      trackingUrl: true,
      status: true,
      codAmount: true,
    },
  },
  labels: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { text: true },
  },
  lines: {
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      productTitle: true,
      variantLabel: true,
      sku: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      status: true,
      productCostSnapshot: true,
      updatedAt: true,
    },
  },
  collections: {
    orderBy: { collectedAt: 'asc' },
    select: { id: true, amount: true, source: true, paymentMethod: true, collectedAt: true },
  },
  charges: {
    orderBy: { chargedAt: 'asc' },
    select: { id: true, amount: true, chargeType: true, source: true, chargedAt: true },
  },
  refunds: {
    orderBy: { refundDate: 'asc' },
    select: { amount: true },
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

export type OrderSnapshotAggregate = Prisma.OrderGetPayload<{ select: typeof ORDER_SNAPSHOT_SELECT }>;

const CHANNEL_LABELS: Record<string, string> = {
  FACEBOOK: 'Facebook',
  IN_STORE: 'In-store',
  WEBSITE: 'Website',
  OTHER: 'Other',
};

/** Numeric money value for template contexts (engine-compatible number). */
export function moneyNumber(value: unknown): number {
  return dec(value as Parameters<typeof dec>[0]).toNumber();
}

function dateValue(value: Date | null): string | null {
  return value ? formatDate(value) : null;
}

function dateTimeValue(value: Date | null): string | null {
  return value ? formatDateTime(value) : null;
}

/** Pure aggregation from a loaded order aggregate to the registry value map. */
export function buildOrderSnapshotValues(order: OrderSnapshotAggregate): OrderSnapshotValues {
  const financialInput: OrderFinancialInput = {
    id: order.id,
    channel: order.channel,
    collectable: order.collectable?.amount ?? null,
    collections: order.collections,
    charges: order.charges,
    refunds: order.refunds.map((r) => ({ amount: r.amount })),
    lines: order.lines.map((l) => ({
      id: l.id,
      status: l.status,
      quantity: l.quantity,
      productCostSnapshot: l.productCostSnapshot,
      lineTotal: l.lineTotal,
    })),
    exchangeLinks: order.exchangeLinks,
  };
  const financials = computeOrderFinancials(financialInput);
  const collectable =
    financials.collectable ??
    computeCollectableAmount({
      grossAmount: order.grossAmount,
      lineDiscountTotal: order.lineDiscountTotal,
      orderDiscountAmount: order.orderDiscountAmount,
      deliveryCharge: order.deliveryCharge,
    });

  const joinLines = (values: string[]) => values.join('\n');
  // Aggregate fields keep one entry per line (empty string for a missing
  // variant) so names/variants/SKUs/quantities stay line-aligned.
  const aligned = (values: Array<string | null>) => values.map((v) => v ?? '');

  return {
    'order.code': order.code,
    'order.date': formatDate(order.orderDate),
    'order.createdAt': formatDateTime(order.createdAt),
    'order.status': ORDER_STATUS_LABELS[order.status],
    'order.courierStatus': COURIER_STATUS_LABELS[order.courierStatus],
    'order.settlementStatus': SETTLEMENT_STATUS_LABELS[order.settlementStatus],
    'order.channel': CHANNEL_LABELS[order.channel] ?? order.channel,
    'order.holdUntil': dateValue(order.holdUntil),
    'order.dispatchedAt': dateTimeValue(order.dispatchedAt),
    'order.labels': order.labels.map((l) => l.text).join(', '),
    'order.cancelReason': order.cancelReason,
    'order.version': order.version,
    'order.internalNote': order.internalNote,
    'order.courierNote': order.courierNote,
    'store.name': order.store.name,
    'store.code': order.store.code,
    'customer.name': order.customerName,
    'customer.phone': order.customerPhone,
    'customer.altPhone': order.customerAltPhone,
    'delivery.address': order.deliveryAddress,
    'delivery.district': order.deliveryDistrict,
    'delivery.upazila': order.deliveryUpazila,
    'delivery.note': order.deliveryNote,
    'financial.grossAmount': moneyNumber(order.grossAmount),
    'financial.lineDiscountTotal': moneyNumber(order.lineDiscountTotal),
    'financial.orderDiscountAmount': moneyNumber(order.orderDiscountAmount),
    'financial.deliveryCharge': moneyNumber(order.deliveryCharge),
    'financial.collectable': moneyNumber(collectable),
    'financial.collected': moneyNumber(financials.totalCollected),
    'financial.charges': moneyNumber(financials.totalCharges),
    'financial.outstanding': moneyNumber(financials.outstanding),
    'financial.refunds': moneyNumber(financials.totalRefunds),
    'courier.provider': order.consignment?.provider ?? null,
    'courier.consignmentId': order.consignment?.consignmentId ?? null,
    'courier.trackingCode': order.consignment?.trackingCode ?? null,
    'courier.trackingUrl': order.consignment?.trackingUrl ?? null,
    'courier.status': order.consignment?.status ?? null,
    'courier.codAmount': order.consignment ? moneyNumber(order.consignment.codAmount) : null,
    'items.names': joinLines(order.lines.map((l) => l.productTitle)),
    'items.variantLabels': joinLines(aligned(order.lines.map((l) => l.variantLabel))),
    'items.skus': joinLines(order.lines.map((l) => l.sku)),
    'items.quantities': joinLines(order.lines.map((l) => String(l.quantity))),
    'items.unitPrices': joinLines(order.lines.map((l) => dec(l.unitPrice).toFixed(2))),
    'items.lineTotals': joinLines(order.lines.map((l) => dec(l.lineTotal).toFixed(2))),
    'items.statuses': joinLines(order.lines.map((l) => LINE_STATUS_LABELS[l.status])),
    'items.summary': joinLines(
      order.lines.map((l) => {
        const variant = l.variantLabel ? ` (${l.variantLabel})` : '';
        return `${l.productTitle}${variant} \u00d7${l.quantity} \u2014 ${LINE_STATUS_LABELS[l.status]}`;
      }),
    ),
    'items.count': order.lines.length,
    'items.totalQuantity': order.lines.reduce((total, l) => total + l.quantity, 0),
  };
}

export type LoadedOrderSnapshot = {
  orderId: string;
  storeId: string;
  code: string;
  values: OrderSnapshotValues;
  /**
   * Freshness stamp of this snapshot: max(Order.updatedAt, OrderLine.updatedAt).
   * The worker uses it to prevent a stale worker from overwriting sync state
   * recorded by a worker that processed a newer snapshot.
   */
  updatedAt: Date;
};

type SnapshotClient = Pick<typeof prisma, 'order'> | Pick<Tx, 'order'>;

/** Loads the latest authoritative snapshot for one order, or null when gone. */
export async function loadOrderSnapshot(
  client: SnapshotClient,
  orderId: string,
): Promise<LoadedOrderSnapshot | null> {
  const order = await client.order.findUnique({ where: { id: orderId }, select: ORDER_SNAPSHOT_SELECT });
  if (!order) return null;
  const updatedAt = order.lines.reduce(
    (latest, line) => (line.updatedAt > latest ? line.updatedAt : latest),
    order.updatedAt,
  );
  return {
    orderId: order.id,
    storeId: order.storeId,
    code: order.code,
    values: buildOrderSnapshotValues(order),
    updatedAt,
  };
}

/** Loads the raw order aggregate (the engine context needs the line items). */
export async function loadOrderAggregate(
  client: SnapshotClient,
  orderId: string,
): Promise<OrderSnapshotAggregate | null> {
  return client.order.findUnique({ where: { id: orderId }, select: ORDER_SNAPSHOT_SELECT });
}
