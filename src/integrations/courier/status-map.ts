import type { CourierStatus } from '@prisma/client';
import type { CourierProviderStatus } from '@/integrations/courier/types';

/** Map the adapter-normalized status into the application's courier dimension. */
const FROM_PROVIDER: Record<CourierProviderStatus, CourierStatus> = {
  booked: 'BOOKED',
  in_transit: 'IN_TRANSIT',
  delivered: 'DELIVERED',
  partial_delivered: 'PARTIAL_DELIVERED',
  returned: 'RETURNED',
  cancelled: 'CANCELLED',
  unknown: 'UNKNOWN',
};

export function toCourierStatus(status: CourierProviderStatus | null | undefined): CourierStatus {
  return FROM_PROVIDER[status ?? 'unknown'];
}
