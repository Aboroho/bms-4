/**
 * The Orders module adapter — how the Orders module presents itself to the
 * reusable spreadsheet automation engine.
 *
 * This is the ONLY place Orders field metadata meets the engine. It is an
 * explicit allow-list: every path below was deliberately chosen, internal
 * database ids and credentials are never listed, and the value map is
 * produced server-side from the same bounded snapshot select the legacy
 * one-row-per-order sync used (`application/services/order-snapshot.ts`).
 *
 * Two surfaces are exposed:
 * - Top-level fields — the full legacy registry, INCLUDING the aggregated
 *   `items.*` fields. Existing worksheet configurations keep working
 *   unchanged; nothing about the legacy one-row-per-order behavior changed.
 * - The `order.items` collection — line items as addressable objects for
 *   `{{#each order.items as item}}`, item-row and unit-row generation. The
 *   collection's stable entry identity is the order-line id; it travels in
 *   the engine context as `__id` for generated-row keys and is deliberately
 *   NOT insertable into templates.
 *
 * Client-safe and pure: metadata only, no Prisma, no server code.
 */

import type { SpreadsheetModuleAdapter, SpreadsheetModuleField } from '@/features/spreadsheet-automation/domain/adapter';
import { ORDER_SPREADSHEET_FIELDS } from './field-registry';

export const ORDERS_MODULE_ID = 'orders';
export const ORDERS_MODULE_NAME = 'Orders';
export const ORDERS_MATCHING_FIELD_PATH = 'order.code';
export const ORDERS_ITEMS_COLLECTION_PATH = 'order.items';
export const ORDERS_ITEMS_ALIAS = 'item';

/**
 * One order line, as a row template or `{{#each order.items as item}}` sees
 * it. Paths follow the engine's `${alias}.${localName}` convention so the
 * validator and the evaluator agree by construction.
 */
export const ORDERS_ITEM_FIELDS: readonly SpreadsheetModuleField[] = [
  { path: 'item.name', label: 'Item name', category: 'Order items', description: 'Product name of the line item.', valueType: 'text', example: 'Leather Bag' },
  { path: 'item.variant', label: 'Item variant', category: 'Order items', description: 'Variant of the line item, when it has one.', valueType: 'text', example: 'Brown / Large' },
  { path: 'item.sku', label: 'Item SKU', category: 'Order items', description: 'SKU of the line item.', valueType: 'text', example: 'BAG-001' },
  { path: 'item.quantity', label: 'Item quantity', category: 'Order items', description: 'Units ordered on the line — drives one-row-per-unit generation.', valueType: 'number', example: '2' },
  { path: 'item.unitPrice', label: 'Item unit price', category: 'Order items', description: 'Unit price of the line item.', valueType: 'money', example: '1500.00' },
  { path: 'item.lineTotal', label: 'Item line total', category: 'Order items', description: 'Line total of the line item (quantity × unit price after line discount).', valueType: 'money', example: '3000.00' },
  { path: 'item.status', label: 'Item status', category: 'Order items', description: 'Status of the line item (independent per line — lines can split).', valueType: 'text', example: 'Dispatched' },
];

export const ORDERS_SPREADSHEET_ADAPTER: SpreadsheetModuleAdapter = {
  moduleId: ORDERS_MODULE_ID,
  moduleName: ORDERS_MODULE_NAME,
  // Legacy aggregated item fields stay top-level so existing worksheets and
  // the newline-aligned `items.*` behavior are untouched.
  fields: ORDER_SPREADSHEET_FIELDS,
  collections: [
    {
      path: ORDERS_ITEMS_COLLECTION_PATH,
      label: 'Order items',
      description: 'The order\u2019s line items, in line order. Use for one row per item or one row per unit.',
      alias: ORDERS_ITEMS_ALIAS,
      itemFields: ORDERS_ITEM_FIELDS,
    },
  ],
  matchingFieldPath: ORDERS_MATCHING_FIELD_PATH,
};
