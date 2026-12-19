import type { PurchaseStatus } from '@prisma/client';

/** All purchase lifecycle statuses available to list filters. */
export const PURCHASE_STATUS_FILTERS = [
  'PENDING',
  'PARTIALLY_RECEIVED',
  'COMPLETE',
  'CANCELLED',
] as const satisfies readonly PurchaseStatus[];

export type PurchaseStatusFilter = (typeof PURCHASE_STATUS_FILTERS)[number];
