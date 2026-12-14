import 'server-only';

import { Prisma } from '@prisma/client';
import type { CourierStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import { postMovements } from '@/features/inventory/movement-service';
import { actorFromUser, applyLineTransition, recalculateOrderStatus } from '@/features/orders/transition-service';
import {
  createSteadfastOrder,
  fetchSteadfastStatus,
  normalizeSteadfastStatus,
  SteadfastError,
} from '@/integrations/courier/steadfast-client';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess } from '@/lib/authz';

/**
 * Courier service.
 *
 * Courier status is a dimension of its own. Nothing here changes a line's
 * status except the booking operation, which moves eligible lines to
 * READY_TO_DISPATCH. Webhooks only ever write courier state.
 */

export type CourierAccountSafe = {
  provider: string;
  isActive: boolean;
  isDefault: boolean;
  baseUrl: string | null;
  hasCredentials: boolean;
  webhookConfigured: boolean;
};

export async function getCourierAccount(): Promise<(CourierAccountSafe & { apiKey: string | null; secretKey: string | null; webhookSecret: string | null }) | null> {
  const account = await prisma.courierAccount.findUnique({ where: { provider: 'steadfast' } });
  if (!account) return null;
  return {
    provider: account.provider,
    isActive: account.isActive,
    isDefault: account.isDefault,
    baseUrl: account.baseUrl,
    hasCredentials: Boolean(account.apiKey && account.secretKey),
    webhookConfigured: Boolean(account.webhookSecret),
    apiKey: account.apiKey,
    secretKey: account.secretKey,
    webhookSecret: account.webhookSecret,
  };
}

export async function getCourierAccountSafe(): Promise<CourierAccountSafe | null> {
  const account = await getCourierAccount();
  if (!account) return null;
  return {
    provider: account.provider,
    isActive: account.isActive,
    isDefault: account.isDefault,
    baseUrl: account.baseUrl,
    hasCredentials: account.hasCredentials,
    webhookConfigured: account.webhookConfigured,
  };
}

export async function saveCourierAccount(
  user: SessionUser,
  input: { apiKey?: string | null; secretKey?: string | null; baseUrl?: string | null; webhookSecret?: string | null; isActive?: boolean },
): Promise<void> {
  assertPermission(user, 'courier.settings.manage');
  await withTransaction(async (tx) => {
    const existing = await tx.courierAccount.findUnique({ where: { provider: 'steadfast' } });
    await tx.courierAccount.upsert({
      where: { provider: 'steadfast' },
      create: {
        provider: 'steadfast',
        isActive: input.isActive ?? false,
        isDefault: true,
        apiKey: input.apiKey || null,
        secretKey: input.secretKey || null,
        baseUrl: input.baseUrl || null,
        webhookSecret: input.webhookSecret || null,
      },
      update: {
        isActive: input.isActive ?? existing?.isActive ?? false,
        apiKey: input.apiKey === undefined ? undefined : input.apiKey || null,
        secretKey: input.secretKey === undefined ? undefined : input.secretKey || null,
        baseUrl: input.baseUrl === undefined ? undefined : input.baseUrl || null,
        webhookSecret: input.webhookSecret === undefined ? undefined : input.webhookSecret || null,
      },
    });
    await recordActivity(tx, user, {
      module: 'courier',
      action: 'COURIER_ACCOUNT_UPDATED',
      entityType: 'CourierAccount',
      entityId: 'steadfast',
      metadata: { secretsChanged: input.apiKey !== undefined || input.secretKey !== undefined || input.webhookSecret !== undefined },
    });
  });
}

export type BookingInput = { orderId: string; note?: string | null; trackingCode?: string | null };

/**
 * Books an order with Steadfast.
 *
 * Success: booking row + courier status + eligible lines to READY_TO_DISPATCH.
 * Failure: no booking row, no status change, no movement — the transaction is
 * rolled back and the domain error surfaces to the caller.
 */
export async function bookOrderWithCourier(
  user: SessionUser,
  input: BookingInput,
): Promise<{ bookingId: string; consignmentId: string | null; trackingCode: string | null; courierStatus: CourierStatus }> {
  assertPermission(user, 'orders.courier.book');
  const account = await getCourierAccount();
  if (!account || !account.isActive || !account.apiKey || !account.secretKey) {
    throw new DomainError('The courier account is not configured. Add the Steadfast credentials first.', 'COURIER_NOT_CONFIGURED');
  }

  // Load what we need for the API call before opening the transaction: no HTTP
  // request is ever made inside a database transaction.
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    include: { lines: true, courierBookings: { where: { cancelledAt: null } } },
  });
  if (!order) throw new NotFoundError('Order');
  if (order.courierBookings.length > 0) throw new ConflictError('This order already has an active courier booking.');
  const bookable = order.lines.filter((line) => ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD'].includes(line.status));
  if (bookable.length === 0) {
    throw new DomainError('There are no eligible lines to book (lines are already booked, dispatched or closed).', 'INVALID_STATUS');
  }
  const collectable = Math.max(0, dec(order.customerCollectable).minus(dec(order.amountPaid)).toNumber());

  let response: Awaited<ReturnType<typeof createSteadfastOrder>>;
  try {
    response = await createSteadfastOrder(
      { apiKey: account.apiKey, secretKey: account.secretKey, baseUrl: account.baseUrl },
      {
        invoice: order.code,
        recipient_name: order.customerName,
        recipient_phone: order.customerPhone ?? '',
        recipient_address: [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ') || 'Dhaka',
        cod_amount: collectable,
        note: input.note || order.courierNote || undefined,
      },
    );
  } catch (error) {
    // Nothing was written; surface a clean message.
    if (error instanceof SteadfastError) throw new DomainError(`Courier booking failed: ${error.message}`, 'COURIER_BOOKING_FAILED');
    throw error;
  }

  const actor = actorFromUser(user);
  // A brand-new consignment is booked; anything else the provider reports is
  // normalized from its raw status string.
  const initialStatus: CourierStatus = response.status ? normalizeSteadfastStatus(response.status) : 'BOOKED';
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`Order\` WHERE id = ${order.id} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Order');
    const fresh = await tx.order.findUnique({ where: { id: order.id }, include: { lines: true, courierBookings: { where: { cancelledAt: null } } } });
    if (!fresh) throw new NotFoundError('Order');
    if (fresh.courierBookings.length > 0) throw new ConflictError('This order was booked by someone else just now.');

    const booking = await tx.courierBooking.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId: response.consignmentId,
        trackingCode: response.trackingCode ?? input.trackingCode ?? null,
        status: initialStatus,
        recipientName: order.customerName,
        recipientPhone: order.customerPhone ?? '',
        recipientAddress: [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ') || 'Dhaka',
        codAmount: dec(collectable),
        note: input.note || null,
        responsePayload: response.raw as never,
        submittedById: user.id,
        submittedByName: user.name,
      },
      select: { id: true },
    });

    const courierStatus = initialStatus as CourierStatus;
    await tx.order.update({ where: { id: order.id }, data: { courierStatus } });

    for (const line of fresh.lines.filter((candidate) => ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD'].includes(candidate.status))) {
      await applyLineTransition(tx, actor, {
        orderLineId: line.id,
        to: 'READY_TO_DISPATCH',
        quantity: line.quantity,
        reason: 'Booked with Steadfast',
        viaCourierBooking: true,
      });
    }
    await recalculateOrderStatus(tx, order.id);
    await recordActivity(tx, user, {
      module: 'courier',
      action: 'COURIER_BOOKED',
      entityType: 'CourierBooking',
      entityId: booking.id,
      entityRef: response.consignmentId ?? order.code,
      storeId: order.storeId,
      afterData: { consignmentId: response.consignmentId, trackingCode: response.trackingCode, courierStatus },
    });
    return { bookingId: booking.id, consignmentId: response.consignmentId, trackingCode: response.trackingCode, courierStatus };
  });
}

/** Manual dispatch: staff confirm the parcel physically left the store. */
export async function markOrderDispatched(user: SessionUser, input: { orderId: string; note?: string | null }): Promise<void> {
  assertPermission(user, 'orders.status.dispatch');
  const actor = actorFromUser(user);
  await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`Order\` WHERE id = ${input.orderId} FOR UPDATE`;
    if (!rows[0]) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({ where: { id: input.orderId }, include: { lines: true } });
    if (!order) throw new NotFoundError('Order');
    const ready = order.lines.filter((line) => line.status === 'READY_TO_DISPATCH');
    if (ready.length === 0) throw new DomainError('No line is ready to dispatch. Book the order with the courier first.', 'INVALID_STATUS');
    for (const line of ready) {
      await applyLineTransition(tx, actor, {
        orderLineId: line.id,
        to: 'DISPATCHED',
        quantity: line.quantity,
        reason: input.note?.trim() || 'Handed over to courier',
      });
    }
    await recalculateOrderStatus(tx, order.id);
    await recordActivity(tx, user, {
      module: 'courier',
      action: 'ORDER_DISPATCHED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.note || null,
    });
  });
}

/** Cancels a courier booking without touching order/line status. */
export async function cancelCourierBooking(user: SessionUser, input: { orderId: string; bookingId: string; reason: string }): Promise<void> {
  assertPermission(user, 'orders.courier.cancel');
  if (!input.reason || input.reason.trim().length < 5) {
    throw new DomainError('A cancellation reason of at least 5 characters is required.', 'VALIDATION');
  }
  const account = await getCourierAccount();
  const booking = await prisma.courierBooking.findUnique({ where: { id: input.bookingId } });
  if (!booking || booking.orderId !== input.orderId) throw new NotFoundError('Courier booking');
  if (booking.cancelledAt) throw new ConflictError('This booking is already cancelled.');
  // The cancellation is a courier-side action; the application never reopens lines.
  void account;
  await withTransaction(async (tx) => {
    await tx.courierBooking.update({
      where: { id: booking.id },
      data: { cancelledAt: new Date(), cancelledReason: input.reason.trim(), status: 'CANCELLED' },
    });
    const active = await tx.courierBooking.findFirst({ where: { orderId: booking.orderId, cancelledAt: null }, orderBy: { submittedAt: 'desc' } });
    await tx.order.update({ where: { id: booking.orderId }, data: { courierStatus: active ? (active.status as CourierStatus) : 'NOT_BOOKED' } });
    await recordActivity(tx, user, {
      module: 'courier',
      action: 'COURIER_BOOKING_CANCELLED',
      entityType: 'CourierBooking',
      entityId: booking.id,
      reason: input.reason.trim(),
    });
  });
}

export type WebhookResult = { processed: boolean; reason: string };

/**
 * Processes a webhook event. Runs in one transaction and is idempotent: the
 * unique (provider, eventKey) row means a redelivery is a no-op, and an
 * out-of-order event is stored but not applied if the courier normally moves
 * forward (booking status never downgrades DELIVERED back to IN_TRANSIT).
 */
export async function processCourierWebhook(
  provider: string,
  payload: unknown,
  options: { signatureValid: boolean; rawBody: string },
): Promise<WebhookResult> {
  const body = (payload ?? {}) as Record<string, unknown>;
  const consignmentId =
    typeof body.consignment_id === 'string' || typeof body.consignment_id === 'number'
      ? String(body.consignment_id)
      : typeof body.tracking_id === 'string'
        ? body.tracking_id
        : null;
  const statusText =
    (typeof body.status === 'string' && body.status) ||
    (typeof body.delivery_status === 'string' && body.delivery_status) ||
    (typeof body.deliveryStatus === 'string' && body.deliveryStatus) ||
    null;
  const normalized = normalizeSteadfastStatus(statusText) as CourierStatus;
  const eventKey =
    (typeof body.event_id === 'string' && body.event_id) ||
    (typeof body.id === 'string' && body.id) ||
    createHash('sha256').update(options.rawBody).digest('hex');

  return withTransaction(async (tx) => {
    const existing = await tx.courierStatusEvent.findUnique({ where: { provider_eventKey: { provider, eventKey } } });
    if (existing) return { processed: false, reason: 'Duplicate event already processed.' };

    const booking = consignmentId
      ? await tx.courierBooking.findFirst({ where: { consignmentId }, orderBy: { submittedAt: 'desc' } })
      : null;
    const order = booking
      ? await tx.order.findUnique({ where: { id: booking.orderId } })
      : typeof body.invoice === 'string'
        ? await tx.order.findUnique({ where: { code: body.invoice } })
        : null;

    const event = await tx.courierStatusEvent.create({
      data: {
        provider,
        eventKey,
        orderId: order?.id ?? null,
        bookingId: booking?.id ?? null,
        eventType: statusText,
        normalizedStatus: normalized,
        payload: (payload ?? {}) as never,
        signatureValid: options.signatureValid,
      },
      select: { id: true },
    });

    if (!options.signatureValid) {
      await tx.courierStatusEvent.update({ where: { id: event.id }, data: { processingResult: 'Rejected: invalid signature' } });
      return { processed: false, reason: 'Invalid signature.' };
    }
    if (!order) {
      await tx.courierStatusEvent.update({ where: { id: event.id }, data: { processingResult: 'No matching order' } });
      return { processed: false, reason: 'No matching order.' };
    }

    const current = booking?.status ?? order.courierStatus;
    const ranks: Record<string, number> = { NOT_BOOKED: 0, BOOKED: 1, IN_TRANSIT: 2, UNKNOWN: 2, PARTIAL_DELIVERED: 3, DELIVERED: 4, RETURNED: 4, CANCELLED: 4 };
    const next = normalized;
    const isRegression = (ranks[next] ?? 0) < (ranks[current] ?? 0) && current !== 'UNKNOWN' && current !== 'NOT_BOOKED';
    if (isRegression) {
      await tx.courierStatusEvent.update({
        where: { id: event.id },
        data: { processingResult: `Stored only: ${next} is older than ${current}` },
      });
      return { processed: false, reason: 'Out-of-order event stored for audit.' };
    }

    if (booking) {
      await tx.courierBooking.update({ where: { id: booking.id }, data: { status: next, ...(next === 'IN_TRANSIT' && !booking.trackingCode ? {} : {}) } });
    }
    await tx.order.update({ where: { id: order.id }, data: { courierStatus: next } });
    await tx.courierStatusEvent.update({
      where: { id: event.id },
      data: { processingResult: `Applied ${current} -> ${next}`, processedAt: new Date() },
    });
    // A courier status change never changes a line or order status: that stays
    // a staff decision through the Return & Delivery tab.
    return { processed: true, reason: `Courier status ${current} -> ${next}.` };
  });
}

/** Manual status refresh from the courier API (staff-initiated, audited). */
export async function refreshCourierStatus(user: SessionUser, input: { orderId: string }): Promise<{ courierStatus: CourierStatus }> {
  const account = await getCourierAccount();
  if (!account || !account.apiKey || !account.secretKey) throw new DomainError('The courier account is not configured.', 'COURIER_NOT_CONFIGURED');
  const booking = await prisma.courierBooking.findFirst({
    where: { orderId: input.orderId, cancelledAt: null, consignmentId: { not: null } },
    orderBy: { submittedAt: 'desc' },
  });
  if (!booking?.consignmentId) throw new DomainError('This order has no courier consignment to check.', 'NOT_BOOKED');
  const status = await fetchSteadfastStatus(
    { apiKey: account.apiKey, secretKey: account.secretKey, baseUrl: account.baseUrl },
    booking.consignmentId,
  );
  const normalized = normalizeSteadfastStatus(status.deliveryStatus ?? status.status) as CourierStatus;
  await withTransaction(async (tx) => {
    await tx.courierBooking.update({ where: { id: booking.id }, data: { status: normalized } });
    await tx.order.update({ where: { id: input.orderId }, data: { courierStatus: normalized } });
    await recordActivity(tx, user, {
      module: 'courier',
      action: 'COURIER_STATUS_REFRESHED',
      entityType: 'CourierBooking',
      entityId: booking.id,
      afterData: { courierStatus: normalized, raw: status.raw },
    });
  });
  return { courierStatus: normalized };
}

export type { Prisma, Tx };
export const _postMovementsForTests = postMovements;
