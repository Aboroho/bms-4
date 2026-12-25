import { z } from 'zod';
import type { ReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';

const id = z.string().trim().min(1).max(60);
const idempotencyKey = z.string().min(8).max(120);
const version = z.number().int().nonnegative();

const allocationRow = z.object({
  rackId: id,
  rackNumber: z.number().int().positive(),
  quantity: z.number().int().positive(),
  expectedRackQuantity: z.number().int().nonnegative(),
  expectedStockVersion: version,
});

export const readyParcelAllocationSchema = z.object({
  policyVersion: z.literal('lowest-quantity-v1'),
  variants: z.array(z.object({
    stockItemId: id,
    requested: z.number().int().positive(),
    planned: z.number().int().nonnegative(),
    shortfall: z.number().int().nonnegative(),
    pendingIn: z.number().int().nonnegative(),
    pendingOut: z.number().int().nonnegative(),
    blockedByPending: z.boolean(),
    allocations: z.array(allocationRow),
  })),
  lines: z.array(z.object({
    lineId: id,
    stockItemId: id,
    requiredQuantity: z.number().int().positive(),
    shortfall: z.number().int().nonnegative(),
    allocations: z.array(allocationRow),
  })),
});

export function parseReadyParcelAllocation(value: unknown): ReadyParcelAllocation | null {
  const parsed = readyParcelAllocationSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const readyParcelStartSchema = z.object({ storeId: id, idempotencyKey });

const batchBase = {
  storeId: id,
  batchId: id,
  expectedBatchVersion: version,
  idempotencyKey,
};

export const readyParcelBatchActionSchema = z.object(batchBase);
export const readyParcelDecisionSchema = z.object({
  ...batchBase,
  entryId: id,
  expectedEntryVersion: version,
  decision: z.enum(['PACKAGED', 'UNPROCESSED']),
});
export const readyParcelSkipSchema = z.object({
  ...batchBase,
  entryId: id,
  expectedEntryVersion: version,
  expectedSequence: z.number().int().positive(),
  confirmation: z.literal('SKIP'),
});
/** Explicit workspace load (Resume/View a batch) — a read, so no idempotency key. */
export const readyParcelWorkspaceSchema = z.object({ storeId: id, batchId: id });
export const readyParcelDiscardSchema = z.object({
  ...batchBase,
  confirmation: z.literal('DISCARD'),
});
export const readyParcelResetSuggestionSchema = z.object({
  ...batchBase,
  entryId: id,
  expectedEntryVersion: version,
});

/** Batch history is fetched on demand, so it has its own small input. */
export const readyParcelHistorySchema = z.object({
  storeId: id,
  limit: z.number().int().min(1).max(100).optional(),
});
