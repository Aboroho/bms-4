import type { AdjustmentReasonKind, InventoryBucket } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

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
 * The five adjustment types of policy §5.3. A correction lets the operator pick
 * the source and destination buckets explicitly; every template is still
 * validated server-side (bucket scope, store requirement, non-negative source,
 * and workflow buckets only through an authorised other correction).
 */
export const ADJUSTMENT_TEMPLATES: Array<{
  value: AdjustmentKind;
  label: string;
  description: string;
  source: InventoryBucket | null;
  destination: InventoryBucket | null;
}> = [
  { value: 'INCREASE', label: 'Stock increase', description: 'Null → Available at the store', source: 'NULL', destination: 'AVAILABLE' },
  { value: 'DECREASE', label: 'Stock decrease', description: 'Available → Null at the store', source: 'AVAILABLE', destination: 'NULL' },
  { value: 'DAMAGE', label: 'Mark damaged', description: 'Available → Damaged at the store', source: 'AVAILABLE', destination: 'DAMAGED' },
  { value: 'RECOVER', label: 'Recover damaged stock', description: 'Damaged → Available at the store', source: 'DAMAGED', destination: 'AVAILABLE' },
  { value: 'CORRECTION', label: 'Other correction', description: 'Choose an explicit source and destination bucket', source: null, destination: null },
];

/**
 * Buckets selectable for an other correction. Null has no balance and no store
 * (policy §1); every other bucket, including In air and Lost in air, belongs to
 * the adjustment's store.
 */
export const CORRECTION_BUCKETS: Array<{ value: InventoryBucket; label: string; scope: 'none' | 'store' }> = [
  { value: 'NULL', label: 'Null (no balance)', scope: 'none' },
  { value: 'AVAILABLE', label: 'Available', scope: 'store' },
  { value: 'DAMAGED', label: 'Damaged', scope: 'store' },
  { value: 'BOOKED', label: 'Booked (orders)', scope: 'store' },
  { value: 'OUTGOING_TRANSIT', label: 'Outgoing transit (orders)', scope: 'store' },
  { value: 'INCOMING_TRANSIT', label: 'Incoming transit (orders)', scope: 'store' },
  { value: 'COMPLETE', label: 'Complete (orders)', scope: 'store' },
  { value: 'LOST', label: 'Lost (orders)', scope: 'store' },
  { value: 'IN_AIR', label: 'In air (purchases)', scope: 'store' },
  { value: 'LOST_IN_AIR', label: 'Lost in air (purchases)', scope: 'store' },
];
