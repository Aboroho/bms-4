import 'server-only';
import type { InventoryBucket } from '@prisma/client';

import type { AdjustmentType } from '../../application/commands/adjustments';
import { can, canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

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
export function canOverrideWorkflowBuckets(user: SessionUser, storeId?: string): boolean {
  if (user.isSuperAdmin) return true;
  // The override is exercised against one specific store's stock, so it is
  // authorised there — holding it in the globally selected store but not in
  // the adjustment's store must not suffice.
  return storeId ? canInStore(user, storeId, 'inventory.override') : can(user, 'inventory.override');
}
