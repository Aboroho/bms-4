import type { OrderListCardRow } from '@/features/orders/application/queries/order-list';
import type { RowActionTarget } from '@/features/orders/ui/components//order-row-actions';
import { fromPrismaOrderLabelType } from '@/features/orders/application/queries/order-labels';
import type { OrderLabelDisplay } from '@/features/orders/ui/components//order-label-badges';
import { quantityOutcomeSummary, rowWarnings } from '@/features/orders/ui/components//order-list-card';
import { formatDate, formatDateTime } from '@/lib/dates';
import { dec, formatMoneyInteger, sum } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';

/** Plain, serializable display data shared by the mobile and desktop card UIs. */
export type OrderListCardData = {
  id: string;
  code: string;
  orderHref: string;
  orderDate: string;
  createdAtLabel: string;
  creatorName: string;
  dispatchedAtLabel: string | null;
  holdUntil?: string;
  labels: OrderLabelDisplay[];
  storeName: string;
  status: OrderListCardRow['status'];
  statusLabel?: string;
  isExchange: boolean;
  originalOrderHref?: string;
  customerName: string;
  customerPhone: string | null;
  customerPhoneLabel: string;
  location: string;
  collectableLabel: string;
  collectedLabel: string;
  actionTotal: string;
  quantityOutcomes: Array<{ label: string; quantity: number }>;
  courierStatus: OrderListCardRow['courierStatus'];
  courierProvider: string | null;
  consignmentId: string | null;
  trackingCode: string | null;
  warnings: string[];
  canSelect: boolean;
  targets: RowActionTarget[];
};

/**
 * Convert the database-backed order row into display-ready primitives before
 * it crosses into the client card list. No policy or financial calculations
 * are performed here; amounts are formatted for display only.
 */
export function buildOrderListCardData(
  row: OrderListCardRow,
  canSelect: boolean,
  targets: RowActionTarget[],
): OrderListCardData {
  const canSelectRow = canSelect && !(row.isExchange && row.status === 'CANCELLED');
  const statusLabel = row.status === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE'
    ? 'Pre-order · Available'
    : undefined;

  return {
    id: row.id,
    code: row.code,
    orderHref: `/orders/${row.id}`,
    orderDate: formatDate(row.orderDate),
    createdAtLabel: formatDateTime(row.createdAt),
    creatorName: row.createdByName || 'Not recorded',
    // A dispatched order shows its dispatch date. A packaged order has no
    // dispatch date yet, so the moment Ready Parcel actually packaged it
    // (`packagedAt`, stamped at batch confirmation) is its primary date. The
    // confirmation timestamp is only a fallback for legacy rows packaged
    // before `packagedAt` was recorded.
    dispatchedAtLabel: row.dispatchedAt
      ? formatDate(row.dispatchedAt)
      : row.status === 'PACKAGED' && (row.packagedAt ?? row.confirmedAt)
        ? formatDate(row.packagedAt ?? row.confirmedAt)
        : null,
    holdUntil: row.holdUntil ? formatDate(row.holdUntil) : undefined,
    labels: row.labels.map((label) => ({
      id: label.id,
      text: label.text,
      type: fromPrismaOrderLabelType(label.type),
      source: label.source,
    })),
    storeName: row.store.name,
    status: row.status,
    statusLabel,
    isExchange: row.isExchange,
    originalOrderHref: row.originalOrderId ? `/orders/${row.originalOrderId}` : undefined,
    customerName: row.customerName || 'Walk-in customer',
    customerPhone: row.customerPhone,
    customerPhoneLabel: row.customerPhone ? formatPhone(row.customerPhone) : 'No phone',
    location: [row.deliveryDistrict, row.deliveryUpazila].filter(Boolean).join(', '),
    collectableLabel: formatMoneyInteger(row.collectable?.amount ?? 0),
    collectedLabel: formatMoneyInteger(sum(row.collections.map((collection) => collection.amount))),
    actionTotal: (row.collectable?.amount ?? dec(0)).toString(),
    quantityOutcomes: quantityOutcomeSummary(row),
    courierStatus: row.courierStatus,
    courierProvider: formatCourierProviderLabel(row.consignment?.provider),
    consignmentId: row.consignment?.consignmentId ?? null,
    trackingCode: row.consignment?.trackingCode ?? null,
    warnings: rowWarnings(row),
    canSelect: canSelectRow,
    targets,
  };
}

function formatCourierProviderLabel(provider: string | null | undefined): string | null {
  if (!provider) return null;
  return provider.toLowerCase() === 'steadfast' ? 'Steadfast' : provider;
}
