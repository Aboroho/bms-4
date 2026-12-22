import 'server-only';

import { type Tx } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { DomainError, NotFoundError, VersionConflictError } from '@/lib/errors';
import { assertStoreAccess } from '../queries/ready-parcel-page';
import { type SessionUser } from '@/lib/auth/session';

export async function lockStore(tx: Tx, user: SessionUser, storeId: string): Promise<{ id: string; name: string }> {
  const rows = await tx.$queryRaw<Array<{ id: string; name: string; isActive: boolean }>>`
    SELECT "id", "name", "isActive" FROM "Store" WHERE "id" = ${storeId} FOR UPDATE
  `;
  const store = rows[0];
  if (!store) throw new NotFoundError('Store');
  assertStoreAccess(user, storeId);
  if (!store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
  return { id: store.id, name: store.name };
}

export async function lockBatch(tx: Tx, input: { batchId: string; storeId: string; expectedBatchVersion: number }) {
  const rows = await tx.$queryRaw<Array<{
    id: string;
    storeId: string;
    status: string;
    version: number;
    currentSequence: number;
    createdById: string;
    createdByName: string;
    createdAt: Date;
  }>>`
    SELECT "id", "storeId", "status", "version", "currentSequence", "createdById", "createdByName", "createdAt"
    FROM "ReadyParcelBatch" WHERE "id" = ${input.batchId} AND "storeId" = ${input.storeId}
    FOR UPDATE
  `;
  const row = rows[0];
  if (!row) throw new NotFoundError('Ready Parcel batch');
  if (row.version !== input.expectedBatchVersion) throw new VersionConflictError('Ready Parcel batch');
  return row;
}

export async function lockEntries(tx: Tx, batchId: string): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ReadyParcelBatchOrder" WHERE "batchId" = ${batchId}
    ORDER BY "sequence" FOR UPDATE
  `;
}

export async function lockOrders(tx: Tx, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" IN (${Prisma.join([...orderIds].sort())})
    ORDER BY "id" FOR UPDATE
  `;
}

export async function lockOrderLines(tx: Tx, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "OrderLine" WHERE "orderId" IN (${Prisma.join([...orderIds].sort())})
    ORDER BY "id" FOR UPDATE
  `;
}
