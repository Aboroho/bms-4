import type { CourierStatus } from '@prisma/client';
import type { CourierProviderStatus } from '@/integrations/courier/types';

/**
 * Steadfast's external status is stored verbatim on the consignment/event. This
 * map is only for the separate internal courier workflow dimension; it must
 * never turn a rider's approval-pending update into a confirmed outcome.
 */
const FROM_PROVIDER: Record<CourierProviderStatus, CourierStatus> = {
  booked: 'BOOKED',
  in_transit: 'IN_TRANSIT',
  delivered: 'DELIVERED',
  partial_delivered: 'PARTIAL_DELIVERED',
  returned: 'RETURNED',
  cancelled: 'CANCELLED',
  unknown: 'UNKNOWN',
};

const RAW_ALIASES: Record<string, CourierProviderStatus> = {
  // Booking / awaiting courier approval.
  in_review: 'booked',
  pending: 'booked',
  booked: 'booked',
  accepted: 'booked',
  pickup_pending: 'booked',

  // Courier has the parcel or is moving it between delivery/return stages.
  delivery_processing: 'in_transit',
  cod_processing: 'in_transit',
  picked: 'in_transit',
  picked_up: 'in_transit',
  in_transit: 'in_transit',
  transit: 'in_transit',
  out_for_delivery: 'in_transit',
  partial_delivered_return_proccessing: 'in_transit',
  partial_delivered_return_rider_assigned: 'in_transit',
  cancelled_return_proccessing: 'in_transit',
  cancelled_return_rider_assigned: 'in_transit',

  // Only the courier's confirmed statuses become completed outcomes.
  delivered: 'delivered',
  partial_delivered: 'partial_delivered',
  partially_delivered: 'partial_delivered',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  partial_delivered_return_received: 'returned',
  cancelled_return_received: 'returned',
  returned: 'returned',
  return: 'returned',
  returned_to_merchant: 'returned',

  // Approval-pending, held, exceptional, or unrecognized updates are not final.
  hold: 'unknown',
  delivered_approval_pending: 'unknown',
  partial_delivered_approval_pending: 'unknown',
  cancelled_approval_pending: 'unknown',
  unknown_approval_pending: 'unknown',
  exceptional: 'unknown',
  lost: 'unknown',
  damaged: 'unknown',
  unknown: 'unknown',
};

/** Normalize only for workflow decisions; callers keep the exact raw value too. */
export function normalizeProviderStatus(raw: string | null | undefined): CourierProviderStatus {
  if (!raw) return 'unknown';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return RAW_ALIASES[key] ?? 'unknown';
}

export function toCourierStatus(raw: string | null | undefined): CourierStatus {
  return FROM_PROVIDER[normalizeProviderStatus(raw)];
}

export const PROVIDER_STATUS_LABELS: Record<CourierProviderStatus, string> = {
  booked: 'Booked',
  in_transit: 'In transit',
  delivered: 'Delivered',
  partial_delivered: 'Partially delivered',
  returned: 'Return received',
  cancelled: 'Cancelled',
  unknown: 'Needs review',
};
