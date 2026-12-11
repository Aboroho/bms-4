/**
 * Status labels and tones.
 *
 * Mirrors the web app's status presentation (status-rules.ts) so a returned
 * order reads red and a delivered order reads green on both clients.
 */
import type { Tone } from '@/components/ui/overlays';

export type { Tone };

export const INTERNAL_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Ready to dispatch',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  PARTIALLY_DELIVERED: 'Partially delivered',
  RETURN_PROCESSING: 'Return processing',
  RETURNED: 'Returned',
  DAMAGED: 'Damaged',
  EXCHANGE_PROCESSING: 'Exchange processing',
  PARTIALLY_EXCHANGED: 'Partially exchanged',
  EXCHANGED: 'Exchanged',
  MIXED: 'Mixed outcomes',
  CANCELLED: 'Cancelled',
};

export const COURIER_STATUS_LABELS: Record<string, string> = {
  NOT_BOOKED: 'Not booked',
  BOOKED: 'Booked',
  IN_TRANSIT: 'In transit',
  DELIVERED: 'Delivered',
  PARTIAL_DELIVERED: 'Partially delivered',
  RETURNED: 'Returned',
  CANCELLED: 'Cancelled',
  UNKNOWN: 'Unknown',
};

export const SETTLEMENT_STATUS_LABELS: Record<string, string> = {
  NOT_APPLICABLE: 'Not applicable',
  UNSETTLED: 'Unsettled',
  IN_PAYMENT: 'In payment',
  SETTLED: 'Settled',
};

export const PURCHASE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  IN_TRANSIT: 'In transit',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

export const CUSTOMER_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Active',
  INACTIVE: 'Inactive',
  ARCHIVED: 'Archived',
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  UNPAID: 'Unpaid',
  UNVERIFIED: 'Unverified',
  PAID: 'Paid',
  PARTIAL: 'Partial',
  CANCELLED_PAYMENT: 'Cancelled',
};

export const LINE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Ready to dispatch',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Return processing',
  RETURNED: 'Returned',
  DAMAGED: 'Damaged',
  EXCHANGE_PROCESSING: 'Exchange processing',
  EXCHANGED: 'Exchanged',
  CANCELLED: 'Cancelled',
};

export const RETURN_STATUS_LABELS: Record<string, string> = {
  RETURN_PROCESSING: 'Return processing',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  RESTOCKED: 'Restocked',
  DAMAGED: 'Damaged',
  PENDING_INSPECTION: 'Pending inspection',
  PARTIALLY_INSPECTED: 'Partially inspected',
  INSPECTED: 'Inspected',
};

export const STOCK_STATUS_LABELS: Record<string, string> = {
  NORMAL: 'In stock',
  LOW: 'Low stock',
  OUT: 'Out of stock',
  NEGATIVE: 'Negative',
};

const INTERNAL_TONES: Record<string, Tone> = {
  PENDING: 'neutral',
  PRE_ORDER: 'info',
  ON_HOLD: 'warning',
  CONFIRMED: 'info',
  READY_TO_DISPATCH: 'info',
  DISPATCHED: 'info',
  DELIVERED: 'success',
  PARTIALLY_DELIVERED: 'warning',
  RETURN_PROCESSING: 'warning',
  RETURNED: 'danger',
  DAMAGED: 'danger',
  EXCHANGE_PROCESSING: 'warning',
  PARTIALLY_EXCHANGED: 'warning',
  EXCHANGED: 'success',
  MIXED: 'warning',
  CANCELLED: 'danger',
};

const COURIER_TONES: Record<string, Tone> = {
  NOT_BOOKED: 'neutral',
  BOOKED: 'info',
  IN_TRANSIT: 'info',
  DELIVERED: 'success',
  PARTIAL_DELIVERED: 'warning',
  RETURNED: 'danger',
  CANCELLED: 'danger',
  UNKNOWN: 'warning',
};

const SETTLEMENT_TONES: Record<string, Tone> = {
  NOT_APPLICABLE: 'neutral',
  UNSETTLED: 'neutral',
  IN_PAYMENT: 'info',
  SETTLED: 'success',
};

const GENERIC_TONES: Record<string, Tone> = {
  // Purchases / transfers
  PENDING: 'neutral',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CANCELLED: 'danger',
  DRAFT: 'neutral',
  IN_TRANSIT: 'info',
  // Customers / products
  ACTIVE: 'success',
  INACTIVE: 'neutral',
  ARCHIVED: 'neutral',
  // Payments
  UNPAID: 'danger',
  UNVERIFIED: 'warning',
  PAID: 'success',
  PARTIAL: 'warning',
  CANCELLED_PAYMENT: 'danger',
  // Stock
  NORMAL: 'success',
  LOW: 'warning',
  OUT: 'danger',
  NEGATIVE: 'danger',
  // Returns
  RESTOCKED: 'success',
  PENDING_INSPECTION: 'warning',
  PARTIALLY_INSPECTED: 'warning',
  INSPECTED: 'info',
};

export function statusLabel(status: string): string {
  return (
    INTERNAL_STATUS_LABELS[status] ??
    COURIER_STATUS_LABELS[status] ??
    SETTLEMENT_STATUS_LABELS[status] ??
    PURCHASE_STATUS_LABELS[status] ??
    TRANSFER_STATUS_LABELS[status] ??
    CUSTOMER_STATUS_LABELS[status] ??
    PAYMENT_STATUS_LABELS[status] ??
    LINE_STATUS_LABELS[status] ??
    RETURN_STATUS_LABELS[status] ??
    STOCK_STATUS_LABELS[status] ??
    status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export function statusTone(status: string): Tone {
  return INTERNAL_TONES[status] ?? COURIER_TONES[status] ?? SETTLEMENT_TONES[status] ?? GENERIC_TONES[status] ?? 'neutral';
}
