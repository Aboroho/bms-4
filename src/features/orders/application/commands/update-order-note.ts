import 'server-only';

import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';
import { ORDER_STATUS_LABELS } from '@/features/orders/domain/status';
import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';

export type OrderNoteKind = 'internal' | 'courier';

const NOTE_COLUMN: Record<OrderNoteKind, 'internalNote' | 'courierNote'> = {
  internal: 'internalNote',
  courier: 'courierNote',
};

/** Longest value each note accepts — mirrors the existing order schemas. */
const NOTE_MAX_LENGTH: Record<OrderNoteKind, number> = {
  internal: 1000,
  courier: 500,
};

/**
 * Updates exactly ONE of the order's two notes — never both, never the rest of
 * the order.
 *
 * Internal and courier notes each have exactly one stored value, in the
 * existing `internalNote` / `courierNote` columns. This command writes the
 * single requested column and nothing else: no pricing, no lines, no customer
 * payload is submitted, and saving one note can never overwrite the other.
 *
 * Authorization reuses the order-edit rules: store access, `orders.edit`, and
 * the after-dispatch restriction (booked, dispatched or settled orders also
 * require `orders.edit_after_dispatch`). Concurrency uses the order's
 * optimistic-lock version, and the change is recorded through the existing
 * activity audit with its before/after values.
 */
export async function updateOrderNote(
  user: SessionUser,
  input: { orderId: string; note: OrderNoteKind; value: string | null; expectedVersion: number },
): Promise<{ id: string; note: OrderNoteKind; value: string | null; version: number }> {
  if (!user.isSuperAdmin && !can(user, 'orders.edit')) {
    throw new ForbiddenError('You need the "orders.edit" permission to change this order.');
  }
  const column = NOTE_COLUMN[input.note];
  const value = input.value?.trim() ? input.value.trim() : null;
  if (value && value.length > NOTE_MAX_LENGTH[input.note]) {
    throw new ValidationError(
      `The ${input.note === 'internal' ? 'internal' : 'courier'} note accepts at most ${NOTE_MAX_LENGTH[input.note]} characters.`,
      { value: ['Too long'] },
    );
  }

  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        status: true,
        isExchange: true,
        channel: true,
        courierStatus: true,
        settlementStatus: true,
        internalNote: true,
        courierNote: true,
        consignment: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    if (order.channel === 'IN_STORE' && input.note === 'courier') {
      throw new DomainError('Counter sales have no courier note.', 'COURIER_NOTE_NOT_APPLICABLE');
    }
    if (order.version !== input.expectedVersion) throw new VersionConflictError('order');

    // The same after-dispatch restriction as every other order edit.
    const dispatchedOrLater = !['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(order.status);
    const courierBooked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    const restricted = dispatchedOrLater || courierBooked || order.settlementStatus === 'SETTLED';
    if (restricted && !user.isSuperAdmin && !can(user, 'orders.edit_after_dispatch')) {
      throw new DomainError(
        `A ${ORDER_STATUS_LABELS[order.status].toLowerCase()} or courier-booked order can only be edited with the "orders.edit_after_dispatch" permission.`,
        'EDIT_REQUIRES_ADMIN',
      );
    }

    const previousValue = order[column];
    if (previousValue === value) {
      // Nothing to write; report the current state so the UI can settle.
      return { id: order.id, note: input.note, value, version: order.version };
    }

    const claimed = await tx.order.updateMany({
      where: { id: order.id, version: input.expectedVersion },
      data: {
        // Only the requested note column is written — the other note and every
        // business field stay exactly as they are.
        ...(input.note === 'internal' ? { internalNote: value } : { courierNote: value }),
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) throw new VersionConflictError('order');

    await recordActivity(tx, user, {
      module: 'orders',
      action: input.note === 'internal' ? 'ORDER_INTERNAL_NOTE_UPDATED' : 'ORDER_COURIER_NOTE_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: null,
      beforeData: { note: previousValue },
      afterData: { note: value },
    });

    return { id: order.id, note: input.note, value, version: order.version + 1 };
  });
}
