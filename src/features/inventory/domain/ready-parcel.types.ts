import type { ReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';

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
  conflicts: string[];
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

export type ReadyParcelPageData = {
  store: { id: string; name: string };
  eligibleOrderCount: number;
  canStart: boolean;
  activeBatch: ReadyParcelBatchSummary | null;
  history: ReadyParcelBatchSummary[];
  workspace: ReadyParcelWorkflowView | null;
};
