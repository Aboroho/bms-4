import 'server-only';

import type { CourierAccount, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { money } from '@/lib/money';
import { payableAfterAdvance } from '@/features/orders/pricing';
import { setCourierStatusFromProvider } from '@/features/orders/service';
import { canTransitionCourier } from '@/features/orders/status';
import {
  courierConfigurationSummary,
  getProvider,
  providerCredentials,
  resolveCourierForOrder,
  type ResolvedCourier,
} from '@/integrations/courier';
import { CourierIntegrationError } from '@/integrations/courier/steadfast';
import { toCourierStatus } from '@/integrations/courier/status-map';
import {
  DEMO_WEBHOOK_SECRET,
  demoTrackingAt,
  demoWebhookPayload,
  demoWebhookSignature,
  isCourierDemoAllowed,
} from '@/integrations/courier/demo';
import type { CourierProviderStatus } from '@/integrations/courier/types';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Courier workflow.
 *
 * Booking creates a consignment with the provider and moves the courier dimension
 * to BOOKED. Internal status is untouched: sending a parcel to a courier is not
 * the same as dispatching it from the warehouse, and the app keeps those
 * decisions separate. Provider updates (webhook or poll) then move the courier
 * dimension, can raise the sync flag, and never silently complete the order.
 *
 * The demo simulator is used automatically when no real courier is configured,
 * in development builds only.
 */

export type CourierSettingsView = Awaited<ReturnType<typeof courierConfigurationSummary>>;

export async function getCourierSettings(user: SessionUser) {
  const summary = await courierConfigurationSummary();
  const resolved = await resolveCourierForOrder();
  return {
    // Whether each adapter can report payments at all drives the UI copy: a
    // courier without a payment API must say so rather than offer a dead button.
    paymentSupport: Object.fromEntries(summary.map((entry) => [entry.provider.id, entry.supportsPayments])),
    providers: summary.map((entry) => ({
      ...entry,
      account: entry.account
        ? {
            ...entry.account,
            // Secrets never leave the server; the form shows whether one is set.
            apiKey: maskSecret(entry.account.apiKey),
            secretKey: maskSecret(entry.account.secretKey),
            webhookSecret: maskSecret(entry.account.webhookSecret),
            paymentApiPath: entry.account.paymentApiPath,
          }
        : null,
    })),
    demoAllowed: isCourierDemoAllowed(),
    effective: resolved ? { provider: resolved.provider.info.id, name: resolved.provider.info.name, source: resolved.source } : null,
    webhookPath: '/api/courier/webhook',
    demoWebhookSecret: isCourierDemoAllowed() ? DEMO_WEBHOOK_SECRET : null,
    demoDeliveryMinutes: 30,
    canManage: user.isAdministrator,
  };
}

function maskSecret(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`;
}

/** Saves one provider account. Existing secrets survive an empty field. */
export async function saveCourierAccount(
  actor: SessionUser,
  input: {
    provider: string;
    isActive: boolean;
    isDefault: boolean;
    apiKey: string | null;
    secretKey: string | null;
    baseUrl: string | null;
    webhookUrl: string | null;
    webhookSecret: string | null;
    /** Provider-relative payment-report endpoint (spec 12.2). */
    paymentApiPath?: string | null;
  },
): Promise<{ id: string }> {
  if (input.provider === 'demo' && !isCourierDemoAllowed()) {
    throw new ValidationError('The demo courier can only be configured in development builds.');
  }
  const provider = getProvider(input.provider);
  const existing = await prisma.courierAccount.findUnique({ where: { provider: input.provider } });
  // A masked value coming back from the form means "keep the stored secret".
  const keep = (incoming: string | null, stored: string | null) => (incoming && incoming.includes('••••') ? stored : (incoming ?? null));
  const apiKey = keep(input.apiKey, existing?.apiKey ?? null);
  const secretKey = keep(input.secretKey, existing?.secretKey ?? null);
  const webhookSecret = keep(input.webhookSecret, existing?.webhookSecret ?? null);

  if (input.provider === 'demo' && !apiKey) {
    throw new ValidationError('Give the demo account any API key value to register it (for example "demo-key").');
  }
  if (provider.info.id === 'steadfast' && input.isActive) {
    const configured = provider.isConfigured({ apiKey, secretKey, baseUrl: input.baseUrl ?? null, webhookSecret });
    if (!configured) throw new ValidationError('An active Steadfast account needs both an API key and a secret key.');
  }

  const account = await prisma.$transaction(async (tx) => {
    const saved = await tx.courierAccount.upsert({
      where: { provider: input.provider },
      create: {
        provider: input.provider,
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl: input.baseUrl ?? null,
        webhookUrl: input.webhookUrl ?? null,
        webhookSecret,
        paymentApiPath: input.paymentApiPath?.trim() || null,
      },
      update: {
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl: input.baseUrl ?? null,
        webhookUrl: input.webhookUrl ?? null,
        webhookSecret,
        paymentApiPath: input.paymentApiPath?.trim() || null,
      },
      select: { id: true, provider: true },
    });
    if (input.isDefault) {
      // Exactly one default: everything else is cleared in the same transaction.
      await tx.courierAccount.updateMany({ where: { id: { not: saved.id } }, data: { isDefault: false } });
    }
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_SAVED',
      entityType: 'CourierAccount',
      entityId: saved.id,
      entityRef: saved.provider,
      afterData: { isActive: input.isActive, isDefault: input.isDefault, hasApiKey: Boolean(apiKey) },
    });
    return saved;
  });
  return { id: account.id };
}

export async function clearCourierAccount(actor: SessionUser, providerId: string): Promise<void> {
  const existing = await prisma.courierAccount.findUnique({ where: { provider: providerId }, select: { id: true } });
  if (!existing) return;
  await prisma.$transaction(async (tx) => {
    await tx.courierAccount.delete({ where: { id: existing.id } });
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_CLEARED',
      entityType: 'CourierAccount',
      entityId: existing.id,
      entityRef: providerId,
    });
  });
}

// ---------------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------------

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
  },
): Promise<{ trackingCode: string; provider: string }> {
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      courierStatus: true,
      customerCollectable: true,
      amountPaid: true,
      consignment: { select: { id: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (order.consignment) throw new DomainError('This order already has a consignment.', 'ALREADY_BOOKED');
  if (!['CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED'].includes(order.internalStatus)) {
    throw new DomainError('Confirm the order before booking it with a courier.', 'ORDER_NOT_CONFIRMED');
  }

  const resolved = input.provider ? await resolveSpecific(input.provider) : await resolveCourierForOrder(order.id);
  if (!resolved) {
    throw new DomainError(
      'No courier is configured. Add credentials in Settings → Courier, or set up the demo courier in development.',
      'NO_COURIER',
    );
  }
  const { provider, credentials } = resolved;
  if (!provider.isConfigured(credentials)) {
    throw new DomainError(
      `${provider.info.name} is not fully configured. Add its credentials in Settings → Courier.`,
      'COURIER_NOT_CONFIGURED',
    );
  }
  if (provider.info.id === 'demo' && !isCourierDemoAllowed()) {
    throw new DomainError('The demo courier only runs in development builds.', 'DEMO_FORBIDDEN');
  }

  /*
   * The amount the courier should collect, computed here rather than trusted
   * from the client. `codAmount` arrives from a form, and if that form were ever
   * out of date — or the order's advance changed after it was rendered — the
   * parcel would be handed over with the wrong figure printed on it. An advance
   * is money already in hand, so it must not be collected a second time.
   */
  const codAmount = payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid });

  let result;
  try {
    result = await provider.book(credentials, {
      orderId: order.id,
      orderCode: order.code,
      recipientName: input.recipientName,
      recipientPhone: input.recipientPhone,
      recipientAddress: input.recipientAddress,
      codAmount: codAmount.toFixed(2),
      note: input.note ?? null,
    });
  } catch (error) {
    if (error instanceof CourierIntegrationError) {
      throw new DomainError(`${provider.info.name}: ${error.message}`, 'COURIER_BOOKING_FAILED');
    }
    throw error;
  }

  await withTransaction(async (tx) => {
    await tx.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: provider.info.id,
        consignmentId: result.consignmentId,
        trackingCode: result.trackingCode,
        trackingUrl: result.trackingUrl,
        status: result.status,
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        recipientAddress: input.recipientAddress,
        codAmount,
        note: input.note ?? null,
        requestPayload: result.requestPayload as Prisma.InputJsonValue,
        responsePayload: result.responsePayload as Prisma.InputJsonValue,
        submittedById: user.id,
      },
    });
    /*
     * A booked parcel is, by definition, ready to leave the shop. Before this,
     * booking set only the courier status and left the order sitting in
     * "Confirmed", so the dispatch queue was empty even though every parcel was
     * on its way. The move is made through the normal path so it is recorded in
     * the status history like any other transition.
     */
    if (order.internalStatus === 'CONFIRMED') {
      await tx.order.update({
        where: { id: order.id },
        data: { internalStatus: 'READY_TO_DISPATCH', version: { increment: 1 } },
      });
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED'] } },
        data: { status: 'READY_TO_DISPATCH' },
      });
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
    // Pin the provider on the order so later syncs/cancels talk to the same
    // courier even if the default account changes.
    const current = await tx.order.findUnique({ where: { id: order.id }, select: { metadata: true } });
    const metadata =
      current?.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata)
        ? (current.metadata as Record<string, unknown>)
        : {};
    await tx.order.update({
      where: { id: order.id },
      data: { metadata: { ...metadata, courierProvider: provider.info.id } },
    });
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'COURIER_BOOKED',
        detail: `${provider.info.name} · ${result.trackingCode}`,
        actorId: user.id,
        actorName: user.name,
        isSystem: false,
      },
    });
    await setCourierStatusFromProvider(tx, order.id, result.status === 'booked' ? 'BOOKED' : toCourierStatus(result.status), {
      note: `Booked with ${provider.info.name}`,
      actorName: user.name,
      isSystem: false,
      trackingCode: result.trackingCode,
      consignmentStatus: result.status,
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_BOOKED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { courierStatus: order.courierStatus },
      afterData: { courierStatus: 'BOOKED', provider: provider.info.id, trackingCode: result.trackingCode },
    });
  });

  return { trackingCode: result.trackingCode, provider: provider.info.id };
}

export async function resolveSpecific(providerId: string): Promise<ResolvedCourier> {
  const account = await prisma.courierAccount.findUnique({ where: { provider: providerId } });
  const provider = getProvider(providerId);
  const credentials = providerCredentials(account);
  return { provider, credentials, accountId: account?.id ?? null, source: 'order', configured: provider.isConfigured(credentials) };
}

/**
 * Records a consignment booked outside the system (manual / other courier) so the
 * rest of the app — tracking, sync flags, settlement — keeps working.
 */
export async function recordManualConsignment(
  user: SessionUser,
  input: { orderId: string; trackingCode: string; consignmentId: string | null; note: string | null },
): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      courierStatus: true,
      customerName: true,
      customerPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      customerCollectable: true,
      amountPaid: true,
      consignment: { select: { id: true, provider: true, trackingCode: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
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
  if (
    !['CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING'].includes(
      order.internalStatus,
    )
  ) {
    throw new DomainError('This order is not in a state that can carry courier details.', 'ORDER_NOT_CONFIRMED');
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
        data: { orderId: order.id, event: 'TRACKING_CODE_RECORDED', detail: input.trackingCode, actorId: user.id, actorName: user.name },
      });
      await tx.order.update({ where: { id: order.id }, data: { version: { increment: 1 } } });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'TRACKING_CODE_RECORDED',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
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
        codAmount: payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid }),
        note: input.note,
        submittedById: user.id,
      },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'COURIER_BOOKED_MANUAL', detail: input.trackingCode, actorId: user.id, actorName: user.name },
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
      afterData: { trackingCode: input.trackingCode, provider: 'manual' },
    });
  });
}

// ---------------------------------------------------------------------------
// Cancel / track / sync
// ---------------------------------------------------------------------------

export async function cancelConsignment(user: SessionUser, input: { orderId: string; reason: string }): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: input.orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      courierStatus: true,
      consignment: { select: { id: true, provider: true, consignmentId: true, trackingCode: true, cancelledAt: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!order.consignment) throw new DomainError('This order has no consignment to cancel.', 'NO_CONSIGNMENT');
  if (order.consignment.cancelledAt) throw new DomainError('This consignment was already cancelled.', 'ALREADY_CANCELLED');
  if (['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED'].includes(order.courierStatus)) {
    throw new DomainError('The courier already finished this parcel; it cannot be cancelled.', 'COURIER_FINISHED');
  }

  const resolved = await resolveCourierForOrder(order.id);
  let detail: string | null = null;
  if (resolved && resolved.provider.info.id !== 'manual') {
    if (!resolved.provider.isConfigured(resolved.credentials)) {
      throw new DomainError('Courier credentials are missing, so the parcel cannot be cancelled at the courier.', 'COURIER_NOT_CONFIGURED');
    }
    const result = await resolved.provider.cancel(resolved.credentials, order.consignment);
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

/**
 * Pulls the latest status from the courier and applies it. Returns what happened so
 * the UI can explain it — including "the courier reports a status the workflow
 * does not allow", which is exactly the situation the sync flag exists for.
 */
export async function syncCourierStatus(
  user: SessionUser,
  orderId: string,
): Promise<{ status: string; changed: boolean; needsSync: boolean; note: string | null }> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      courierStatus: true,
      internalStatus: true,
      consignment: { select: { id: true, provider: true, consignmentId: true, trackingCode: true, submittedAt: true, status: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!order.consignment) throw new DomainError('This order has no consignment to sync.', 'NO_CONSIGNMENT');
  if (order.consignment.provider === 'manual') {
    throw new DomainError('A manually booked parcel cannot be polled — update the status by hand.', 'MANUAL_COURIER');
  }
  const resolved = await resolveCourierForOrder(order.id);
  if (!resolved) throw new DomainError('No courier is configured.', 'NO_COURIER');
  if (!resolved.provider.isConfigured(resolved.credentials)) {
    throw new DomainError('Courier credentials are missing, so the parcel cannot be synced.', 'COURIER_NOT_CONFIGURED');
  }

  const snapshot = await resolved.provider.track(resolved.credentials, {
    consignmentId: order.consignment.consignmentId,
    trackingCode: order.consignment.trackingCode,
    bookedAt: order.consignment.submittedAt.toISOString(),
  });
  const nextStatus = snapshot.status === 'booked' ? 'BOOKED' : toCourierStatus(snapshot.status);
  const allowed = canTransitionCourier(order.courierStatus, nextStatus);
  const same = order.courierStatus === nextStatus;

  return withTransaction(async (tx) => {
    await tx.courierConsignment.update({
      where: { id: order.consignment!.id },
      data: {
        status: snapshot.status,
        responsePayload: snapshot.responsePayload as Prisma.InputJsonValue,
      },
    });
    if (snapshot.events.length > 0) {
      await tx.orderDeliveryLog.create({
        data: {
          orderId: order.id,
          event: `COURIER_${nextStatus}`,
          detail: snapshot.note ?? `${snapshot.events.length} tracking event(s)`,
          actorName: resolved.provider.info.name,
          isSystem: true,
        },
      });
    }
    if (same) {
      return {
        status: nextStatus,
        changed: false,
        needsSync: order.courierStatus !== 'DELIVERED' && order.courierStatus !== 'CANCELLED',
        note: snapshot.note,
      };
    }
    if (!allowed) {
      // Never force an impossible move: flag it for a human instead.
      await tx.order.update({
        where: { id: order.id },
        data: {
          courierSyncStatus: 'REQUIRED',
          courierSyncNote: `Courier reports ${nextStatus}; the workflow does not allow it from ${order.courierStatus}.`,
        },
      });
      await recordActivity(tx, user, {
        module: 'orders',
        action: 'COURIER_SYNC_CONFLICT',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: `Courier reports ${nextStatus}`,
        beforeData: { courierStatus: order.courierStatus },
        afterData: { reported: nextStatus },
      });
      return {
        status: nextStatus,
        changed: false,
        needsSync: true,
        note: 'Courier status conflicts with the workflow — flag raised for review.',
      };
    }
    const applied = await setCourierStatusFromProvider(tx, order.id, nextStatus, {
      note: snapshot.note,
      actorName: resolved.provider.info.name,
      isSystem: true,
      trackingCode: order.consignment!.trackingCode,
      consignmentStatus: snapshot.status,
    });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'COURIER_STATUS_SYNCED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { courierStatus: order.courierStatus },
      afterData: { courierStatus: nextStatus, provider: resolved.provider.info.id },
    });
    return { status: nextStatus, changed: applied.changed, needsSync: applied.needsSync, note: snapshot.note };
  });
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/**
 * Applies a courier webhook. Idempotent on (provider, providerEventId): a retried
 * delivery is recorded once and the second call reports it was a duplicate.
 * Unknown tracking codes are stored as unprocessed events rather than dropped, so
 * a mis-keyed parcel can be investigated.
 */
export async function processCourierWebhook(input: {
  provider: string;
  rawBody: string;
  headers: Headers;
  payload: unknown;
}): Promise<{ accepted: boolean; duplicate: boolean; reason: string | null }> {
  // The simulated courier exists only in development builds. Outside them the
  // endpoint refuses outright rather than trusting a known demo secret.
  if (input.provider === 'demo' && !isCourierDemoAllowed()) {
    return { accepted: false, duplicate: false, reason: 'The demo courier is disabled outside development builds.' };
  }
  const provider = getProvider(input.provider);
  const account = await prisma.courierAccount.findUnique({ where: { provider: input.provider } });
  const credentials = providerCredentials(account);
  if (provider.info.id !== 'demo' && !account) {
    return { accepted: false, duplicate: false, reason: 'No account is configured for this provider.' };
  }
  const valid = provider.verifyWebhook({ headers: input.headers, rawBody: input.rawBody, credentials });
  if (!valid) {
    return { accepted: false, duplicate: false, reason: 'Invalid webhook signature.' };
  }
  const event = provider.parseWebhook(input.payload);
  if (!event) return { accepted: false, duplicate: false, reason: 'Payload has no tracking code.' };

  const existing = await prisma.courierEvent.findUnique({
    where: { provider_providerEventId: { provider: input.provider, providerEventId: event.providerEventId } },
    select: { id: true },
  });
  if (existing) return { accepted: true, duplicate: true, reason: 'Event already processed.' };

  const consignment = await prisma.courierConsignment.findFirst({ where: { trackingCode: event.trackingCode }, select: { orderId: true } });
  const nextStatus = event.status === 'booked' ? 'BOOKED' : toCourierStatus(event.status);

  return withTransaction(async (tx) => {
    const order = consignment
      ? await tx.order.findUnique({
          where: { id: consignment.orderId },
          select: { id: true, code: true, storeId: true, courierStatus: true },
        })
      : null;

    let result = 'Stored without an order — no consignment matches this tracking code.';
    let processed = false;
    if (order) {
      const allowed = canTransitionCourier(order.courierStatus, nextStatus);
      if (!allowed) {
        await tx.order.update({
          where: { id: order.id },
          data: {
            courierSyncStatus: 'REQUIRED',
            courierSyncNote: `Webhook reports ${nextStatus}; not allowed from ${order.courierStatus}.`,
          },
        });
        result = `Conflict: ${nextStatus} from ${order.courierStatus} — sync flag raised.`;
      } else if (order.courierStatus === nextStatus) {
        result = `Already ${nextStatus}; nothing to change.`;
      } else {
        await setCourierStatusFromProvider(tx, order.id, nextStatus, {
          note: event.note,
          actorName: provider.info.name,
          isSystem: true,
          trackingCode: event.trackingCode,
        });
        result = `Courier status moved to ${nextStatus}.`;
      }
      processed = true;
      await tx.orderDeliveryLog.create({
        data: { orderId: order.id, event: `WEBHOOK_${nextStatus}`, detail: result, actorName: provider.info.name, isSystem: true },
      });
    }

    await tx.courierEvent.create({
      data: {
        provider: input.provider,
        providerEventId: event.providerEventId,
        orderId: order?.id ?? null,
        eventType: `${event.status}:${event.trackingCode}`,
        normalizedStatus: nextStatus,
        payload: event.payload as Prisma.InputJsonValue,
        processingResult: result,
        processed,
        signatureValid: true,
        processedAt: processed ? new Date() : null,
      },
    });
    return { accepted: true, duplicate: false, reason: result };
  });
}

/**
 * Development-only helper for the simulator screen: advances the scripted journey
 * to the elapsed point and posts the resulting event through the same webhook
 * processor, so the demo exercises the real path end to end.
 */
export async function simulateDemoCourierTick(orderId: string): Promise<{ status: CourierProviderStatus; applied: string | null }> {
  if (!isCourierDemoAllowed()) throw new DomainError('The demo courier only runs in development builds.', 'DEMO_FORBIDDEN');
  const consignment = await prisma.courierConsignment.findFirst({
    where: { orderId, provider: 'demo' },
    select: { trackingCode: true, submittedAt: true, orderId: true },
  });
  if (!consignment?.trackingCode) throw new DomainError('This order has no demo consignment.', 'NO_CONSIGNMENT');
  const snapshot = demoTrackingAt(consignment.trackingCode, consignment.submittedAt.toISOString());

  // Replay every reached stop in order, the way a courier would deliver them, so
  // the intermediate (in transit) step is applied too. Event ids carry the event
  // time, so re-running the simulator only adds the stops that are genuinely new.
  const stops = snapshot.events.filter(
    (event, index, all) => all.findIndex((candidate) => candidate.status === event.status) === index && event.status !== 'booked',
  );
  let applied: string | null = 'The demo parcel has not moved yet — its route has no event beyond booking.';
  for (const stop of stops) {
    const payload = demoWebhookPayload(consignment.trackingCode, stop.status, stop.note, stop.at);
    const outcome = await processCourierWebhook({
      provider: 'demo',
      rawBody: JSON.stringify(payload),
      headers: new Headers({ 'x-demo-signature': demoWebhookSignature(JSON.stringify(payload)) }),
      payload,
    });
    if (!outcome.accepted) throw new DomainError(outcome.reason ?? 'The demo webhook was rejected.', 'DEMO_WEBHOOK_FAILED');
    applied = outcome.duplicate ? `${stop.status} was already delivered to this order.` : (outcome.reason ?? applied);
  }
  return { status: snapshot.status, applied };
}

/** Recent courier events, for the settings screen's activity table. */
export async function recentCourierEvents(take = 15) {
  return prisma.courierEvent.findMany({
    orderBy: { receivedAt: 'desc' },
    take,
    select: {
      id: true,
      provider: true,
      eventType: true,
      normalizedStatus: true,
      processingResult: true,
      processed: true,
      receivedAt: true,
      order: { select: { id: true, code: true } },
    },
  });
}

/** Pending simulators: demo consignments that have not finished their journey. */
export async function demoParcelsAwaitingEvent(take = 10) {
  if (!isCourierDemoAllowed()) return [];
  return prisma.courierConsignment.findMany({
    where: { provider: 'demo', cancelledAt: null, status: { in: ['booked', 'in_transit'] } },
    orderBy: { submittedAt: 'asc' },
    take,
    select: { orderId: true, trackingCode: true, submittedAt: true, status: true, order: { select: { code: true, courierStatus: true } } },
  });
}

export async function courierAccountsRaw(): Promise<CourierAccount[]> {
  return prisma.courierAccount.findMany({ orderBy: { provider: 'asc' } });
}

/** Exposed for tests: the demo journey outcome for a code. */
export function demoOutcomeFor(trackingCode: string, bookedAt: string) {
  return demoTrackingAt(trackingCode, bookedAt);
}

export type { Tx };
export { money };
