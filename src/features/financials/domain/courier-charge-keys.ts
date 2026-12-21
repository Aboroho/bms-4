/**
 * Stable, provider-owned keys for courier money records.
 *
 * Payment reconciliation and courier webhooks both learn the same delivery fee.
 * They must not both count it, so each fact has exactly one key: the payment
 * reconciliation owns `courier:{provider}:{payment}:{consignment}:{type}`, and a
 * webhook that arrives first writes `courier:{provider}:webhook:{consignment}:{type}`
 * until the authoritative payment record replaces it.
 */
export function courierWebhookDeliveryChargeKey(provider: string, consignmentId: string): string {
  return `courier:${provider}:webhook:${consignmentId}:COURIER_DELIVERY`.slice(0, 120);
}

/** The payment-reconciliation key pattern for one consignment's delivery fee. */
export function courierPaymentDeliveryChargeSuffix(consignmentId: string): string {
  return `:${consignmentId}:COURIER_DELIVERY`;
}
