import 'server-only';
import type { InventoryBucket } from '@prisma/client';
import { type SessionUser } from '@/lib/auth/session';
import type { AdjustmentType } from '../../application/commands/adjustments';

export function adjustmentTypeOf(line: { sourceBucket: InventoryBucket; destinationBucket: InventoryBucket }): AdjustmentType {
  if (line.sourceBucket === 'NULL' && line.destinationBucket === 'AVAILABLE') return 'STOCK_INCREASE';
  if (line.sourceBucket === 'AVAILABLE' && line.destinationBucket === 'NULL') return 'STOCK_DECREASE';
  if (line.sourceBucket === 'AVAILABLE' && line.destinationBucket === 'DAMAGED') return 'MARK_DAMAGED';
  if (line.sourceBucket === 'DAMAGED' && line.destinationBucket === 'AVAILABLE') return 'RECOVER_DAMAGED';
  return 'OTHER_CORRECTION';
}

/**
 * Whether this user may post an other correction that reaches a workflow bucket.
 * It is the same override right that governs negative stock, because it lets a
 * human overrule the documents that normally account for those units.
 */
export function canOverrideWorkflowBuckets(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('inventory.override');
}
