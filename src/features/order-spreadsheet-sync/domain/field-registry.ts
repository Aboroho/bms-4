/**
 * The BMS order-field registry for spreadsheet templates — the ONLY source of
 * permitted template paths. Client-safe and pure: it carries metadata and
 * examples only, never Prisma models or database access. The server-side
 * snapshot builder (`application/services/order-snapshot.ts`) produces a
 * value for every path listed here; `tests/unit/order-spreadsheet-template.test.ts`
 * pins that contract.
 *
 * Adding a field = one entry here + one value in the snapshot builder.
 * Internal database ids are deliberately never exposed.
 */

export type SpreadsheetFieldValueType = 'text' | 'number' | 'money' | 'date' | 'datetime';

export type SpreadsheetFieldDefinition = {
  path: string;
  label: string;
  category: string;
  description: string;
  valueType: SpreadsheetFieldValueType;
  /** Only `order.code` qualifies: it is the visible external row identifier. */
  canBeMatchingKey?: boolean;
  /** Internal-only information, clearly labelled as such in the editor. */
  internal?: boolean;
  example: string;
};

export const ORDER_CODE_FIELD_PATH = 'order.code';

export const ORDER_SPREADSHEET_FIELDS: readonly SpreadsheetFieldDefinition[] = [
  // Order
  { path: 'order.code', label: 'Order code', category: 'Order', description: 'The visible BMS order code. Required in the matching column.', valueType: 'text', canBeMatchingKey: true, example: 'ORD-1042' },
  { path: 'order.date', label: 'Order date', category: 'Order', description: 'Business date the order was placed.', valueType: 'date', example: '30 Dec 2026' },
  { path: 'order.createdAt', label: 'Created at', category: 'Order', description: 'When the order record was created.', valueType: 'datetime', example: '30 Dec 2026, 02:15 PM' },
  { path: 'order.status', label: 'Order status', category: 'Order', description: 'The order\u2019s derived status (Pending, Confirmed, Delivered, \u2026).', valueType: 'text', example: 'Dispatched' },
  { path: 'order.courierStatus', label: 'Courier status', category: 'Order', description: 'What the courier reports, independent of order status.', valueType: 'text', example: 'In transit' },
  { path: 'order.settlementStatus', label: 'Settlement status', category: 'Order', description: 'Whether the courier has settled payment for this order.', valueType: 'text', example: 'Unsettled' },
  { path: 'order.channel', label: 'Channel', category: 'Order', description: 'How the order arrived (Facebook, In-store, Website, Other).', valueType: 'text', example: 'Facebook' },
  { path: 'order.holdUntil', label: 'Hold until', category: 'Order', description: 'Requested delivery/receiving date, when set.', valueType: 'date', example: '02 Jan 2027' },
  { path: 'order.dispatchedAt', label: 'Dispatched at', category: 'Order', description: 'When the order was physically handed to the courier.', valueType: 'datetime', example: '30 Dec 2026, 05:40 PM' },
  { path: 'order.labels', label: 'Order labels', category: 'Order', description: 'All labels on the order, comma-separated.', valueType: 'text', example: 'Urgent, Fragile' },
  { path: 'order.cancelReason', label: 'Cancel reason', category: 'Order', description: 'Cancellation reason, when the order was cancelled.', valueType: 'text', example: 'Customer asked to cancel' },
  { path: 'order.version', label: 'Order version', category: 'Order', description: 'Diagnostic optimistic-concurrency version.', valueType: 'number', example: '7' },
  { path: 'order.internalNote', label: 'Internal note', category: 'Order', description: 'Internal staff note \u2014 never shown to customers.', valueType: 'text', internal: true, example: 'Call before dispatch' },
  { path: 'order.courierNote', label: 'Courier note', category: 'Order', description: 'Note recorded for the courier booking.', valueType: 'text', internal: true, example: 'Leave at gate' },
  // Store
  { path: 'store.name', label: 'Store name', category: 'Store', description: 'The store that owns the order.', valueType: 'text', example: 'Main Showroom' },
  { path: 'store.code', label: 'Store code', category: 'Store', description: 'The store\u2019s short code.', valueType: 'text', example: 'MAIN' },
  // Customer
  { path: 'customer.name', label: 'Customer name', category: 'Customer', description: 'Customer name on the order.', valueType: 'text', example: 'Rahim Uddin' },
  { path: 'customer.phone', label: 'Customer phone', category: 'Customer', description: 'Customer phone number.', valueType: 'text', example: '01712345678' },
  { path: 'customer.altPhone', label: 'Alternate phone', category: 'Customer', description: 'Alternate phone number, when provided.', valueType: 'text', example: '01812345678' },
  // Delivery
  { path: 'delivery.address', label: 'Delivery address', category: 'Delivery', description: 'Delivery address on the order.', valueType: 'text', example: '12 Test Road' },
  { path: 'delivery.district', label: 'District', category: 'Delivery', description: 'Delivery district.', valueType: 'text', example: 'Bogura' },
  { path: 'delivery.upazila', label: 'Upazila', category: 'Delivery', description: 'Delivery upazila, when provided.', valueType: 'text', example: 'Sadar' },
  { path: 'delivery.note', label: 'Delivery note', category: 'Delivery', description: 'Customer delivery note.', valueType: 'text', example: 'Call on arrival' },
  // Financial (authoritative BMS calculations — see financials domain)
  { path: 'financial.grossAmount', label: 'Gross amount', category: 'Financial', description: 'Gross line total before discounts and delivery charge.', valueType: 'money', example: '2000.00' },
  { path: 'financial.lineDiscountTotal', label: 'Line discounts', category: 'Financial', description: 'Total of per-line discounts.', valueType: 'money', example: '100.00' },
  { path: 'financial.orderDiscountAmount', label: 'Order discount', category: 'Financial', description: 'Order-level discount amount.', valueType: 'money', example: '50.00' },
  { path: 'financial.deliveryCharge', label: 'Delivery charge', category: 'Financial', description: 'Customer-facing delivery charge.', valueType: 'money', example: '60.00' },
  { path: 'financial.collectable', label: 'Collectable amount', category: 'Financial', description: 'Amount the customer must pay: gross \u2212 discounts + delivery charge.', valueType: 'money', example: '1910.00' },
  { path: 'financial.collected', label: 'Total collected', category: 'Financial', description: 'Money recorded against the order (collections).', valueType: 'money', example: '1910.00' },
  { path: 'financial.charges', label: 'Total charges', category: 'Financial', description: 'Courier/manual/system charges recorded against the order.', valueType: 'money', example: '120.00' },
  { path: 'financial.outstanding', label: 'Outstanding amount', category: 'Financial', description: 'Collectable minus collections (never below zero).', valueType: 'money', example: '0.00' },
  { path: 'financial.refunds', label: 'Total refunds', category: 'Financial', description: 'Refunds recorded against the order.', valueType: 'money', example: '0.00' },
  // Courier
  { path: 'courier.provider', label: 'Courier provider', category: 'Courier', description: 'Courier company of the booking, when booked.', valueType: 'text', example: 'Steadfast' },
  { path: 'courier.consignmentId', label: 'Consignment ID', category: 'Courier', description: 'Provider consignment/invoice identifier.', valueType: 'text', example: 'CF-8841' },
  { path: 'courier.trackingCode', label: 'Tracking code', category: 'Courier', description: 'Customer-facing tracking code.', valueType: 'text', example: 'SF8841' },
  { path: 'courier.trackingUrl', label: 'Tracking URL', category: 'Courier', description: 'Tracking link supplied by the courier, when available.', valueType: 'text', example: 'https://steadfast.com.bd/t/SF8841' },
  { path: 'courier.status', label: 'Consignment status', category: 'Courier', description: 'Latest consignment status from the courier.', valueType: 'text', example: 'BOOKED' },
  { path: 'courier.codAmount', label: 'COD amount', category: 'Courier', description: 'Cash-on-delivery amount on the consignment.', valueType: 'money', example: '1910.00' },
  // Line items (aggregated — one spreadsheet row per order)
  { path: 'items.names', label: 'Item names', category: 'Order items', description: 'Product name per line item — one per line, in line order. Multi-line value: line 1 first, line 2 second.', valueType: 'text', example: 'Leather Bag\nCanvas Tote' },
  { path: 'items.variantLabels', label: 'Item variants', category: 'Order items', description: 'Variant per line item, one per line, in the SAME line order as the other item fields. A line without a variant keeps an empty line so every column stays aligned.', valueType: 'text', example: 'Brown / Large\n' },
  { path: 'items.skus', label: 'Item SKUs', category: 'Order items', description: 'SKU per line item — one per line, aligned with the other item fields.', valueType: 'text', example: 'BAG-001\nTOTE-002' },
  { path: 'items.quantities', label: 'Item quantities', category: 'Order items', description: 'Quantity per line item — one per line, aligned with the other item fields.', valueType: 'text', example: '2\n1' },
  { path: 'items.unitPrices', label: 'Item unit prices', category: 'Order items', description: 'Unit price per line item — one per line, aligned with the other item fields.', valueType: 'text', example: '1500.00\n800.00' },
  { path: 'items.lineTotals', label: 'Item line totals', category: 'Order items', description: 'Line total per line item — one per line, aligned with the other item fields.', valueType: 'text', example: '3000.00\n800.00' },
  { path: 'items.statuses', label: 'Item line statuses', category: 'Order items', description: 'Status per line item — one per line, aligned with the other item fields. Line statuses are independent (they reflect splits).', valueType: 'text', example: 'Dispatched\nPending' },
  { path: 'items.summary', label: 'Item summary', category: 'Order items', description: 'Readable one-line-per-item summary with variant, quantity and status.', valueType: 'text', example: 'Leather Bag (Brown / L) \u00d72 \u2014 Dispatched' },
  { path: 'items.count', label: 'Item line count', category: 'Order items', description: 'Number of line rows on the order.', valueType: 'number', example: '2' },
  { path: 'items.totalQuantity', label: 'Total quantity', category: 'Order items', description: 'Sum of all line quantities.', valueType: 'number', example: '3' },
];

const BY_PATH = new Map(ORDER_SPREADSHEET_FIELDS.map((field) => [field.path, field]));

export function getSpreadsheetField(path: string): SpreadsheetFieldDefinition | undefined {
  return BY_PATH.get(path);
}

export function isKnownSpreadsheetField(path: string): boolean {
  return BY_PATH.has(path);
}

export const SPREADSHEET_FIELD_CATEGORIES: string[] = [
  ...new Set(ORDER_SPREADSHEET_FIELDS.map((field) => field.category)),
];
