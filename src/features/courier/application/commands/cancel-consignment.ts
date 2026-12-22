import 'server-only';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { assertOrderNotCancelledExchange } from '@/features/orders/shared';
import { moveLinesToReady, setCourierStatusFromProvider, stockShortagesFor } from '@/features/orders/server';
import { hasCourierCapability, resolveCourierForOrder } from '@/integrations/courier';
import { cancelWithCourier } from '@/integrations/courier/service';

import { loadBookingOrder, requireCourierPermission } from './book-consignment';
import { hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/authorize';

// A normal Ready-to-Dispatch cancellation closes the internal work item even
// if the courier cannot cancel its parcel. Courier cancellation is attempted
// independently and its result is recorded on the courier dimension only.
export async function attemptCourierCancellationForOrderCancellation(
  user: SessionUser,
  orderId: string,
  reason: string,
): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      consignment: { select: { id: true, provider: true, consignmentId: true, trackingCode: true, cancelledAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (!['READY_TO_DISPATCH', 'CANCELLED'].includes(order.status) || !order.consignment || order.consignment.cancelledAt) return;

  const recordFailure = async (detail: string, event = 'COURIER_CANCEL_FAILED') => {
    await withTransaction(async (tx) => {
      await tx.order.update({
        where: { id: order.id },
        data: { courierSyncStatus: 'REQUIRED', courierSyncNote: detail.slice(0, 1000), version: { increment: 1 } },
      });
      await tx.orderDeliveryLog.create({
        data: { orderId: order.id, event, detail, actorId: user.id, actorName: user.name, isSystem: false },
      });
      await recordActivity(tx, user, {
        module: 'orders',
        action: event,
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason,
        afterData: { courierStatus: order.courierStatus, detail },
      });
    });
  };

  // The manual adapter has no courier API: marking it cancelled locally would
  // falsely claim the carrier acknowledged the request.
  if (order.consignment.provider === 'manual') {
    await recordFailure('Manual courier does not support remote cancellation; contact the carrier.', 'COURIER_CANCEL_UNSUPPORTED');
    return;
  }
  if (['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED', 'CANCELLED'].includes(order.courierStatus)) {
    await recordFailure(`Courier cancellation was not attempted because the courier already reports ${order.courierStatus.toLowerCase()}.`, 'COURIER_CANCEL_SKIPPED');
    return;
  }

  try {
    const resolved = await resolveCourierForOrder(order.id);
    if (!resolved || resolved.provider.info.id === 'manual' || !resolved.provider.isConfigured(resolved.credentials)) {
      await recordFailure('Courier cancellation is unavailable because the configured provider or credentials are missing.');
      return;
    }
    if (!hasCourierCapability(resolved.provider, 'cancellation')) {
      await recordFailure(`${resolved.provider.info.name} does not support remote cancellation. Contact the carrier; the order cancellation was not blocked.`, 'COURIER_CAPABILITY_UNSUPPORTED');
      return;
    }
    const result = await cancelWithCourier(resolved.provider, resolved.credentials, order.consignment);
    if (!result.cancelled) {
      await recordFailure(`Courier refused cancellation: ${result.detail ?? 'no detail supplied.'}`);
      return;
    }
    await withTransaction(async (tx) => {
      await tx.courierConsignment.update({
        where: { id: order.consignment!.id },
        data: { cancelledAt: new Date(), status: 'cancelled' },
      });
      await tx.orderDeliveryLog.create({
        data: { orderId: order.id, event: 'COURIER_CANCELLED', detail: result.detail ?? reason, actorId: user.id, actorName: user.name, isSystem: false },
      });
      await setCourierStatusFromProvider(tx, order.id, 'CANCELLED', { note: reason, actorName: user.name, isSystem: false });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'COURIER_CANCELLED',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason,
        beforeData: { courierStatus: order.courierStatus },
        afterData: { courierStatus: 'CANCELLED' },
      });
    });
  } catch (error) {
    await recordFailure(error instanceof Error ? error.message : 'Courier cancellation failed.');
  }
}

/**
 * Resumes a booked order that was paused (On hold) or short-shipped (Pre-order).
 *
 * Policy §3.2: from On hold or Pre-order a booked order goes straight back to
 * Ready to dispatch, and only when every line has the stock to be reserved
 * again (§3.4). The consignment already exists, so nothing is sent to the
 * courier here — this only re-establishes the reservation.
 */
export async function resumeBookedOrder(
  user: SessionUser,
  input: { orderId: string },
): Promise<{ moved: number; from: string }> {
  requireCourierPermission(user);
  return withTransaction(async (tx) => {
    const order = await loadBookingOrder(input.orderId);
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    requireResourceStorePermission(user, order.storeId, 'courier.booking.resume');
    assertOrderNotCancelledExchange(order);
    if (!['ON_HOLD', 'PRE_ORDER'].includes(order.status)) {
      throw new DomainError('Only an On hold or Pre-order order can be resumed to Ready to dispatch.', 'NOT_RESUMABLE');
    }
    if (!order.consignment || order.consignment.cancelledAt) {
      throw new DomainError('This order has no active courier booking to resume.', 'NOT_BOOKED');
    }
    const shortages = await stockShortagesFor(order.id, user);
    if (shortages.length > 0) {
      const first = shortages[0]!;
      throw new DomainError(
        `Not enough stock to resume: ${first.sku} needs ${first.required}, ${first.available} available.`,
        'INSUFFICIENT_STOCK',
      );
    }
    const updated = await tx.order.updateMany({
      where: { id: order.id, status: { in: ['ON_HOLD', 'PRE_ORDER'] }, version: order.version },
      data: { status: 'READY_TO_DISPATCH', version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new ConflictError('The order changed while it was being resumed. Reload and try again.');
    const moved = await moveLinesToReady(tx, user, order.id, order.code, order.storeId, 'Resumed from the courier booking');
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'READY_TO_DISPATCH',
        scope: 'ORDER',
        reason: 'Resumed from the courier booking',
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_BOOKING_RESUMED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { status: order.status },
      afterData: { status: 'READY_TO_DISPATCH', lines: moved.moved },
    });
    return { moved: moved.moved, from: order.status };
  });
}

export async function cancelConsignment(user: SessionUser, input: { orderId: string; reason: string }): Promise<void> {
  requireCourierPermission(user);
  if (input.reason.trim().length < 5) throw new ValidationError('A cancellation reason of at least 5 characters is required.', { reason: ['Required'] });
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      consignment: { select: { id: true, provider: true, consignmentId: true, trackingCode: true, cancelledAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  requireResourceStorePermission(user, order.storeId, 'courier.booking.cancel');
  assertOrderNotCancelledExchange(order);
  if (!order.consignment) throw new DomainError('This order has no consignment to cancel.', 'NO_CONSIGNMENT');
  if (order.status === 'PACKAGED') {
    throw new DomainError('Ready Parcel has already physically removed this parcel from its racks. Keep the live booking for handoff; contact an administrator if the courier cannot accept it.', 'PACKAGED_ORDER_LOCKED');
  }
  if (order.consignment.cancelledAt || order.courierStatus === 'CANCELLED') {
    throw new DomainError('This consignment was already cancelled.', 'ALREADY_CANCELLED');
  }
  if (['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED'].includes(order.courierStatus)) {
    throw new DomainError('The courier already finished this parcel; it cannot be cancelled.', 'COURIER_FINISHED');
  }

  const resolved = await resolveCourierForOrder(order.id);
  let detail: string | null = null;
  if (resolved && resolved.provider.info.id !== 'manual') {
    if (!resolved.provider.isConfigured(resolved.credentials)) {
      throw new DomainError('Courier credentials are missing, so the parcel cannot be cancelled at the courier.', 'COURIER_NOT_CONFIGURED');
    }
    if (!hasCourierCapability(resolved.provider, 'cancellation')) {
      throw new DomainError(`${resolved.provider.info.name} does not support remote cancellation.`, 'COURIER_CAPABILITY_UNSUPPORTED');
    }
    const result = await cancelWithCourier(resolved.provider, resolved.credentials, order.consignment);
    if (!result.cancelled)
      throw new DomainError(`The courier refused the cancellation: ${result.detail ?? 'no detail'}`, 'COURIER_CANCEL_FAILED');
    detail = result.detail;
  }

  await withTransaction(async (tx) => {
    await tx.courierConsignment.update({ where: { id: order.consignment!.id }, data: { cancelledAt: new Date(), status: 'cancelled' } });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'COURIER_CANCELLED', detail: detail ?? input.reason, actorId: user.id, actorName: user.name },
    });
    await setCourierStatusFromProvider(tx, order.id, 'CANCELLED', { note: input.reason, actorName: user.name, isSystem: false });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_CANCELLED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason,
      beforeData: { courierStatus: order.courierStatus },
      afterData: { courierStatus: 'CANCELLED' },
    });
  });
}
