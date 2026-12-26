import 'server-only';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { assertOrderNotCancelledExchange } from '@/features/orders/shared';
import { setCourierStatusFromProvider } from '@/features/orders/server';
import { canTransitionCourier } from '@/features/orders/shared';
import { hasCourierCapability, resolveCourierForOrder } from '@/integrations/courier';
import { trackWithCourier } from '@/integrations/courier/service';
import { type CourierProviderStatus } from '@/integrations/courier/types';
import { toCourierStatus } from '@/integrations/courier/status-map';

import { consignmentBookingInvoice, jsonInput, requireCourierPermission } from './book-consignment';
import { hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/authorize';

/**
 * Pulls the latest status from the courier and applies it. Returns what happened so
 * the UI can explain it — including "the courier reports a status the workflow
 * does not allow", which is exactly the situation the sync flag exists for.
 */
export async function syncCourierStatus(
  user: SessionUser,
  orderId: string,
): Promise<{ status: string; rawStatus: string; changed: boolean; needsSync: boolean; note: string | null; lastSyncedAt: string | null }> {
  requireCourierPermission(user);
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      courierStatus: true,
      courierSyncStatus: true,
      status: true,
      isExchange: true,
      consignment: { select: { id: true, provider: true, consignmentId: true, trackingCode: true, submittedAt: true, status: true, metadata: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  requireResourceStorePermission(user, order.storeId, 'courier.status.sync');
  assertOrderNotCancelledExchange(order);
  if (!order.consignment) throw new DomainError('This order has no consignment to sync.', 'NO_CONSIGNMENT');
  if (order.consignment.provider === 'manual') {
    throw new DomainError('A manually booked parcel cannot be polled — update the status by hand.', 'MANUAL_COURIER');
  }
  const resolved = await resolveCourierForOrder(order.id);
  if (!resolved) throw new DomainError('No courier is configured.', 'NO_COURIER');
  if (!resolved.provider.isConfigured(resolved.credentials)) {
    throw new DomainError('Courier credentials are missing, so the parcel cannot be synced.', 'COURIER_NOT_CONFIGURED');
  }

  const existingMetadata = eventMetadata(order.consignment.metadata);
  const lastSyncedAt = typeof existingMetadata.lastSyncedAt === 'string' ? existingMetadata.lastSyncedAt : null;
  if (lastSyncedAt && Date.now() - Date.parse(lastSyncedAt) < 60_000) {
    const rawStatus = order.consignment.status || 'unknown';
    const storedNormalized = existingMetadata.normalizedStatus;
    const normalizedStatus: CourierProviderStatus = typeof storedNormalized === 'string' && ['booked', 'in_transit', 'delivered', 'partial_delivered', 'returned', 'cancelled', 'unknown'].includes(storedNormalized)
      ? storedNormalized as CourierProviderStatus
      : 'unknown';
    return {
      status: storedNormalized ? toCourierStatus(normalizedStatus) : order.courierStatus,
      rawStatus,
      changed: false,
      needsSync: order.courierSyncStatus === 'REQUIRED',
      note: `${resolved.provider.info.name} status was refreshed recently; webhooks provide live updates and manual refresh is limited to once per minute.`,
      lastSyncedAt,
    };
  }

  if (!hasCourierCapability(resolved.provider, 'tracking')) {
    throw new DomainError(`${resolved.provider.info.name} does not support status tracking.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  }
  const snapshot = await trackWithCourier(resolved.provider, resolved.credentials, {
    consignmentId: order.consignment.consignmentId,
    trackingCode: order.consignment.trackingCode,
    // The parcel was booked under the code it carried THEN; after a
    // pre-dispatch rename the original invoice stays pinned in metadata.
    invoice: consignmentBookingInvoice(order.consignment?.metadata, order.code),
    bookedAt: order.consignment.submittedAt.toISOString(),
  });
  const rawStatus = snapshot.rawStatus || 'unknown';
  const nextStatus = toCourierStatus(snapshot.status);
  const allowed = canTransitionCourier(order.courierStatus, nextStatus);
  const same = order.courierStatus === nextStatus;
  const syncedAt = new Date();

  return withTransaction(async (tx) => {
    const metadata = eventMetadata(order.consignment!.metadata);
    await tx.courierConsignment.update({
      where: { id: order.consignment!.id },
      data: {
        status: rawStatus,
        responsePayload: jsonInput(snapshot.responsePayload),
        metadata: {
          ...metadata,
          rawStatus,
          normalizedStatus: snapshot.status,
          lastSyncedAt: syncedAt.toISOString(),
          ...(snapshot.returnStatus ? { returnStatus: snapshot.returnStatus } : {}),
          ...(snapshot.note ? { latestTrackingMessage: snapshot.note } : {}),
        } as Prisma.InputJsonValue,
      },
    });

    if (snapshot.events.length > 0) {
      const data = snapshot.events.map((event) => {
        const eventPayload = event.payload ?? {
          updated_at: event.at,
          delivery_status: event.rawStatus,
          tracking_message: event.note,
        };
        const eventKey = createHash('sha256')
          .update(`${order.consignment!.id}:${event.at}:${event.rawStatus}:${event.note ?? ''}`)
          .digest('hex');
        const occurredAt = webhookTimestamp(event.at);
        return {
          provider: resolved.provider.info.id,
          providerEventId: `poll:${eventKey}`,
          orderId: order.id,
          eventType: 'tracking_update',
          normalizedStatus: toCourierStatus(event.status),
          payload: jsonInput(eventPayload),
          processingResult: event.note?.slice(0, 500) ?? `Tracking event synchronized from ${resolved.provider.info.name}.`,
          processed: true,
          signatureValid: true,
          processedAt: syncedAt,
          ...(occurredAt ? { receivedAt: occurredAt } : {}),
        };
      });
      await tx.courierEvent.createMany({ data, skipDuplicates: true });
    }

    if (snapshot.status === 'unknown') {
      const note = `${resolved.provider.info.name} reported an unrecognized courier status "${rawStatus}". The raw status was retained and staff review is required.`;
      await tx.order.update({
        where: { id: order.id },
        data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note, version: { increment: 1 } },
      });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'COURIER_STATUS_UNKNOWN',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: note,
        beforeData: { courierStatus: order.courierStatus },
        afterData: { courierStatus: order.courierStatus, rawStatus },
      });
      return {
        status: nextStatus,
        rawStatus,
        changed: false,
        needsSync: true,
        note,
        lastSyncedAt: syncedAt.toISOString(),
      };
    }

    if (same) {
      return {
        status: nextStatus,
        rawStatus,
        changed: false,
        needsSync: order.courierSyncStatus === 'REQUIRED',
        note: snapshot.note,
        lastSyncedAt: syncedAt.toISOString(),
      };
    }
    if (!allowed) {
      await tx.order.update({
        where: { id: order.id },
        data: {
          courierSyncStatus: 'REQUIRED',
          courierSyncNote: `${resolved.provider.info.name} reports ${rawStatus}; the workflow does not allow ${nextStatus} from ${order.courierStatus}.`,
        },
      });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'COURIER_SYNC_CONFLICT',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: `${resolved.provider.info.name} reports ${rawStatus}`,
        beforeData: { courierStatus: order.courierStatus },
        afterData: { reported: nextStatus, rawStatus },
      });
      return {
        status: nextStatus,
        rawStatus,
        changed: false,
        needsSync: true,
        note: `${resolved.provider.info.name} status conflicts with the courier workflow — flag raised for review.`,
        lastSyncedAt: syncedAt.toISOString(),
      };
    }
    const applied = await setCourierStatusFromProvider(tx, order.id, nextStatus, {
      note: snapshot.note,
      actorName: resolved.provider.info.name,
      isSystem: true,
      trackingCode: order.consignment!.trackingCode,
      consignmentStatus: rawStatus,
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_STATUS_SYNCED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { courierStatus: order.courierStatus },
      afterData: { courierStatus: nextStatus, rawStatus, provider: resolved.provider.info.id },
    });
    return {
      status: nextStatus,
      rawStatus,
      changed: applied.changed,
      needsSync: applied.needsSync,
      note: snapshot.note,
      lastSyncedAt: syncedAt.toISOString(),
    };
  });
}

export function eventMetadata(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function webhookTimestamp(raw: string | null): Date | null {
  if (!raw) return null;
  const date = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? null : date;
}
