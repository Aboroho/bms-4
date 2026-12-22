import 'server-only';
import type { CourierStatus, OrderLineStatus, OrderStatus } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { canInStore } from '@/lib/auth/authorize';
import type { PermissionKey } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';


export type OrderForTransition = {
  id: string;
  code: string;
  storeId: string;
  status: OrderStatus;
  version: number;
  readyParcelRackOutBatchId: string | null;
  isExchange: boolean;
  courierStatus: CourierStatus;
  consignment: { id: string; cancelledAt: Date | null } | null;
  lines: Array<{ id: string; stockItemId: string; status: OrderLineStatus; quantity: number; returnedQuantity: number; exchangedQuantity: number }>;
};

export async function loadOrderForTransition(tx: Tx, orderId: string): Promise<OrderForTransition> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, code: true, storeId: true, status: true, version: true, readyParcelRackOutBatchId: true, isExchange: true, courierStatus: true,
      consignment: { select: { id: true, cancelledAt: true } },
      lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return order;
}

/** Non-empty movementIds identify batches confirmed under the former in-transit-on-pack semantics. */
export async function readyParcelMovementIds(tx: Tx, orderId: string, batchId: string): Promise<string[]> {
  const entry = await tx.readyParcelBatchOrder.findFirst({
    where: { orderId, batchId },
    select: { movementIds: true },
  });
  if (!entry || !Array.isArray(entry.movementIds)) return [];
  return entry.movementIds.filter((value): value is string => typeof value === 'string');
}

/**
 * Per-order permission check: the order's owning store decides the scope.
 * Without an explicit store the globally selected store is used.
 */
export function requireOrderPermission(user: SessionUser, permission: PermissionKey, storeId?: string): void {
  if (!canInStore(user, storeId ?? user.activeStoreId, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}
