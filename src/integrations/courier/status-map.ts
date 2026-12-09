import type { CourierStatus } from '@prisma/client';
import type { CourierProviderStatus } from '@/integrations/courier/types';

/**
 * Courier vocabulary → our courier-status dimension.
 *
 * Providers use a zoo of words ("picked", "hold", "delivered_approval_pending").
 * They all resolve here, and anything unrecognised becomes UNKNOWN — which the
 * order list flags for a human instead of silently guessing.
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

/** Raw provider status strings, lower-cased and punctuation-stripped. */
const RAW_ALIASES: Record<string, CourierProviderStatus> = {
  // Steadfast and similar Bangladeshi couriers
  pending: 'booked',
  booked: 'booked',
  accepted: 'booked',
  in_review: 'booked',
  hold: 'unknown',
  pickup_pending: 'booked',
  picked: 'in_transit',
  picked_up: 'in_transit',
  in_transit: 'in_transit',
  transit: 'in_transit',
  out_for_delivery: 'in_transit',
  delivered: 'delivered',
  delivered_approval_pending: 'delivered',
  partial_delivered: 'partial_delivered',
  partially_delivered: 'partial_delivered',
  returned: 'returned',
  return: 'returned',
  returned_to_merchant: 'returned',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  lost: 'unknown',
  damaged: 'unknown',
  unknown: 'unknown',
};

export function normalizeProviderStatus(raw: string | null | undefined): CourierProviderStatus {
  if (!raw) return 'unknown';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return RAW_ALIASES[key] ?? 'unknown';
}

/** The courier dimension a provider update should move the order to. */
export function toCourierStatus(raw: string | null | undefined): CourierStatus {
  return FROM_PROVIDER[normalizeProviderStatus(raw)];
}

export const PROVIDER_STATUS_LABELS: Record<CourierProviderStatus, string> = {
  booked: 'Booked',
  in_transit: 'In transit',
  delivered: 'Delivered',
  partial_delivered: 'Partially delivered',
  returned: 'Returned',
  cancelled: 'Cancelled',
  unknown: 'Unknown',
};
