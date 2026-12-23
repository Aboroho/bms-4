/**
 * The customer-facing order status mapping — the ONLY place internal BMS
 * statuses are translated for storefront responses.
 *
 * BMS stays the authoritative source of truth for order and line statuses;
 * staff keep working with the internal workflow. Customers never see internal
 * operational terminology: no "On hold", no "Store transfer requested", no
 * mixed partial-progress jargon, no staff notes. The store-transfer case
 * (internal On hold + transfer label, stock coming from another associated
 * store) deliberately reads as a normal processing state to the customer.
 */

export type CustomerOrderStatus =
  | 'PROCESSING'
  | 'PRE_ORDER'
  | 'CONFIRMED'
  | 'PREPARING_SHIPMENT'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'RETURN_PROCESSING'
  | 'RETURNED'
  | 'EXCHANGE_PROCESSING'
  | 'EXCHANGED'
  | 'CANCELLED';

/** Internal order/line status → stable customer-facing status code. */
export function customerOrderStatus(internalStatus: string): CustomerOrderStatus {
  switch (internalStatus) {
    case 'PENDING':
    case 'ON_HOLD': // includes the store-transfer case — never exposed as such
    case 'MIXED':
    case 'PD_PROCESSING':
    case 'PX_PROCESSING':
      return 'PROCESSING';
    case 'PRE_ORDER':
      return 'PRE_ORDER';
    case 'CONFIRMED':
      return 'CONFIRMED';
    case 'READY_TO_DISPATCH':
    case 'PACKAGED':
      return 'PREPARING_SHIPMENT';
    case 'DISPATCHED':
    case 'PARTIALLY_DELIVERED':
      return 'SHIPPED';
    case 'DELIVERED':
      return 'DELIVERED';
    case 'RETURN_PROCESSING':
    case 'DAMAGED':
    case 'LOST':
      return 'RETURN_PROCESSING';
    case 'RETURNED':
      return 'RETURNED';
    case 'EXCHANGE_PROCESSING':
    case 'PARTIALLY_EXCHANGED':
      return 'EXCHANGE_PROCESSING';
    case 'EXCHANGED':
      return 'EXCHANGED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'PROCESSING';
  }
}

/** Friendly label for storefronts that do not localize the codes themselves. */
export const CUSTOMER_STATUS_LABELS: Record<CustomerOrderStatus, string> = {
  PROCESSING: 'Order processing',
  PRE_ORDER: 'Pre-order',
  CONFIRMED: 'Confirmed',
  PREPARING_SHIPMENT: 'Preparing shipment',
  SHIPPED: 'Shipped',
  DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Return processing',
  RETURNED: 'Returned',
  EXCHANGE_PROCESSING: 'Exchange processing',
  EXCHANGED: 'Exchanged',
  CANCELLED: 'Cancelled',
};

export function customerStatusLabel(internalStatus: string): { status: CustomerOrderStatus; label: string } {
  const status = customerOrderStatus(internalStatus);
  return { status, label: CUSTOMER_STATUS_LABELS[status] };
}
