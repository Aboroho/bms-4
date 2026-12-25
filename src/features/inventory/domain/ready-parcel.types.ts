import type { ReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';
import type { ReadyParcelConflict } from '@/features/inventory/domain/ready-parcel-messages';

export type ReadyParcelOrderLineSnapshot = {
  id: string;
  stockItemId: string;
  position: number;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  imageUrl: string | null;
  productType: string;
  quantity: number;
  status: string;
  unitPrice: string;
  lineTotal: string;
};

export type ReadyParcelOrderSnapshot = {
  id: string;
  code: string;
  storeId: string;
  status: string;
  version: number;
  orderDate: string;
  createdAt: string;
  updatedAt: string;
  channel: string;
  customerName: string;
  customerPhone: string | null;
  deliveryAddress: string | null;
  deliveryDistrict: string | null;
  deliveryUpazila: string | null;
  deliveryNote: string | null;
  deliveryCharge: string;
  lines: ReadyParcelOrderLineSnapshot[];
};

export type ReadyParcelDecisionValue = 'UNPROCESSED' | 'PACKAGED' | 'SKIPPED';
export type ReadyParcelBatchState = 'IN_PROGRESS' | 'PAUSED' | 'COMPLETED' | 'DISCARDED';

export type ReadyParcelBatchSummary = {
  id: string;
  storeId: string;
  storeName: string;
  status: ReadyParcelBatchState;
  creatorName: string;
  discardedByName: string | null;
  createdAt: string;
  completedAt: string | null;
  currentSequence: number;
  totalOrders: number;
  packagedCount: number;
  skippedCount: number;
  unprocessedCount: number;
  version: number;
};

export type ReadyParcelEntryView = {
  id: string;
  sequence: number;
  decision: ReadyParcelDecisionValue;
  version: number;
  order: ReadyParcelOrderSnapshot;
  savedAllocation: ReadyParcelAllocation | null;
  suggestion: ReadyParcelAllocation;
  /** Deduplicated, staff-ready sentences. Never a database ID. */
  conflicts: ReadyParcelConflict[];
};

export type ReadyParcelRackMutationSnapshot = {
  rackId: string;
  rackNumber: number;
  stockItemId: string;
  rackStockId: string;
  quantity: number;
  beforeQuantity: number;
  afterQuantity: number;
  beforeVersion: number;
  afterVersion: number;
};

export type ReadyParcelCompletedOrderSnapshot = {
  sequence: number;
  decision: 'PACKAGED' | 'SKIPPED';
  order: ReadyParcelOrderSnapshot;
  allocation: ReadyParcelAllocation | null;
  movementIds: string[];
  rackMutations: ReadyParcelRackMutationSnapshot[];
};

export type ReadyParcelFinalSnapshot = {
  snapshotVersion: 1;
  batchId: string;
  store: { id: string; name: string };
  createdBy: { id: string; name: string };
  confirmedBy: { id: string; name: string };
  createdAt: string;
  completedAt: string;
  rackMutations: ReadyParcelRackMutationSnapshot[];
  totalOrders: number;
  packagedCount: number;
  skippedCount: number;
  orders: ReadyParcelCompletedOrderSnapshot[];
};

export type ReadyParcelWorkflowView = {
  batch: ReadyParcelBatchSummary & {
    createdById: string;
    snapshot: ReadyParcelFinalSnapshot | null;
  };
  entries: ReadyParcelEntryView[];
  eligibleOrderCount: number;
  canStart: boolean;
};

/**
 * Rack work that must be finished before a new batch can start. Every field is
 * display-ready: the product name and SKU are resolved on the server so no raw
 * database ID is ever sent to the browser.
 */
export type ReadyParcelPendingWorkBlocker = {
  stockItemId: string;
  productId: string;
  productName: string;
  sku: string;
  variantLabel: string | null;
  pendingIn: number;
  pendingOut: number;
};

export type ReadyParcelStartReadiness = {
  blocked: boolean;
  blockers: ReadyParcelPendingWorkBlocker[];
  pendingInHref: string | null;
  pendingOutHref: string | null;
};

export type ReadyParcelHistoryResult = {
  batches: ReadyParcelBatchSummary[];
};

/**
 * The Ready Parcel page payload. Batch history is deliberately absent: it is
 * fetched on demand by a separate permission-checked read, so opening the page
 * never loads historical batch records.
 */
export type ReadyParcelPageData = {
  store: { id: string; name: string };
  eligibleOrderCount: number;
  canStart: boolean;
  activeBatch: ReadyParcelBatchSummary | null;
  startReadiness: ReadyParcelStartReadiness;
  workspace: ReadyParcelWorkflowView | null;
};
