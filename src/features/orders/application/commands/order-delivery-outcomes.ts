import 'server-only';
import type { CourierStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { resolveNotificationTx } from '@/lib/notifications';
import { IN_FLIGHT_LINE_STATUSES } from '@/features/orders/domain/status';

import { canResolveDeliveryAttention } from '@/features/orders/domain/permissions';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/server';
import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';
import { canInStore, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Records a courier delivery report. The courier dimension never changes an
 * order or line status (§13); a mismatch only raises the attention flag.
 */
export async function applyCourierDeliveryPolicy(
  tx: Tx,
  orderId: string,
  courierStatus: 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED',
  detail: { providerName: string; rawStatus: string; note?: string | null; courierEventId?: string | null },
): Promise<void> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, code: true, storeId: true, status: true, attentionNeeded: true, version: true, lines: { select: { status: true } } },
  });
  if (!order) throw new NotFoundError('Order');

  const lineStatuses = order.lines.filter((line) => line.status !== 'CANCELLED').map((line) => line.status);
  const total = lineStatuses.length;
  const delivered = lineStatuses.filter((status) => status === 'DELIVERED').length;
  const outcomesMatch =
    courierStatus === 'DELIVERED' ? total > 0 && delivered === total
      : courierStatus === 'RETURNED' ? total > 0 && lineStatuses.every((status) => ['RETURNED', 'DAMAGED', 'LOST'].includes(status))
        : delivered > 0 && delivered < total;
  const needsReview = !outcomesMatch;
  const reason = needsReview
    ? `${detail.providerName} reports ${courierStatus.replaceAll('_', ' ').toLowerCase()}, but the recorded line outcomes do not match.${detail.note ? ` ${detail.note}` : ''}`
    : `${detail.providerName} reports ${courierStatus.replaceAll('_', ' ').toLowerCase()}; recorded quantity outcomes match.`;

  if (needsReview && !order.attentionNeeded) {
    const changed = await tx.order.updateMany({
      where: { id: order.id, attentionNeeded: false, version: order.version },
      data: {
        attentionNeeded: true,
        attentionNeededAt: new Date(),
        attentionNeededResolvedAt: null,
        attentionNeededResolvedById: null,
        attentionNeededResolution: null,
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) throw new VersionConflictError('order');
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: 'false', toStatus: 'true', scope: 'ATTENTION', reason, actorName: detail.providerName, isSystem: true },
    });
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'DELIVERY_ATTENTION_RAISED',
        detail: reason,
        actorName: detail.providerName,
        isSystem: true,
        courierEventId: detail.courierEventId ?? null,
      },
    });
  }
  await tx.orderDeliveryLog.create({
    data: {
      orderId: order.id,
      event: 'COURIER_DELIVERY_REPORT',
      detail: `${detail.rawStatus}${detail.note ? ` · ${detail.note}` : ''}`.slice(0, 1000),
      actorName: detail.providerName,
      isSystem: true,
      courierEventId: detail.courierEventId ?? null,
    },
  });
  await recordActivity(tx, null, {
    module: 'orders',
    action: 'COURIER_DELIVERY_REPORT',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    afterData: { courierStatus, lineOutcomesChanged: false, attentionNeeded: needsReview },
  });
}

/** Applies a courier status without ever touching the order or line status. */
export async function setCourierStatusFromProvider(
  tx: Tx,
  orderId: string,
  courierStatus: CourierStatus,
  detail: {
    note?: string | null;
    actorName?: string;
    isSystem?: boolean;
    trackingCode?: string | null;
    consignmentStatus?: string | null;
    /** Courier webhook event this status came from, when it came from a webhook. */
    courierEventId?: string | null;
  },
): Promise<{ changed: boolean; needsSync: boolean }> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, courierStatus: true, status: true } });
  if (!order) throw new NotFoundError('Order');
  const changed = order.courierStatus !== courierStatus;
  const courierFinal = ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED'].includes(courierStatus);
  const statusMatches =
    (courierStatus === 'DELIVERED' && order.status === 'DELIVERED') ||
    (courierStatus === 'PARTIAL_DELIVERED' && order.status === 'PARTIALLY_DELIVERED') ||
    (courierStatus === 'RETURNED' && ['RETURNED', 'DAMAGED', 'PARTIALLY_DELIVERED'].includes(order.status)) ||
    (courierStatus === 'CANCELLED' && order.status === 'CANCELLED');
  const needsSync = changed && courierFinal && !statusMatches;
  await tx.order.update({
    where: { id: orderId },
    data: {
      courierStatus,
      ...(changed ? { courierSyncStatus: needsSync ? 'REQUIRED' : 'OK' } : {}),
      version: { increment: 1 },
    },
  });
  if (changed) {
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.courierStatus,
        toStatus: String(courierStatus),
        scope: 'COURIER',
        reason: detail.note ?? null,
        actorName: detail.actorName ?? 'Courier',
        isSystem: detail.isSystem ?? true,
      },
    });
    await tx.orderDeliveryLog.create({
      data: {
        orderId,
        event: `COURIER_${courierStatus}`,
        detail: detail.note ?? null,
        actorName: detail.actorName ?? 'Courier',
        isSystem: detail.isSystem ?? true,
        courierEventId: detail.courierEventId ?? null,
      },
    });
    await enqueueEcommerceTrackingEvent(tx, order.id, `courier.${courierStatus.toLowerCase()}`);
  }
  return { changed, needsSync };
}

export async function resolveDeliveryAttention(user: SessionUser, orderId: string, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new ValidationError('A resolution reason of at least 5 characters is required.', { reason: ['Required'] });
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, code: true, storeId: true, status: true, isExchange: true, attentionNeeded: true, courierStatus: true, version: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    /*
     * Resolving a delivery attention flag is authorised in the store that owns
     * the order, and by the granular line-outcome permissions — marking
     * quantities delivered or handling a return outcome. Order-level permissions
     * never imply one of them.
     */
    if (!user.isSuperAdmin && !canResolveDeliveryAttention((key) => canInStore(user, order.storeId, key))) {
      throw new ForbiddenError('You need delivery or line-outcome permissions for this order’s store to resolve this attention flag.');
    }
    assertOrderNotCancelledExchange(order);
    if (!order.attentionNeeded) return;

    /*
     * A dispatched order keeps its un-invoiced lines at `Dispatched` until an
     * outcome is recorded, so those are the quantities the courier's report has
     * not accounted for yet (§3.3.5, §4).
     */
    const unresolved = await tx.orderLine.count({
      where: { orderId: order.id, status: { in: IN_FLIGHT_LINE_STATUSES } },
    });
    if (unresolved > 0 && ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'].includes(order.courierStatus)) {
      throw new DomainError(
        `Record the outcome for all dispatched quantities before resolving this attention flag (${unresolved} line(s) still without an outcome).`,
        'DELIVERY_OUTCOMES_OUTSTANDING',
      );
    }
    const outstandingLinks = await tx.exchangeLink.count({ where: { originalOrderId: order.id, status: 'PROCESSING' } });
    if (outstandingLinks > 0) {
      throw new DomainError('Receive the linked exchange goods before clearing this flag.', 'LINKED_RECEIPTS_OUTSTANDING');
    }

    const resolvedAt = new Date();
    const changed = await tx.order.updateMany({
      where: { id: order.id, attentionNeeded: true, version: order.version },
      data: {
        attentionNeeded: false,
        attentionNeededResolvedAt: resolvedAt,
        attentionNeededResolvedById: user.id,
        attentionNeededResolution: reason,
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) throw new ConflictError('This delivery attention flag was resolved by another staff member.');
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, fromStatus: 'true', toStatus: 'false', scope: 'ATTENTION', reason, actorId: user.id, actorName: user.name, isSystem: false },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'DELIVERY_ATTENTION_RESOLVED', detail: reason, actorId: user.id, actorName: user.name, isSystem: false },
    });
    await recordActivity(tx, user, {
      module: 'orders', action: 'DELIVERY_ATTENTION_RESOLVED', entityType: 'Order', entityId: order.id,
      entityRef: order.code, storeId: order.storeId, reason,
      beforeData: { attentionNeeded: true }, afterData: { attentionNeeded: false },
    });
    await resolveNotificationTx(tx, 'COURIER_DELIVERY_ATTENTION', order.id);
  });
}
