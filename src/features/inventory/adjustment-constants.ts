import type { AdjustmentReasonKind, StockBucket } from '@prisma/client';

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
  WRITE_OFF: 'Write-off (damaged)',
  OTHER: 'Other',
};

/** Buckets a user may adjust. Each writes to its own balance column. */
export const ADJUSTABLE_BUCKETS: Array<{ value: StockBucket; label: string }> = [
  { value: 'SELLABLE', label: 'Sellable stock' },
  { value: 'DAMAGED', label: 'Damaged stock' },
  { value: 'PENDING_INSPECTION', label: 'Pending inspection' },
];
