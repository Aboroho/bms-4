import type { CourierWebhookEvent } from '@/integrations/courier/types';

export type CourierWebhookMatchKey =
  | { kind: 'consignmentId'; value: string }
  | { kind: 'trackingCode'; value: string }
  | { kind: 'invoice'; value: string };

/** Prefer the exact consignment ID; invoice/tracking are fallback keys only when it is absent. */
export function courierWebhookMatchKey(event: Pick<CourierWebhookEvent, 'consignmentId' | 'trackingCode' | 'invoice'>): CourierWebhookMatchKey | null {
  const consignmentId = event.consignmentId?.trim();
  if (consignmentId) return { kind: 'consignmentId', value: consignmentId };
  const trackingCode = event.trackingCode?.trim();
  if (trackingCode) return { kind: 'trackingCode', value: trackingCode };
  const invoice = event.invoice?.trim();
  if (invoice) return { kind: 'invoice', value: invoice };
  return null;
}
