'use server-only';

import type { SpreadsheetModuleContext } from '@/features/spreadsheet-automation/domain/adapter';
import { LINE_STATUS_LABELS } from '@/features/orders/domain/policies/order-status.policy';
import { buildOrderSnapshotValues, moneyNumber, type OrderSnapshotAggregate } from './order-snapshot';

/**
 * Builds the engine's evaluation context for one order — the server-side
 * half of the Orders adapter. Reuses the legacy snapshot builder for the
 * record values (identical fields, identical authoritative financial
 * calculations, zero business-rule changes) and adds the addressable
 * `order.items` collection whose stable entry identity is the order-line id.
 *
 * The order id travels only as `sourceRecordId` (generated-row key material);
 * it is never a template field. Sync stays read-only: this builds values, it
 * never mutates the order.
 */
export function buildOrderEngineContext(order: OrderSnapshotAggregate): SpreadsheetModuleContext {
  const record = buildOrderSnapshotValues(order);
  return {
    sourceRecordId: order.id,
    record,
    collections: {
      'order.items': order.lines.map((line) => ({
        __id: line.id,
        name: line.productTitle,
        variant: line.variantLabel,
        sku: line.sku,
        quantity: line.quantity,
        unitPrice: moneyNumber(line.unitPrice),
        lineTotal: moneyNumber(line.lineTotal),
        status: LINE_STATUS_LABELS[line.status],
      })),
    },
  };
}
