import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { ConflictError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { UNFINISHED, assertStoreAccess, requireCapability } from '../queries/ready-parcel-page';
import { READY_PARCEL_SCOPE, createEvent } from './ready-parcel-support';
import { lockStore, lockBatch } from './ready-parcel-locks';
import { type SessionUser } from '@/lib/auth/session';


/*
 * Browsing between parcels (next/previous/direct number/overview) is purely
 * client-side state over the loaded workspace — it writes nothing and creates
 * no events. `currentSequence` remains only as the resume bookmark, updated
 * by meaningful mutations (decisions and skips). There is deliberately no
 * navigate operation here.
 */

export async function pauseReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.pause`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'IN_PROGRESS') throw new ConflictError('Only an active batch can be paused.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'IN_PROGRESS' },
      data: { status: 'PAUSED', pausedAt: new Date(), version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_PAUSED', user });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_PAUSED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'PAUSED' },
    });
  });
}

export async function resumeReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.update');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.resume`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (batch.status !== 'PAUSED') throw new ConflictError('Only a paused batch can be resumed.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: 'PAUSED' },
      data: {
        status: 'IN_PROGRESS',
        pausedAt: null,
        resumedById: user.id,
        resumedByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_RESUMED', user, detail: { fromStatus: batch.status } });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_RESUMED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'IN_PROGRESS' },
    });
  });
}

export async function discardReadyParcelBatch(
  user: SessionUser,
  input: { storeId: string; batchId: string; expectedBatchVersion: number; confirmation: 'DISCARD'; idempotencyKey: string },
): Promise<void> {
  requireCapability(user, 'inventory.ready_parcel.discard');
  assertStoreAccess(user, input.storeId);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, `${READY_PARCEL_SCOPE}.discard`);
    await lockStore(tx, user, input.storeId);
    const batch = await lockBatch(tx, input);
    if (!UNFINISHED.includes(batch.status as (typeof UNFINISHED)[number])) throw new ConflictError('Completed or already discarded batches cannot be discarded.');
    const updated = await tx.readyParcelBatch.updateMany({
      where: { id: input.batchId, version: input.expectedBatchVersion, status: { in: [...UNFINISHED] } },
      data: {
        status: 'DISCARDED',
        discardedAt: new Date(),
        discardedById: user.id,
        discardedByName: user.name,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new VersionConflictError('Ready Parcel batch');
    await createEvent(tx, { batchId: input.batchId, eventType: 'BATCH_DISCARDED', user, detail: { noInventoryMovement: true } });
    await recordActivity(tx, user, {
      module: 'inventory.ready-parcel', action: 'READY_PARCEL_BATCH_DISCARDED', entityType: 'ReadyParcelBatch',
      entityId: input.batchId, storeId: input.storeId, beforeData: { status: batch.status }, afterData: { status: 'DISCARDED' },
    });
  });
}
