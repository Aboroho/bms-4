import 'server-only';

import { type Tx } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { suggestReadyParcelAllocation, type ReadyParcelAllocation } from '@/features/inventory/domain/policies/ready-parcel.policy';
import type { ReadyParcelOrderSnapshot } from '@/features/inventory/domain/ready-parcel.types';
import { READY_ORDER_INCLUDE, RackState, ReadyParcelEntryRecord, ReadyParcelOrderRecord, loadRackState, orderSnapshot, packagedAllocations, readOrderSnapshot, snapshotLines } from '../queries/ready-parcel-page';
import { type SessionUser } from '@/lib/auth/session';

export const READY_PARCEL_SCOPE = 'inventory.ready-parcel';
export function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, stableValue(child)]));
  }
  return value;
}

export function snapshotsEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

export async function findReadyOrder(tx: Tx, orderId: string): Promise<ReadyParcelOrderRecord> {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: READY_ORDER_INCLUDE });
  if (!order) throw new NotFoundError('Order');
  return order;
}

export async function assertOrderSnapshotStillReady(
  tx: Tx,
  orderId: string,
  storeId: string,
  frozenSnapshot: ReadyParcelOrderSnapshot,
): Promise<ReadyParcelOrderRecord> {
  const order = await findReadyOrder(tx, orderId);
  if (
    order.storeId !== storeId || order.status !== 'READY_TO_DISPATCH' || order.readyParcelRackOutBatchId ||
    order.packagedAt || !snapshotsEqual(orderSnapshot(order), frozenSnapshot)
  ) {
    throw new ConflictError(`Order ${frozenSnapshot.code} changed after this batch started. Its saved parcel cannot be applied; resume or discard the batch.`);
  }
  return order;
}

export function rackShortages(
  order: ReadyParcelOrderSnapshot,
  rackState: RackState,
  packaged: ReadyParcelAllocation[],
): string[] {
  const availability = suggestReadyParcelAllocation({
    lines: snapshotLines(order),
    rackStocks: rackState.rackStocks,
    packagedAllocations: packaged,
    pendingByStockItem: rackState.pendingByStockItem,
  });
  return availability.variants
    .filter((variant) => variant.shortfall > 0)
    .map((variant) => {
      const skus = [...new Set(order.lines.filter((line) => line.stockItemId === variant.stockItemId).map((line) => line.sku))];
      return `${skus.join(', ')}: Insufficient quantity in the rack. Required: ${variant.requested} | Available in racks: ${variant.planned}.`;
    });
}

export async function refreshUnfrozenSuggestions(
  tx: Tx,
  storeId: string,
  entries: ReadyParcelEntryRecord[],
): Promise<ReadyParcelEntryRecord[]> {
  const stockItemIds = entries.flatMap((entry) => readOrderSnapshot(entry.orderSnapshot)?.lines.map((line) => line.stockItemId) ?? []);
  const rackState = await loadRackState(tx, storeId, stockItemIds);
  const reserved = packagedAllocations(entries);
  const refreshed: ReadyParcelEntryRecord[] = [];
  for (const entry of entries) {
    const order = readOrderSnapshot(entry.orderSnapshot);
    if (!order || entry.decision === 'PACKAGED') {
      refreshed.push(entry);
      continue;
    }
    const suggestion = suggestReadyParcelAllocation({
      lines: snapshotLines(order),
      rackStocks: rackState.rackStocks,
      packagedAllocations: reserved,
      pendingByStockItem: rackState.pendingByStockItem,
    });
    await tx.readyParcelBatchOrder.update({
      where: { id: entry.id },
      data: { suggestion: suggestion as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
    });
    refreshed.push({ ...entry, suggestion: suggestion as unknown as Prisma.JsonValue, version: entry.version + 1 });
  }
  return refreshed;
}

export async function createEvent(
  tx: Tx,
  input: {
    batchId: string;
    eventType: string;
    user: SessionUser;
    sequence?: number | null;
    fromDecision?: string | null;
    toDecision?: string | null;
    detail?: unknown;
  },
): Promise<void> {
  await tx.readyParcelBatchEvent.create({
    data: {
      batchId: input.batchId,
      eventType: input.eventType,
      sequence: input.sequence ?? null,
      fromDecision: input.fromDecision ?? null,
      toDecision: input.toDecision ?? null,
      actorId: input.user.id,
      actorName: input.user.name,
      ...(input.detail === undefined ? {} : { detail: input.detail as Prisma.InputJsonValue }),
    },
  });
}
