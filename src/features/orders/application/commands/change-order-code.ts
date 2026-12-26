import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { reserveDocumentNumberFloor } from '@/lib/documents';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Changing an order CODE (the human-readable `Order.code`, never the primary
 * key) before dispatch.
 *
 * Invariants this command protects:
 *
 * - Authorization is `orders.change_code` in the store that OWNS the order,
 *   checked server-side against the loaded row — never a client claim.
 * - Only pre-dispatch orders can be renamed. Dispatch is detected from BOTH
 *   `dispatchedAt` and the lifecycle history (`OrderStatusHistory` rows that
 *   moved the order to DISPATCHED), so an order dispatched earlier and later
 *   moved elsewhere (e.g. back through an override) still cannot be renamed.
 * - Courier invoices are immutable history. A Steadfast parcel is booked
 *   under the order code at booking time, and booking attempts keep that
 *   invoice forever. When an existing consignment/attempt invoice differs
 *   from the order's current code, it is pinned into
 *   `CourierConsignment.metadata.bookingInvoice` inside the same transaction
 *   so status sync and webhooks keep reconciling the parcel by its ORIGINAL
 *   invoice — renaming never rewrites an attempt and never looks a parcel up
 *   under the new code. New attempts after a rename simply use the new code.
 * - A manual code inside the automatic `ORD-######` series raises the
 *   document sequence floor in the same transaction, so the generator can
 *   never mint the same code for a future order.
 * - Uniqueness is enforced by the column's unique constraint under the
 *   optimistic version check: a concurrent rename or edit fails with a
 *   version conflict instead of silently overwriting anything.
 */

const MAX_CODE_LENGTH = 30; // Order.code is VarChar(30).
/** Letters/digits with `-`/`_` separators — the established code conventions. */
const CODE_PATTERN = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/;
const AUTO_ORDER_CODE_PATTERN = /^ORD-(\d+)$/i;

export type ChangeOrderCodeInput = {
  orderId: string;
  newCode: string;
  /** Optimistic-lock version the caller read with the order page. */
  expectedVersion: number;
};

export type ChangeOrderCodeResult = {
  orderId: string;
  previousCode: string;
  code: string;
  version: number;
};

/** Extracts a recorded booking invoice from a consignment payload/metadata. */
function invoiceFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  for (const key of ['invoice', 'orderCode', 'order_code']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** The immutable invoice an existing parcel was booked under, if recoverable. */
function existingBookingInvoice(input: {
  metadata: unknown;
  requestPayload: unknown;
  latestAttemptInvoice: string | null;
  currentCode: string;
}): string | null {
  return (
    invoiceFromPayload(input.metadata) ??
    invoiceFromPayload(input.requestPayload) ??
    input.latestAttemptInvoice ??
    // A live consignment was necessarily booked under the code the order
    // carried at booking time — which is the current code right now.
    input.currentCode
  );
}

export async function changeOrderCode(user: SessionUser, input: ChangeOrderCodeInput): Promise<ChangeOrderCodeResult> {
  const newCode = input.newCode.trim();
  if (newCode.length < 3 || newCode.length > MAX_CODE_LENGTH) {
    throw new ValidationError(`Order code must be between 3 and ${MAX_CODE_LENGTH} characters.`, {
      newCode: [`Must be 3–${MAX_CODE_LENGTH} characters`],
    });
  }
  if (!CODE_PATTERN.test(newCode)) {
    throw new ValidationError('Order code may contain only letters, digits, "-" and "_" (no leading, trailing or repeated separators).', {
      newCode: ['Letters, digits, "-" and "_" only'],
    });
  }

  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: { id: true, code: true, storeId: true, status: true, dispatchedAt: true, version: true },
  });
  if (!order) throw new NotFoundError('Order');
  requireResourceStorePermission(user, order.storeId, 'orders.change_code');

  if (newCode === order.code) {
    throw new ValidationError('That is already this order\'s code.', { newCode: ['Same as the current code'] });
  }

  return withTransaction(async (tx) => {
    // Re-read inside the transaction: the version check below is the
    // optimistic lock, and the dispatched/duplicate facts must be current.
    const current = await tx.order.findUnique({
      where: { id: order.id },
      select: { id: true, code: true, dispatchedAt: true, version: true },
    });
    if (!current) throw new NotFoundError('Order');
    if (current.version !== input.expectedVersion) {
      throw new VersionConflictError('Order');
    }
    if (current.code !== order.code) {
      // Renamed concurrently after the caller's read: surface the same
      // conflict rather than renaming over an unseen change.
      throw new VersionConflictError('Order');
    }

    const dispatchedHistory = await tx.orderStatusHistory.findFirst({
      where: { orderId: current.id, scope: 'ORDER', toStatus: 'DISPATCHED' },
      select: { id: true },
    });
    if (current.dispatchedAt || dispatchedHistory) {
      throw new DomainError('The order code can only be changed before dispatch. This order has already been dispatched.', 'ORDER_CODE_AFTER_DISPATCH');
    }

    const duplicate = await tx.order.findFirst({ where: { code: newCode, id: { not: current.id } }, select: { id: true } });
    if (duplicate) {
      throw new ValidationError(`Order code ${newCode} is already in use by another order.`, {
        newCode: ['Already in use'],
      });
    }

    // Pin the original courier invoice (if any parcel exists) BEFORE the code
    // changes, so reconciliation keeps using the invoice the parcel was
    // actually booked under. Booking attempts are never rewritten.
    const consignment = await tx.courierConsignment.findUnique({
      where: { orderId: current.id },
      select: { id: true, metadata: true, requestPayload: true },
    });
    let pinnedInvoice: string | null = null;
    if (consignment) {
      const latestAttempt = await tx.courierBookingAttempt.findFirst({
        where: { orderId: current.id },
        orderBy: { createdAt: 'desc' },
        select: { invoice: true },
      });
      pinnedInvoice = existingBookingInvoice({
        metadata: consignment.metadata,
        requestPayload: consignment.requestPayload,
        latestAttemptInvoice: latestAttempt?.invoice ?? null,
        currentCode: current.code,
      });
      const metadata = (consignment.metadata && typeof consignment.metadata === 'object' && !Array.isArray(consignment.metadata)
        ? (consignment.metadata as Record<string, unknown>)
        : {});
      if (metadata.bookingInvoice !== pinnedInvoice) {
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: { metadata: { ...metadata, bookingInvoice: pinnedInvoice } as Prisma.InputJsonValue },
        });
      }
    }

    let updated;
    try {
      updated = await tx.order.updateMany({
        where: { id: current.id, version: input.expectedVersion },
        data: { code: newCode, version: { increment: 1 } },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ValidationError(`Order code ${newCode} is already in use by another order.`, {
          newCode: ['Already in use'],
        });
      }
      throw error;
    }
    if (updated.count !== 1) {
      throw new VersionConflictError('Order');
    }

    // A manual code inside the automatic series must never be re-minted.
    const autoMatch = AUTO_ORDER_CODE_PATTERN.exec(newCode);
    if (autoMatch) {
      const floor = Number.parseInt(autoMatch[1]!, 10);
      if (Number.isSafeInteger(floor) && floor > 0) {
        await reserveDocumentNumberFloor(tx, 'ORDER', floor);
      }
    }

    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_CODE_CHANGED',
      entityType: 'Order',
      entityId: current.id,
      entityRef: newCode,
      storeId: order.storeId,
      beforeData: { code: current.code },
      afterData: { code: newCode, ...(pinnedInvoice && pinnedInvoice !== newCode ? { courierBookingInvoice: pinnedInvoice } : {}) },
    });

    return { orderId: current.id, previousCode: current.code, code: newCode, version: input.expectedVersion + 1 };
  });
}
