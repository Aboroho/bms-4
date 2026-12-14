import type { AdjustmentReasonKind, InventoryBucket } from '@prisma/client';

/**
 * Adjustment vocabulary shared by the server service and the client form.
 * Kept free of `server-only` imports so the form can render the same labels the
 * ledger and activity log use.
 */
export const ADJUSTMENT_REASON_LABELS: Record<AdjustmentReasonKind, string> = {
  STOCK_COUNT: 'Stock count correction',
  LOST: 'Lost / missing',
  FOUND: 'Found stock',
  SAMPLE_GIFT: 'Sample or gift',
  WRITE_OFF: 'Write-off',
  DAMAGE_RECOVERY: 'Damaged stock recovered',
  OTHER: 'Other',
};

export const ADJUSTMENT_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  POSTED: 'Posted',
  REVERSED: 'Reversed',
};

/** Which store bucket an adjustment line reads from and writes to. */
export type AdjustmentKind = 'INCREASE' | 'DECREASE' | 'DAMAGE' | 'RECOVER' | 'CORRECTION';

/**
 * The adjustment templates of policy §12. A correction lets the operator pick
 * the source and destination buckets explicitly; every template is still
 * validated server-side (bucket scope, store requirement, non-negative source).
 */
export const ADJUSTMENT_TEMPLATES: Array<{
  value: AdjustmentKind;
  label: string;
  description: string;
  source: InventoryBucket | null;
  destination: InventoryBucket | null;
}> = [
  { value: 'INCREASE', label: 'Stock increase', description: 'Null → On hand at the store', source: 'NULL', destination: 'ON_HAND' },
  { value: 'DECREASE', label: 'Stock decrease', description: 'On hand → Null at the store', source: 'ON_HAND', destination: 'NULL' },
  { value: 'DAMAGE', label: 'Mark damaged', description: 'On hand → Damaged at the store', source: 'ON_HAND', destination: 'DAMAGED' },
  { value: 'RECOVER', label: 'Recover damaged stock', description: 'Damaged → On hand at the store', source: 'DAMAGED', destination: 'ON_HAND' },
  { value: 'CORRECTION', label: 'Other correction', description: 'Choose an explicit source and destination bucket', source: null, destination: null },
];

/** Buckets selectable for a correction. */
export const CORRECTION_BUCKETS: Array<{ value: InventoryBucket; label: string; scope: 'business' | 'store' }> = [
  { value: 'NULL', label: 'Null (balancing)', scope: 'business' },
  { value: 'IN_AIR', label: 'In air', scope: 'business' },
  { value: 'LOST_IN_AIR', label: 'Lost in air', scope: 'business' },
  { value: 'ON_HAND', label: 'On hand', scope: 'store' },
  { value: 'BOOKED', label: 'Booked', scope: 'store' },
  { value: 'INCOMING_TRANSIT', label: 'Incoming transit', scope: 'store' },
  { value: 'OUTGOING_TRANSIT', label: 'Outgoing transit', scope: 'store' },
  { value: 'DAMAGED', label: 'Damaged', scope: 'store' },
  { value: 'COMPLETE', label: 'Complete', scope: 'store' },
  { value: 'LOST', label: 'Lost', scope: 'store' },
];
