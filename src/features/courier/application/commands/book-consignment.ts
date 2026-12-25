import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { outstandingAfterCollections } from '@/features/financials/domain/order-financials';
import { sum } from '@/lib/money';
import { assertOrderNotCancelledExchange } from '@/features/orders/shared';
import { moveLinesToReady, setCourierStatusFromProvider } from '@/features/orders/server';
import { getProvider, hasCourierCapability, providerCredentials, resolveCourierForOrder, type ResolvedCourier } from '@/integrations/courier';
import { bookWithCourier, bulkBookWithCourier } from '@/integrations/courier/service';
import { CourierIntegrationError } from '@/integrations/courier/types';
import { toCourierStatus } from '@/integrations/courier/status-map';
import { DEMO_PROVIDER_ID, isCourierDemoAllowed } from '@/integrations/courier/demo';

import { normalizePhone } from '@/lib/validation/phone';
import { integrationDomainError } from './courier-errors';
import { canAny, hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/authorize';

export async function bookConsignment(
  user: SessionUser,
  input: {
    orderId: string;
    provider?: string;
    recipientName: string;
    recipientPhone: string;
    recipientAddress: string;
    codAmount: string;
    note?: string | null;
    consignmentId?: string | null;
  },
): Promise<{ trackingCode: string | null; consignmentId: string | null; invoice: string; provider: string }> {
  const prepared = await prepareCourierBooking(user, input);
  let result: import('@/integrations/courier/types').CourierBookingResult;
  try {
    result = await bookWithCourier(prepared.resolved.provider, prepared.resolved.credentials, prepared.request);
  } catch (error) {
    if (error instanceof CourierIntegrationError) throw integrationDomainError(prepared.resolved.provider.info.name, error);
    throw error;
  }
  await safelyPersistBooking(user, prepared, result);
  return {
    trackingCode: result.trackingCode,
    consignmentId: result.consignmentId ?? input.consignmentId ?? null,
    invoice: result.invoice,
    provider: prepared.resolved.provider.info.id,
  };
}

export async function bookConsignmentsBulk(
  user: SessionUser,
  orderIds: string[],
  providerId?: string,
  consignmentIds?: Record<string, string | null | undefined>,
  /*
   * Status-wide mode (`requireBulk` + `continueOnIneligible`) differs from the
   * selected-order contract in exactly two ways: the provider bulk endpoint is
   * mandatory (no silent per-order fallback, and a provider without bulk
   * booking fails the affected orders with a clear reason), and orders that
   * fail preparation are reported in `failed` instead of rejecting the whole
   * set. Selected-order callers keep the established all-or-nothing default.
   */
  options: { requireBulk?: boolean; continueOnIneligible?: boolean } = {},
): Promise<{ updated: Array<{ orderId: string; code: string }>; failed: Array<{ orderId: string; code: string; reason: string }> }> {
  requireCourierPermission(user);
  if (orderIds.length === 0) return { updated: [], failed: [] };
  if (orderIds.length > 200) throw new ValidationError('Select at most 200 orders for one courier booking request.');
  const updated: Array<{ orderId: string; code: string }> = [];
  const failed: Array<{ orderId: string; code: string; reason: string }> = [];
  const prepared: PreparedBooking[] = [];

  for (const orderId of orderIds) {
    try {
      prepared.push(await prepareCourierBooking(user, {
        orderId,
        provider: providerId,
        consignmentId: consignmentIds?.[orderId],
      }, { demoConsignmentIdOptional: true }));
    } catch (error) {
      failed.push({ orderId, code: orderId, reason: error instanceof Error ? error.message : 'Order is not eligible for courier booking.' });
    }
  }

  /*
   * Preparation is the eligibility pass: every reason above was found before a
   * single external call, so one ineligible order rejects the whole submitted
   * set instead of silently booking the rest. Failures found *during* booking
   * are reported afterwards — the courier's own API is not transactional, and
   * pretending otherwise would be worse than saying so.
   */
  if (failed.length > 0 && !options.continueOnIneligible) {
    const sample = failed.slice(0, 5).map((entry) => entry.reason).join(' ');
    const remainder = failed.length > 5 ? ` (+${failed.length - 5} more)` : '';
    throw new DomainError(
      `No parcels were booked: ${failed.length} of ${orderIds.length} selected orders are not eligible for courier booking. ${sample}${remainder}`,
      'BULK_COURIER_INELIGIBLE',
    );
  }
  // In status-wide mode the preparation failures stay in `failed` and the
  // eligible remainder proceeds through the bulk endpoint below.

  const groups = new Map<string, PreparedBooking[]>();
  for (const item of prepared) {
    const providerKey = item.resolved.provider.info.id;
    groups.set(providerKey, [...(groups.get(providerKey) ?? []), item]);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    const provider = first.resolved.provider;
    if (group.some((item) => item.resolved.credentials.apiKey !== first.resolved.credentials.apiKey || item.resolved.credentials.secretKey !== first.resolved.credentials.secretKey)) {
      for (const item of group) failed.push({ orderId: item.order.id, code: item.order.code, reason: 'Courier credentials changed while preparing the batch. Try again.' });
      continue;
    }

    const bulkCapable = hasCourierCapability(provider, 'bulkBooking') && Boolean(provider.bookBulk);
    if (options.requireBulk && !bulkCapable) {
      // Status-wide sending explicitly requires the provider bulk endpoint:
      // never degrade into silent per-order bookings behind the user's back.
      for (const item of group) {
        failed.push({
          orderId: item.order.id,
          code: item.order.code,
          reason: `${provider.info.name} does not support bulk booking, so these orders cannot be sent together. Configure a bulk-capable courier or book them individually.`,
        });
      }
      continue;
    }
    if (bulkCapable && (group.length > 1 || options.requireBulk)) {
      let results: import('@/integrations/courier/types').CourierBulkBookingResult[];
      try {
        results = await bulkBookWithCourier(provider, first.resolved.credentials, group.map((item) => item.request));
      } catch (error) {
        const reason = error instanceof CourierIntegrationError
          ? integrationDomainError(provider.info.name, error).message
          : (error instanceof Error ? error.message : `${provider.info.name} bulk booking failed.`);
        for (const item of group) failed.push({ orderId: item.order.id, code: item.order.code, reason });
        continue;
      }

      /*
       * Match provider results back to orders by invoice identity, never by
       * assumed position: a provider that reorders its response must not have
       * a parcel attached to the wrong order. Unmatched requests fail loudly;
       * results naming unknown invoices are ignored.
       */
      const byInvoice = new Map<string, import('@/integrations/courier/types').CourierBulkBookingResult>();
      for (const result of results) {
        const key = result.booking?.invoice ?? result.invoice;
        if (key && !byInvoice.has(key)) byInvoice.set(key, result);
      }
      for (const item of group) {
        const result = byInvoice.get(item.request.orderCode);
        if (!result || (result.invoice !== undefined && result.invoice !== item.request.orderCode && result.booking?.invoice !== item.request.orderCode) || (result.booking && result.booking.invoice !== item.request.orderCode)) {
          failed.push({ orderId: item.order.id, code: item.order.code, reason: result?.message ?? `${provider.info.name} did not return a matching result for this invoice; nothing was attached.` });
          continue;
        }
        if (!result.success || !result.booking) {
          const fieldSummary = result.fieldErrors
            ? Object.entries(result.fieldErrors).map(([field, messages]) => `${field}: ${messages.join(', ')}`).join('; ')
            : null;
          failed.push({ orderId: item.order.id, code: item.order.code, reason: fieldSummary ?? result.message ?? `${provider.info.name} did not book this parcel.` });
          continue;
        }
        try {
          await safelyPersistBooking(user, item, result.booking);
          updated.push({ orderId: item.order.id, code: item.order.code });
        } catch (error) {
          failed.push({ orderId: item.order.id, code: item.order.code, reason: error instanceof Error ? error.message : 'The courier booked the parcel but the internal record needs attention.' });
        }
      }
      continue;
    }

    for (const item of group) {
      try {
        const result = await bookWithCourier(provider, item.resolved.credentials, item.request);
        await safelyPersistBooking(user, item, result);
        updated.push({ orderId: item.order.id, code: item.order.code });
      } catch (error) {
        const reason = error instanceof CourierIntegrationError
          ? integrationDomainError(provider.info.name, error).message
          : (error instanceof Error ? error.message : 'Booking failed.');
        failed.push({ orderId: item.order.id, code: item.order.code, reason });
      }
    }
  }
  return { updated, failed };
}

export async function resolveSpecific(providerId: string, storeId?: string | null): Promise<ResolvedCourier> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const account = await prisma.courierAccount.findFirst({
    where: { provider: normalizedProviderId, ...(storeId ? { storeId } : {}) },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  });
  const provider = getProvider(normalizedProviderId);
  const credentials = providerCredentials(account, normalizedProviderId);
  return { provider, credentials, accountId: account?.id ?? null, source: 'order', configured: provider.isConfigured(credentials) };
}

/**
 * Records a consignment booked outside the system (manual / other courier) so the
 * rest of the app — tracking, sync flags, settlement — keeps working.
 */
export async function recordManualConsignment(
  user: SessionUser,
  input: { orderId: string; trackingCode: string; consignmentId: string | null; note: string | null; reason: string },
): Promise<void> {
  requireCourierPermission(user);
  if (input.reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      customerName: true,
      customerPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true, source: true } },
      consignment: { select: { id: true, provider: true, trackingCode: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  requireResourceStorePermission(user, order.storeId, 'courier.booking.manual');
  assertOrderNotCancelledExchange(order);
  /*
   * A tracking code is the courier's receipt for a parcel in their hands. It only
   * exists once the order has actually gone to them, so until then there is
   * nothing to record — and recording one would make the order look traceable
   * while nothing had left the shop. The button was hidden in that state; the
   * rule belongs here, where every caller passes through it.
   */
  const sentToCourier =
    order.consignment !== null ||
    ['BOOKED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(order.courierStatus);
  if (!sentToCourier) {
    throw new DomainError('Send the order to a courier first. The tracking code is issued with the booking.', 'NOT_BOOKED_TO_COURIER');
  }
  if (order.consignment?.trackingCode) {
    throw new DomainError('This order already has a tracking code.', 'TRACKING_ALREADY_RECORDED');
  }
  // Recording an external booking is still a booking: without an existing
  // consignment it may only be recorded while Confirmed. Filling a tracking-code
  // gap on an already-saved consignment does not create another booking.
  if (!order.consignment && order.status !== 'CONFIRMED') {
    throw new DomainError(`Must be Confirmed before courier booking (currently ${order.status.replaceAll('_', ' ').toLowerCase()}).`, 'ORDER_NOT_CONFIRMED');
  }
  const clash = await prisma.courierConsignment.findFirst({ where: { trackingCode: input.trackingCode }, select: { id: true } });
  if (clash) throw new DomainError('That tracking code is already attached to another order.', 'TRACKING_IN_USE');

  await withTransaction(async (tx) => {
    if (order.consignment) {
      /*
       * The parcel is already booked — only the code was missing (the courier
       * issued it later, or it was booked outside the app). Fill the gap rather
       * than creating a second consignment.
       */
      await tx.courierConsignment.update({
        where: { id: order.consignment.id },
        data: {
          trackingCode: input.trackingCode,
          consignmentId: input.consignmentId ?? undefined,
          note: input.note ?? undefined,
        },
      });
      await tx.orderDeliveryLog.create({
        data: { orderId: order.id, event: 'TRACKING_CODE_RECORDED', detail: `${input.trackingCode} · ${input.reason.trim()}`, actorId: user.id, actorName: user.name },
      });
      await tx.order.update({ where: { id: order.id }, data: { version: { increment: 1 } } });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'TRACKING_CODE_RECORDED',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: input.reason.trim(),
        afterData: { trackingCode: input.trackingCode },
      });
      return;
    }

    // No booking on file: record the one that exists on paper.
    await tx.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'manual',
        consignmentId: input.consignmentId,
        trackingCode: input.trackingCode,
        status: 'booked',
        recipientName: order.customerName,
        recipientPhone: order.customerPhone ?? '',
        recipientAddress: [order.deliveryAddress, order.deliveryDistrict].filter(Boolean).join(', '),
        // Collect only what is still owed: an advance already paid is not the
        // courier's to collect.
        codAmount: outstandingAfterCollections(order.collectable?.amount ?? null, sum(order.collections.map((collection) => collection.amount))),
        note: input.note,
        submittedById: user.id,
      },
    });
    if (order.status === 'CONFIRMED') {
      await tx.order.update({ where: { id: order.id }, data: { status: 'READY_TO_DISPATCH', version: { increment: 1 } } });
      await moveLinesToReady(tx, user, order.id, order.code, order.storeId, `External courier booking recorded · ${input.reason.trim()}`);
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          fromStatus: 'CONFIRMED',
          toStatus: 'READY_TO_DISPATCH',
          scope: 'ORDER',
          reason: `External courier booking recorded · ${input.reason.trim()}`,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'COURIER_BOOKED_MANUAL', detail: `${input.trackingCode} · ${input.reason.trim()}`, actorId: user.id, actorName: user.name },
    });
    await setCourierStatusFromProvider(tx, order.id, 'BOOKED', {
      note: 'Booked manually',
      actorName: user.name,
      isSystem: false,
      trackingCode: input.trackingCode,
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_BOOKED_MANUAL',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason.trim(),
      afterData: { trackingCode: input.trackingCode, provider: 'manual' },
    });
  });
}

/**
 * Coarse gate for the courier module. The exact booking permission is enforced
 * per operation and per order store below — this only says "this user works
 * with couriers at all".
 */
export function requireCourierPermission(user: SessionUser): void {
  if (!canAny(user, 'courier.booking.create', 'courier.booking.manual', 'courier.booking.cancel', 'courier.booking.resume', 'courier.status.sync')) {
    throw new ForbiddenError('You need a courier booking permission to manage courier bookings.');
  }
}

type BookingOrder = NonNullable<Awaited<ReturnType<typeof loadBookingOrder>>>;

type PreparedBooking = {
  order: BookingOrder;
  resolved: ResolvedCourier;
  request: import('@/integrations/courier/types').CourierBookingRequest;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  note: string | null;
  codAmount: ReturnType<typeof outstandingAfterCollections>;
};

export async function loadBookingOrder(orderId: string) {
  return prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      courierStatus: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      courierNote: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true } },
      isExchange: true,
      lines: {
        where: { status: { not: 'CANCELLED' } },
        orderBy: { position: 'asc' },
        select: { productTitle: true, variantLabel: true, quantity: true, status: true },
      },
      consignment: { select: { id: true, cancelledAt: true } },
      version: true,
    },
  });
}

function descriptionForOrder(lines: BookingOrder['lines']): string {
  const parts = lines.map((line) => `${line.productTitle}${line.variantLabel ? ` (${line.variantLabel})` : ''} × ${line.quantity}`);
  if (parts.length === 0) return 'Order parcel';
  let result = '';
  for (let index = 0; index < parts.length; index += 1) {
    const next = result ? `${result}, ${parts[index]}` : parts[index]!;
    if (next.length <= 255) {
      result = next;
      continue;
    }
    const remaining = parts.length - index;
    const suffix = result ? ` + ${remaining} more item${remaining === 1 ? '' : 's'}` : `${lines.reduce((sum, line) => sum + line.quantity, 0)} item(s) in parcel`;
    result = `${result}${suffix}`;
    if (result.length > 255) result = `${lines.reduce((sum, line) => sum + line.quantity, 0)} item(s) in parcel`;
    break;
  }
  return result;
}

async function prepareCourierBooking(
  user: SessionUser,
  input: {
    orderId: string;
    provider?: string;
    recipientName?: string | null;
    recipientPhone?: string | null;
    recipientAddress?: string | null;
    note?: string | null;
    consignmentId?: string | null;
  },
  /*
   * Bulk callers may omit demo consignment ids: the simulator generates one
   * per parcel (its `book` already falls back to a generated id), and a
   * status-wide sweep cannot pause to collect ids for hundreds of orders.
   * The single-booking path keeps requiring an explicit id, unchanged.
   */
  options: { demoConsignmentIdOptional?: boolean } = {},
): Promise<PreparedBooking> {
  requireCourierPermission(user);
  const order = await loadBookingOrder(input.orderId);
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  requireResourceStorePermission(user, order.storeId, 'courier.booking.create');
  assertOrderNotCancelledExchange(order);
  if (order.consignment) throw new DomainError('This order already has a courier booking. Refresh its tracking instead of booking another parcel.', 'ALREADY_BOOKED');
  if (order.status !== 'CONFIRMED') {
    const current = order.status.replaceAll('_', ' ').toLowerCase();
    throw new DomainError(`Must be Confirmed before courier booking (currently ${current}).`, 'ORDER_NOT_CONFIRMED');
  }

  const resolved = input.provider ? await resolveSpecific(input.provider, order.storeId) : await resolveCourierForOrder(order.id);
  if (!resolved) {
    throw new DomainError(
      'No courier is configured. Set up a registered booking provider in Settings → Courier; development builds can also use the demo simulator.',
      'NO_COURIER',
    );
  }
  const { provider, credentials } = resolved;
  if (!provider.isConfigured(credentials)) {
    throw new DomainError(`${provider.info.name} is not fully configured. Add its credentials in Settings → Courier.`, 'COURIER_NOT_CONFIGURED');
  }
  if (!hasCourierCapability(provider, 'booking')) {
    throw new DomainError(`${provider.info.name} does not support courier booking.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  }
  if (provider.info.id === DEMO_PROVIDER_ID && !isCourierDemoAllowed()) {
    throw new DomainError('The demo courier only runs in development builds.', 'DEMO_FORBIDDEN');
  }
  const consignmentId = input.consignmentId?.trim() || null;
  if (provider.info.id === DEMO_PROVIDER_ID && !consignmentId && !options.demoConsignmentIdOptional) {
    throw new ValidationError('Enter the courier consignment ID for the demo booking.', { consignmentId: ['Required'] });
  }

  const recipientName = (input.recipientName?.trim() || order.customerName).trim();
  const recipientPhone = normalizePhone(input.recipientPhone?.trim() || order.customerPhone) ?? (input.recipientPhone?.trim() || order.customerPhone || '');
  const recipientAddress = (input.recipientAddress?.trim() || [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')).trim();
  const note = input.note?.trim() || order.courierNote || order.deliveryNote || null;
  const codAmount = outstandingAfterCollections(order.collectable?.amount ?? null, sum(order.collections.map((collection) => collection.amount)));
  const totalLot = order.lines.reduce((total, line) => total + line.quantity, 0);
  return {
    order,
    resolved,
    recipientName,
    recipientPhone,
    recipientAddress,
    note,
    codAmount,
    request: {
      orderId: order.id,
      // The order code is unique and immutable; adapters may use it as their
      // stable booking reference and payout reconciliation key.
      orderCode: order.code,
      recipientName,
      recipientPhone,
      recipientAddress,
      codAmount: codAmount.toFixed(2),
      note,
      alternativePhone: normalizePhone(order.customerAltPhone),
      itemDescription: descriptionForOrder(order.lines),
      totalLot,
      deliveryType: 0,
      exchange: order.isExchange,
      ...(provider.info.id === DEMO_PROVIDER_ID && consignmentId ? { consignmentId } : {}),
    },
  };
}

export function jsonInput(value: unknown): Prisma.InputJsonValue {
  return (value ?? {}) as Prisma.InputJsonValue;
}

async function persistBooking(user: SessionUser, prepared: PreparedBooking, result: import('@/integrations/courier/types').CourierBookingResult): Promise<void> {
  const { order, resolved, recipientName, recipientPhone, recipientAddress, note, codAmount } = prepared;
  const { provider } = resolved;
  const rawStatus = result.rawStatus || 'unknown';
  await withTransaction(async (tx) => {
    const latestOrder = await tx.order.findUnique({
      where: { id: order.id },
      select: { status: true, metadata: true },
    });
    if (!latestOrder) throw new NotFoundError('Order');
    await tx.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: provider.info.id,
        consignmentId: result.consignmentId,
        trackingCode: result.trackingCode,
        trackingUrl: result.trackingUrl,
        status: rawStatus,
        recipientName,
        recipientPhone,
        recipientAddress,
        codAmount,
        note,
        requestPayload: jsonInput(result.requestPayload),
        responsePayload: jsonInput(result.responsePayload),
        submittedById: user.id,
        metadata: {
          invoice: result.invoice,
          rawStatus,
          normalizedStatus: result.status,
          lastSyncedAt: null,
          ...(result.serviceAlert ? { serviceAlert: result.serviceAlert } : {}),
        },
      },
    });

    // Booking success is the only ordinary route from Confirmed to Ready to
    // Dispatch. Guard the write against a status change that raced the external
    // request; the successful courier booking is still retained if that happens.
    if (latestOrder.status === 'CONFIRMED') {
      const moved = await tx.order.updateMany({
        where: { id: order.id, status: 'CONFIRMED' },
        data: { status: 'READY_TO_DISPATCH', version: { increment: 1 } },
      });
      if (moved.count === 1) {
        await moveLinesToReady(tx, user, order.id, order.code, order.storeId, `Booked with ${provider.info.name}`);
        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: 'CONFIRMED',
            toStatus: 'READY_TO_DISPATCH',
            scope: 'ORDER',
            reason: `Booked with ${provider.info.name}`,
            actorId: user.id,
            actorName: user.name,
            isSystem: false,
          },
        });
      }
    }
    const metadata = latestOrder.metadata && typeof latestOrder.metadata === 'object' && !Array.isArray(latestOrder.metadata)
      ? (latestOrder.metadata as Record<string, unknown>)
      : {};
    await tx.order.update({
      where: { id: order.id },
      data: { metadata: { ...metadata, courierProvider: provider.info.id, courierInvoice: result.invoice } },
    });
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'COURIER_BOOKED',
        detail: `${provider.info.name} · ${result.trackingCode ?? result.consignmentId ?? result.invoice}`,
        actorId: user.id,
        actorName: user.name,
        isSystem: false,
      },
    });
    await setCourierStatusFromProvider(tx, order.id, toCourierStatus(result.status), {
      note: `Booked with ${provider.info.name}`,
      actorName: user.name,
      isSystem: false,
      trackingCode: result.trackingCode,
      consignmentStatus: rawStatus,
    });
    if (result.status === 'unknown') {
      const reviewNote = `${provider.info.name} accepted the booking but reported an unrecognized courier status "${rawStatus}". The raw status was retained and staff review is required.`;
      await tx.order.update({
        where: { id: order.id },
        data: { courierSyncStatus: 'REQUIRED', courierSyncNote: reviewNote, version: { increment: 1 } },
      });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'COURIER_STATUS_UNKNOWN',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: reviewNote,
        beforeData: { courierStatus: order.courierStatus },
        afterData: { courierStatus: 'UNKNOWN', rawStatus },
      });
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_BOOKED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { courierStatus: order.courierStatus },
      afterData: { courierStatus: toCourierStatus(result.status), provider: provider.info.id, invoice: result.invoice, trackingCode: result.trackingCode },
    });
  });
}

export function isUniqueConflict(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'P2002');
}

async function safelyPersistBooking(user: SessionUser, prepared: PreparedBooking, result: import('@/integrations/courier/types').CourierBookingResult): Promise<void> {
  try {
    await persistBooking(user, prepared, result);
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    const existing = await prisma.courierConsignment.findUnique({
      where: { orderId: prepared.order.id },
      select: { id: true },
    });
    if (existing) throw new DomainError('This order was booked while your request was in progress. Refresh its courier tracking.', 'ALREADY_BOOKED');
    throw error;
  }
}
