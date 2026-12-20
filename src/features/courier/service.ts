import 'server-only';

import { createHash } from 'node:crypto';
import type { CourierAccount, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, money } from '@/lib/money';
import { payableAfterAdvance } from '@/features/orders/pricing';
import { applyCourierDeliveryPolicy, assertOrderNotCancelledExchange, moveLinesToReady, setCourierStatusFromProvider, stockShortagesFor } from '@/features/orders/service';
import { canTransitionCourier } from '@/features/orders/status';
import {
  courierConfigurationSummary,
  getProvider,
  hasCourierCapability,
  providerCredentials,
  resolveCourierForOrder,
  type ResolvedCourier,
} from '@/integrations/courier';
import {
  bookWithCourier,
  bulkBookWithCourier,
  cancelWithCourier,
  checkCourierFraud as runCourierFraudCheck,
  createCourierPickup as createCourierPickupAdapter,
  createCourierReturn as createCourierReturnAdapter,
  fetchCourierPayment,
  getCourierBalance,
  getCourierParcelsByState,
  getCourierParcelStates,
  getCourierPoliceStations,
  getCourierReturn,
  getCourierStatistics,
  listCourierPaymentSummaries,
  listCourierReturns,
  parseCourierWebhook,
  sanitizeCourierWebhookEvent,
  testCourierConnection as testCourierConnectionAdapter,
  trackWithCourier,
  verifyCourierWebhook,
} from '@/integrations/courier/service';
import { CourierIntegrationError, type CourierCredentials, type CourierProviderStatus } from '@/integrations/courier/types';
import { decryptCourierSecret, encryptCourierSecret } from '@/lib/courier-credentials';
import { toCourierStatus } from '@/integrations/courier/status-map';
import {
  demoTrackingAt,
  demoWebhookPayload,
  demoWebhookSignature,
  DEMO_PROVIDER_ID,
  isCourierDemoAllowed,
} from '@/integrations/courier/demo';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { normalizePhone } from '@/lib/validation/phone';
import { courierWebhookMatchKey } from '@/features/courier/webhook-match';
import { isCourierWebhookOutOfOrder } from '@/features/courier/webhook-freshness';
import { lockOrderRow, recalculateOrderFinancials } from '@/features/financials/recalculation';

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

const LEGACY_SECRET_FIELDS = new Set(['apiKey', 'secretKey', 'webhookSecret']);

function requireCourierPermission(user: SessionUser): void {
  if (!user.isAdministrator && !user.permissions.has('orders.courier')) {
    throw new ForbiddenError('You need the orders.courier permission to manage courier bookings.');
  }
}

function storedCourierField(row: Partial<CourierAccount> | null | undefined, key: string): string | null {
  if (!row) return null;
  if (key === 'apiKey' || key === 'secretKey' || key === 'baseUrl' || key === 'webhookSecret' || key === 'paymentApiPath') {
    return row[key] ?? null;
  }
  const value = row.providerFields;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : null;
}

function encryptCredential(value: string | null): string | null {
  try {
    return encryptCourierSecret(value);
  } catch {
    throw new DomainError('Courier credential encryption is unavailable. Configure COURIER_CREDENTIALS_ENCRYPTION_KEY before saving credentials.', 'COURIER_ENCRYPTION_NOT_CONFIGURED');
  }
}

export async function getCourierSettings(user: SessionUser) {
  const summary = await courierConfigurationSummary();
  const resolved = await resolveCourierForOrder();
  return {
    paymentSupport: Object.fromEntries(summary.map((entry) => [entry.provider.id, entry.supportsPayments])),
    providers: summary.map((entry) => ({
      ...entry,
      account: entry.account
        ? {
            provider: entry.account.provider,
            isActive: entry.account.isActive,
            isDefault: entry.account.isDefault,
            apiKey: entry.account.apiKey ? '••••••••' : null,
            secretKey: entry.account.secretKey ? '••••••••' : null,
            baseUrl: entry.provider.credentialFields.some((field) => field.key === 'baseUrl' && field.secret)
              ? (entry.account.baseUrl ? '••••••••' : null)
              : entry.account.baseUrl,
            webhookUrl: entry.account.webhookUrl,
            webhookSecret: entry.account.webhookSecret ? '••••••••' : null,
            fields: Object.fromEntries(entry.provider.credentialFields.map((field) => {
              const value = storedCourierField(entry.account, field.key);
              return [field.key, field.secret || LEGACY_SECRET_FIELDS.has(field.key) ? (value ? '••••••••' : null) : value];
            })),
          }
        : null,
    })),
    demoAllowed: isCourierDemoAllowed(),
    effective: resolved ? { provider: resolved.provider.info.id, name: resolved.provider.info.name, source: resolved.source } : null,
    webhookPath: '/api/courier/webhook',
    canManage: user.isAdministrator,
  };
}

/** Save one registered provider account; declared secret values are encrypted before persistence. */
export async function saveCourierAccount(
  actor: SessionUser,
  input: {
    provider: string;
    isActive: boolean;
    isDefault: boolean;
    apiKey?: string | null;
    secretKey?: string | null;
    baseUrl?: string | null;
    webhookUrl?: string | null;
    webhookSecret?: string | null;
    providerFields?: Record<string, string | null | undefined>;
    paymentApiPath?: string | null;
  },
): Promise<{ id: string }> {
  const providerId = input.provider.trim().toLowerCase();
  if (providerId === 'demo' && !isCourierDemoAllowed()) {
    throw new ValidationError('The demo courier can only be configured in development builds.');
  }
  const provider = getProvider(providerId);
  const existing = await prisma.courierAccount.findUnique({ where: { provider: providerId } });
  if (input.isDefault && !input.isActive) {
    throw new ValidationError('Choose an active provider as the default for new bookings.', { isDefault: ['Activate the provider first.'] });
  }
  if ((input.isActive || input.isDefault) && !hasCourierCapability(provider, 'booking')) {
    throw new ValidationError(`${provider.info.name} cannot be selected for automated courier booking.`, { provider: ['This provider does not support booking.'] });
  }
  const declaredFields = provider.info.credentialFields;
  const customFields = declaredFields.filter((field) => !['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key));
  const submittedFields = input.providerFields ?? {};
  const allowedKeys = new Set(customFields.map((field) => field.key));
  const unknownKeys = Object.keys(submittedFields).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new ValidationError('The submitted settings do not match the registered provider fields.', { providerFields: [`Unsupported field: ${unknownKeys[0]}`] });
  }
  for (const field of declaredFields) {
    if (field.maxLength === undefined) continue;
    const value = ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
      ? (input as Record<string, unknown>)[field.key]
      : submittedFields[field.key];
    if (typeof value === 'string' && value.trim().length > field.maxLength) {
      throw new ValidationError(`${field.label} must be at most ${field.maxLength} characters.`, { [field.key]: [`Maximum ${field.maxLength} characters.`] });
    }
  }

  const mask = '••••';
  const secretValue = (incoming: string | null | undefined, stored: string | null): string | null => {
    if (!incoming || incoming.includes(mask)) return decryptCourierSecret(stored);
    return incoming.trim() || decryptCourierSecret(stored);
  };
  const coreField = (key: 'apiKey' | 'secretKey' | 'baseUrl' | 'webhookSecret' | 'paymentApiPath', incoming: string | null | undefined): string | null => {
    const stored = existing?.[key] ?? null;
    const field = declaredFields.find((entry) => entry.key === key);
    const submitted = field ? incoming : undefined;
    const secret = LEGACY_SECRET_FIELDS.has(key) || Boolean(field?.secret);
    if (secret) return encryptCredential(secretValue(submitted, stored));
    if (submitted === undefined) return stored;
    return submitted?.trim() || null;
  };

  const apiKey = coreField('apiKey', input.apiKey);
  const secretKey = coreField('secretKey', input.secretKey);
  const baseUrl = coreField('baseUrl', input.baseUrl);
  const webhookSecret = coreField('webhookSecret', input.webhookSecret);
  const paymentApiPath = coreField('paymentApiPath', input.paymentApiPath);
  const providerFields: Record<string, string> = {};
  if (existing?.providerFields && typeof existing.providerFields === 'object' && !Array.isArray(existing.providerFields)) {
    for (const [key, value] of Object.entries(existing.providerFields as Record<string, unknown>)) {
      if (typeof value === 'string') providerFields[key] = value;
    }
  }

  for (const field of customFields) {
    const hasIncoming = Object.prototype.hasOwnProperty.call(submittedFields, field.key);
    const incoming = submittedFields[field.key];
    const stored = storedCourierField(existing, field.key);
    if (field.secret) {
      const plaintext = !incoming || incoming.includes(mask) ? decryptCourierSecret(stored) : incoming.trim() || decryptCourierSecret(stored);
      const encrypted = encryptCredential(plaintext);
      if (encrypted) providerFields[field.key] = encrypted;
      else delete providerFields[field.key];
    } else if (hasIncoming) {
      if (incoming?.trim()) providerFields[field.key] = incoming.trim();
      else delete providerFields[field.key];
    }
  }

  const candidateRow = {
    provider: providerId,
    apiKey,
    secretKey,
    baseUrl,
    webhookSecret,
    paymentApiPath,
    providerFields: providerFields as Prisma.InputJsonValue,
  };
  const effectiveCredentials = providerCredentials(candidateRow as unknown as CourierAccount, providerId);
  if (input.isActive) {
    for (const field of declaredFields.filter((entry) => entry.required)) {
      const value = ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
        ? effectiveCredentials[field.key as keyof CourierCredentials]
        : effectiveCredentials.fields?.[field.key];
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new ValidationError(`${field.label} is required before this provider can be enabled.`, { [field.key]: ['Required'] });
      }
    }
    if (!provider.isConfigured(effectiveCredentials)) {
      throw new ValidationError(`${provider.info.name} is not fully configured. Complete its required settings before enabling it.`);
    }
  }

  const saved = await prisma.$transaction(async (tx) => {
    const account = await tx.courierAccount.upsert({
      where: { provider: providerId },
      create: {
        provider: providerId,
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl,
        webhookUrl: input.webhookUrl?.trim() || null,
        webhookSecret,
        paymentApiPath,
        providerFields: providerFields as Prisma.InputJsonValue,
      },
      update: {
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl,
        webhookUrl: input.webhookUrl?.trim() || existing?.webhookUrl || null,
        webhookSecret,
        paymentApiPath,
        providerFields: providerFields as Prisma.InputJsonValue,
      },
      select: { id: true, provider: true },
    });
    if (input.isDefault) {
      await tx.courierAccount.updateMany({ where: { id: { not: account.id } }, data: { isDefault: false } });
    }
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_SAVED',
      entityType: 'CourierAccount',
      entityId: account.id,
      entityRef: account.provider,
      afterData: {
        isActive: input.isActive,
        isDefault: input.isDefault,
        configured: provider.isConfigured(effectiveCredentials),
        credentialFields: declaredFields.map((field) => ({ key: field.key, configured: Boolean(
          ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
            ? effectiveCredentials[field.key as keyof CourierCredentials]
            : effectiveCredentials.fields?.[field.key],
        ) })),
      },
    });
    return account;
  });
  return { id: saved.id };
}

export async function testCourierConnection(user: SessionUser, providerId: string): Promise<{ message: string }> {
  if (!user.isAdministrator && !user.permissions.has('settings.manage')) {
    throw new ForbiddenError('You need the settings.manage permission to test courier connections.');
  }
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) {
    throw new DomainError(`${resolved.provider.info.name} is not fully configured. Save its required settings first.`, 'COURIER_NOT_CONFIGURED');
  }
  let result: { ok: boolean; message: string };
  try {
    result = await testCourierConnectionAdapter(resolved.provider, resolved.credentials);
  } catch (error) {
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'COURIER_CONNECTION_TESTED',
      entityType: 'CourierAccount',
      entityId: resolved.accountId,
      entityRef: resolved.provider.info.id,
      afterData: { ok: false, code: error instanceof CourierIntegrationError ? error.code : 'COURIER_CONNECTION_FAILED' },
    });
    if (error instanceof CourierIntegrationError) throw integrationDomainError(resolved.provider.info.name, error);
    throw error;
  }
  if (!result.ok) {
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'COURIER_CONNECTION_TESTED',
      entityType: 'CourierAccount',
      entityId: resolved.accountId,
      entityRef: resolved.provider.info.id,
      afterData: { ok: false, code: 'COURIER_CONNECTION_FAILED' },
    });
    throw new DomainError(result.message, 'COURIER_CONNECTION_FAILED');
  }
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'COURIER_CONNECTION_TESTED',
    entityType: 'CourierAccount',
    entityId: resolved.accountId,
    entityRef: resolved.provider.info.id,
    afterData: { ok: true },
  });
  return { message: result.message };
}

export async function clearCourierAccount(actor: SessionUser, providerId: string): Promise<void> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const existing = await prisma.courierAccount.findUnique({ where: { provider: normalizedProviderId }, select: { id: true } });
  if (!existing) return;
  await prisma.$transaction(async (tx) => {
    await tx.courierAccount.delete({ where: { id: existing.id } });
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_CLEARED',
      entityType: 'CourierAccount',
      entityId: existing.id,
      entityRef: normalizedProviderId,
    });
  });
}

// ---------------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------------

type BookingOrder = NonNullable<Awaited<ReturnType<typeof loadBookingOrder>>>;
type PreparedBooking = {
  order: BookingOrder;
  resolved: ResolvedCourier;
  request: import('@/integrations/courier/types').CourierBookingRequest;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  note: string | null;
  codAmount: ReturnType<typeof payableAfterAdvance>;
};

async function loadBookingOrder(orderId: string) {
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
      customerCollectable: true,
      amountPaid: true,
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
): Promise<PreparedBooking> {
  requireCourierPermission(user);
  const order = await loadBookingOrder(input.orderId);
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (order.consignment) throw new DomainError('This order already has a courier booking. Refresh its tracking instead of booking another parcel.', 'ALREADY_BOOKED');
  if (order.status !== 'CONFIRMED') {
    const current = order.status.replaceAll('_', ' ').toLowerCase();
    throw new DomainError(`Must be Confirmed before courier booking (currently ${current}).`, 'ORDER_NOT_CONFIRMED');
  }

  const resolved = input.provider ? await resolveSpecific(input.provider) : await resolveCourierForOrder(order.id);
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
  if (provider.info.id === DEMO_PROVIDER_ID && !consignmentId) {
    throw new ValidationError('Enter the courier consignment ID for the demo booking.', { consignmentId: ['Required'] });
  }

  const recipientName = (input.recipientName?.trim() || order.customerName).trim();
  const recipientPhone = normalizePhone(input.recipientPhone?.trim() || order.customerPhone) ?? (input.recipientPhone?.trim() || order.customerPhone || '');
  const recipientAddress = (input.recipientAddress?.trim() || [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')).trim();
  const note = input.note?.trim() || order.courierNote || order.deliveryNote || null;
  const codAmount = payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid });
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

function jsonInput(value: unknown): Prisma.InputJsonValue {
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

function integrationDomainError(providerName: string, error: CourierIntegrationError): DomainError {
  const code = error.code ?? (error.status ? `COURIER_HTTP_${error.status}` : 'COURIER_BOOKING_FAILED');
  return new DomainError(`${providerName}: ${error.message}`, code, {
    fieldErrors: error.fieldErrors,
    details: { httpStatus: error.status, retryable: error.retryable, providerCode: error.code },
  });
}

function isUniqueConflict(error: unknown): boolean {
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
): Promise<{ trackingCode: string | null; invoice: string; provider: string }> {
  const prepared = await prepareCourierBooking(user, input);
  let result: import('@/integrations/courier/types').CourierBookingResult;
  try {
    result = await bookWithCourier(prepared.resolved.provider, prepared.resolved.credentials, prepared.request);
  } catch (error) {
    if (error instanceof CourierIntegrationError) throw integrationDomainError(prepared.resolved.provider.info.name, error);
    throw error;
  }
  await safelyPersistBooking(user, prepared, result);
  return { trackingCode: result.trackingCode, invoice: result.invoice, provider: prepared.resolved.provider.info.id };
}

export async function bookConsignmentsBulk(
  user: SessionUser,
  orderIds: string[],
  providerId?: string,
  consignmentIds?: Record<string, string | null | undefined>,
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
      }));
    } catch (error) {
      failed.push({ orderId, code: orderId, reason: error instanceof Error ? error.message : 'Order is not eligible for courier booking.' });
    }
  }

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

    if (hasCourierCapability(provider, 'bulkBooking') && group.length > 1) {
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

      for (let index = 0; index < group.length; index += 1) {
        const item = group[index]!;
        const result = results[index];
        if (!result || result.invoice !== item.request.orderCode || (result.booking && result.booking.invoice !== item.request.orderCode)) {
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

export async function resolveSpecific(providerId: string): Promise<ResolvedCourier> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const account = await prisma.courierAccount.findUnique({ where: { provider: normalizedProviderId } });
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
      customerCollectable: true,
      amountPaid: true,
      consignment: { select: { id: true, provider: true, trackingCode: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
        codAmount: payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid }),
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

// ---------------------------------------------------------------------------
// Cancel / track / sync
// ---------------------------------------------------------------------------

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
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
      await clearOrderCourierCollection(tx, order.id);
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
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
    await clearOrderCourierCollection(tx, order.id);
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
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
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
    invoice: order.code,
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
        ...(snapshot.note ? { trackingMessage: snapshot.note.slice(0, 1000) } : {}),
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

    if (nextStatus === 'CANCELLED') {
      await clearOrderCourierCollection(tx, order.id);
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

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/**
 * Applies a courier webhook. Idempotent on (provider, providerEventId): a retried
 * delivery is recorded once and the second call reports it was a duplicate.
 * Unknown tracking codes are stored as unprocessed events rather than dropped, so
 * a mis-keyed parcel can be investigated.
 */
type WebhookResult = {
  accepted: boolean;
  duplicate: boolean;
  reason: string | null;
  statusCode: number;
  orderId?: string | null;
};

function webhookEventId(input: {
  headers: Headers;
  event: import('@/integrations/courier/types').CourierWebhookEvent;
  rawBody: string;
  credentials: import('@/integrations/courier/types').CourierCredentials;
}): string {
  const idempotencyKey = input.headers.get('idempotency-key')?.trim();
  // Provider event ids are authoritative. A caller-supplied transport key must
  // never make the same provider event apply twice under a different identifier.
  const source = input.event.providerEventId || idempotencyKey || input.rawBody;
  const containsCredential = [input.credentials.apiKey, input.credentials.secretKey, input.credentials.baseUrl, input.credentials.webhookSecret, input.credentials.paymentApiPath, ...Object.values(input.credentials.fields ?? {})]
    .some((secret) => Boolean(secret && source.includes(secret)));
  if (!containsCredential && source.length <= 120 && /^[\w.:/-]+$/.test(source)) return source;
  return createHash('sha256').update(source).digest('hex');
}

async function findWebhookConsignment(
  tx: Tx,
  provider: string,
  event: import('@/integrations/courier/types').CourierWebhookEvent,
) {
  const key = courierWebhookMatchKey(event);
  if (!key) return { consignment: null, ambiguous: false };
  const where: Prisma.CourierConsignmentWhereInput = key.kind === 'consignmentId'
    ? { provider, consignmentId: key.value }
    : key.kind === 'trackingCode'
      ? { provider, trackingCode: key.value }
      : { provider, order: { is: { code: key.value } } };
  const matches = await tx.courierConsignment.findMany({
    where,
    select: { id: true, orderId: true },
    take: 2,
  });
  return { consignment: matches.length === 1 ? matches[0] : null, ambiguous: matches.length > 1 };
}

function eventMetadata(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function webhookTimestamp(raw: string | null): Date | null {
  if (!raw) return null;
  const date = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(date.getTime()) ? null : date;
}

async function clearOrderCourierCollection(tx: Tx, orderId: string): Promise<void> {
  if (!(await lockOrderRow(tx, orderId))) return;
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { courierCollectedAmount: true },
  });
  if (!order || order.courierCollectedAmount?.equals(0)) return;
  await tx.order.update({
    where: { id: orderId },
    data: { courierCollectedAmount: money(0) },
  });
}

function isUnmatchedWebhookResult(value: string | null): boolean {
  return Boolean(value?.startsWith('Unmatched:'));
}

/** Applies an authenticated, already-durable event. */
async function processStoredCourierEvent(input: {
  storedEventId: string;
  providerId: string;
  provider: ReturnType<typeof getProvider>;
  event: import('@/integrations/courier/types').CourierWebhookEvent;
  allowUnmatchedRetry?: boolean;
  actor?: SessionUser;
}): Promise<WebhookResult> {
  return withTransaction(async (tx) => {
    const retryConditions: Prisma.CourierEventWhereInput[] = [{ processingResult: null }];
    if (input.allowUnmatchedRetry) retryConditions.push({ processingResult: { startsWith: 'Unmatched:' } });
    const claim = await tx.courierEvent.updateMany({
      where: { id: input.storedEventId, processed: false, OR: retryConditions },
      data: { processingResult: 'processing' },
    });
    if (claim.count === 0) {
      const latest = await tx.courierEvent.findUniqueOrThrow({
        where: { id: input.storedEventId },
        select: { processed: true, processingResult: true, orderId: true },
      });
      if (latest.processed || isUnmatchedWebhookResult(latest.processingResult)) {
        return {
          accepted: true,
          duplicate: true,
          reason: latest.processingResult ?? 'Duplicate webhook already processed.',
          statusCode: 200,
          orderId: latest.orderId,
        };
      }
      throw new DomainError('Webhook processing is already in progress. Retry this event.', 'WEBHOOK_RETRY');
    }

    const lookup = await findWebhookConsignment(tx, input.providerId, input.event);
    const matchedConsignment = lookup.consignment;
    const nextStatus = input.event.status ? toCourierStatus(input.event.normalizedStatus ?? 'unknown') : null;
    let result = `Recorded ${input.event.eventType} notification.`;
    let orderId: string | null = null;
    let processed = true;
    const eventKind = input.event.eventType.trim().toLowerCase();

    if (matchedConsignment) {
      // Different provider event IDs can arrive concurrently. Lock the parcel
      // and order before reading the saved timestamp/status so a stale event is
      // checked against the latest committed webhook, not a racing snapshot.
      await tx.$queryRaw`SELECT "id" FROM "CourierConsignment" WHERE "id" = ${matchedConsignment.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${matchedConsignment.orderId} FOR UPDATE`;
      const consignment = await tx.courierConsignment.findUniqueOrThrow({
        where: { id: matchedConsignment.id },
        select: { id: true, orderId: true, status: true, trackingCode: true, trackingMessage: true, webhookUpdatedAt: true, metadata: true },
      });
      orderId = consignment.orderId;
      const order = await tx.order.findUnique({
        where: { id: consignment.orderId },
        select: {
          id: true,
          code: true,
          storeId: true,
          courierStatus: true,
          courierCollectedAmount: true,
          courierDeductionDelivery: true,
        },
      });
      if (['delivery_status', 'tracking_update'].includes(eventKind) && order && input.event.status && nextStatus) {
        // An active parcel may still report after its exchange replacement is
        // cancelled. Preserve provider facts and any review signal on the
        // courier dimension; user-initiated courier actions are guarded above,
        // and this path never reopens the order or its cancelled lines.
        const rawPayload = eventMetadata(input.event.payload);
        const metadata = eventMetadata(consignment.metadata);
        const incomingAt = webhookTimestamp(input.event.occurredAt);
        const previousAt = consignment.webhookUpdatedAt
          ?? (typeof metadata.latestDeliveryStatusAt === 'string' ? webhookTimestamp(metadata.latestDeliveryStatusAt) : null)
          ?? (typeof metadata.latestTrackingAt === 'string' ? webhookTimestamp(metadata.latestTrackingAt) : null);
        const latestRawStatus = typeof metadata.rawStatus === 'string' ? metadata.rawStatus : consignment.status;
        const outOfOrder = isCourierWebhookOutOfOrder({
          incomingAt,
          latestAt: previousAt,
          incomingStatus: input.event.status,
          latestStatus: latestRawStatus,
          currentCourierStatus: order.courierStatus,
          nextCourierStatus: nextStatus,
        });
        const eventAt = incomingAt ?? new Date();
        const unrecognizedStatus = input.event.normalizedStatus === null || input.event.normalizedStatus === 'unknown';
        const allowed = canTransitionCourier(order.courierStatus, nextStatus);
        const applied = !unrecognizedStatus && !outOfOrder && allowed && order.courierStatus !== nextStatus
          ? await setCourierStatusFromProvider(tx, order.id, nextStatus, {
              note: input.event.note,
              actorName: input.provider.info.name,
              isSystem: true,
              trackingCode: input.event.trackingCode,
              consignmentStatus: input.event.status,
            })
          : { changed: false, needsSync: false };
        const codAmount = input.event.codAmount ?? rawPayload.cod_amount;
        const deliveryCharge = input.event.deliveryCharge ?? rawPayload.delivery_charge;
        const nextMetadata = outOfOrder
          ? {
              ...metadata,
              lastOutOfOrderDeliveryReport: { status: input.event.status, occurredAt: input.event.occurredAt },
            }
          : {
              ...metadata,
              invoice: input.event.invoice ?? metadata.invoice ?? order.code,
              rawStatus: input.event.status,
              normalizedStatus: input.event.normalizedStatus ?? 'unknown',
              latestDeliveryStatusAt: eventAt.toISOString(),
              ...(codAmount !== undefined ? { reportedCodAmount: codAmount } : {}),
              ...(deliveryCharge !== undefined ? { reportedDeliveryCharge: deliveryCharge } : {}),
              ...(rawPayload.return_status !== undefined ? { returnStatus: rawPayload.return_status } : {}),
            };
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            ...(!outOfOrder ? {
              status: input.event.status.slice(0, 40),
              ...(input.event.trackingCode ? { trackingCode: input.event.trackingCode.slice(0, 80) } : {}),
              ...(input.event.note ? { trackingMessage: input.event.note.slice(0, 1000) } : {}),
              webhookUpdatedAt: eventAt,
            } : {}),
            metadata: nextMetadata as Prisma.InputJsonValue,
          },
        });

        let orderFinancialsChanged = false;
        const reportedCollection = order.courierStatus === 'CANCELLED' || nextStatus === 'CANCELLED'
          ? money(0)
          : input.providerId === 'steadfast'
            && (typeof codAmount === 'string' || typeof codAmount === 'number')
            ? money(dec(codAmount))
            : null;
        const reportedDeliveryCharge = input.providerId === 'steadfast'
          && (typeof deliveryCharge === 'string' || typeof deliveryCharge === 'number')
          ? money(dec(deliveryCharge))
          : null;
        const orderFinancialPatch: Prisma.OrderUpdateInput = {};
        if (!outOfOrder && reportedCollection !== null) {
          if (order.courierCollectedAmount === null || !order.courierCollectedAmount.equals(reportedCollection)) {
            orderFinancialPatch.courierCollectedAmount = reportedCollection;
          }
        }
        if (!outOfOrder && reportedDeliveryCharge !== null) {
          if (order.courierDeductionDelivery === null || !order.courierDeductionDelivery.equals(reportedDeliveryCharge)) {
            orderFinancialPatch.courierDeductionDelivery = reportedDeliveryCharge;
            orderFinancialsChanged = true;
          }
        }
        if (Object.keys(orderFinancialPatch).length > 0) {
          if (!applied.changed && !unrecognizedStatus && allowed) {
            orderFinancialPatch.version = { increment: 1 };
          }
          await tx.order.update({ where: { id: order.id }, data: orderFinancialPatch });
          if (orderFinancialsChanged) await recalculateOrderFinancials(tx, order.id);
        }

        if (outOfOrder || unrecognizedStatus || !allowed) {
          const conflict = outOfOrder
            ? `${input.provider.info.name} sent a stale or unordered delivery event (${input.event.status} at ${input.event.occurredAt ?? 'unknown time'}); the current courier status ${order.courierStatus} was preserved.`
            : unrecognizedStatus
              ? `${input.provider.info.name} reported an unrecognized courier status "${input.event.status}". The raw status was retained and staff review is required.`
              : `${input.provider.info.name} reports ${input.event.status}; the courier workflow does not allow it from ${order.courierStatus}. The current courier status was preserved.`;
          await tx.order.update({
            where: { id: order.id },
            data: { courierSyncStatus: 'REQUIRED', courierSyncNote: conflict, version: { increment: 1 } },
          });
          result = outOfOrder
            ? `Out-of-order courier event stored but not applied; ${order.courierStatus} remains current.`
            : unrecognizedStatus
              ? `Unknown courier status stored but not applied; ${order.courierStatus} remains current and needs review.`
              : `Courier transition conflict stored but not applied; ${order.courierStatus} remains current.`;
          await recordActivity(tx, input.actor ?? null, {
            module: 'orders',
            action: outOfOrder ? 'COURIER_WEBHOOK_OUT_OF_ORDER' : unrecognizedStatus ? 'COURIER_STATUS_UNKNOWN' : 'COURIER_SYNC_CONFLICT',
            entityType: 'Order',
            entityId: order.id,
            entityRef: order.code,
            storeId: order.storeId,
            reason: conflict,
            beforeData: { courierStatus: order.courierStatus },
            afterData: { courierStatus: order.courierStatus, reportedStatus: nextStatus, rawStatus: input.event.status, occurredAt: input.event.occurredAt },
          });
        } else if (!applied.changed) {
          result = `Status ${input.event.status} recorded; no courier status change was needed.`;
        } else {
          result = `Courier status moved to ${nextStatus}; external status is ${input.event.status}.`;
        }
        // A status-bearing tracking_update already writes its note through the
        // status-transition log when the state changes. Preserve same-status or
        // conflicted tracking notes in the order timeline as well.
        if (eventKind === 'tracking_update' && !outOfOrder && !applied.changed && input.event.note) {
          await tx.orderDeliveryLog.create({
            data: {
              orderId: order.id,
              event: 'COURIER_TRACKING_UPDATE',
              detail: input.event.note.slice(0, 1000),
              actorName: input.provider.info.name,
              isSystem: true,
              createdAt: eventAt,
            },
          });
        }
        if (!outOfOrder && !unrecognizedStatus && allowed && ['PARTIAL_DELIVERED', 'DELIVERED', 'RETURNED'].includes(nextStatus)) {
          await applyCourierDeliveryPolicy(tx, order.id, nextStatus as 'DELIVERED' | 'PARTIAL_DELIVERED' | 'RETURNED', {
            providerName: input.provider.info.name,
            rawStatus: input.event.status,
            note: input.event.note,
          });
        }
      } else if (eventKind === 'tracking_update') {
        const metadata = eventMetadata(consignment.metadata);
        const incomingAt = webhookTimestamp(input.event.occurredAt);
        const previousAt = consignment.webhookUpdatedAt
          ?? (typeof metadata.latestDeliveryStatusAt === 'string' ? webhookTimestamp(metadata.latestDeliveryStatusAt) : null)
          ?? (typeof metadata.latestTrackingAt === 'string' ? webhookTimestamp(metadata.latestTrackingAt) : null);
        const latestRawStatus = typeof metadata.rawStatus === 'string' ? metadata.rawStatus : consignment.status;
        const outOfOrder = isCourierWebhookOutOfOrder({
          incomingAt,
          latestAt: previousAt,
          incomingStatus: input.event.status,
          latestStatus: latestRawStatus,
          currentCourierStatus: order?.courierStatus ?? 'UNKNOWN',
          nextCourierStatus: nextStatus,
        });
        const eventAt = incomingAt ?? new Date();
        const nextMetadata = outOfOrder
          ? { ...metadata, lastOutOfOrderTrackingReport: { note: input.event.note, occurredAt: input.event.occurredAt } }
          : {
              ...metadata,
              ...(input.event.note ? { latestTrackingMessage: input.event.note } : {}),
              ...(input.event.codAmount !== null && input.event.codAmount !== undefined ? { reportedCodAmount: input.event.codAmount } : {}),
              ...(input.event.deliveryCharge !== null && input.event.deliveryCharge !== undefined ? { reportedDeliveryCharge: input.event.deliveryCharge } : {}),
              latestTrackingAt: eventAt.toISOString(),
            };
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            ...(!outOfOrder ? {
              ...(input.event.trackingCode ? { trackingCode: input.event.trackingCode.slice(0, 80) } : {}),
              ...(input.event.note ? { trackingMessage: input.event.note.slice(0, 1000) } : {}),
              webhookUpdatedAt: eventAt,
            } : {}),
            metadata: nextMetadata as Prisma.InputJsonValue,
          },
        });

        if (!outOfOrder && input.providerId === 'steadfast' && order) {
          const orderPatch: Prisma.OrderUpdateInput = {};
          let orderFinancialsChanged = false;
          const reportedCollection = order.courierStatus === 'CANCELLED'
            ? money(0)
            : input.event.codAmount !== null && input.event.codAmount !== undefined
              ? money(dec(input.event.codAmount))
              : null;
          if (reportedCollection !== null && (order.courierCollectedAmount === null || !order.courierCollectedAmount.equals(reportedCollection))) {
            orderPatch.courierCollectedAmount = reportedCollection;
          }
          if (input.event.deliveryCharge !== null && input.event.deliveryCharge !== undefined) {
            const deliveryCharge = money(dec(input.event.deliveryCharge));
            if (order.courierDeductionDelivery === null || !order.courierDeductionDelivery.equals(deliveryCharge)) {
              orderPatch.courierDeductionDelivery = deliveryCharge;
              orderFinancialsChanged = true;
            }
          }
          if (Object.keys(orderPatch).length > 0) {
            orderPatch.version = { increment: 1 };
            await tx.order.update({ where: { id: order.id }, data: orderPatch });
            if (orderFinancialsChanged) await recalculateOrderFinancials(tx, order.id);
          }
        }

        if (!outOfOrder && input.event.note) {
          await tx.orderDeliveryLog.create({
            data: {
              orderId: consignment.orderId,
              event: 'COURIER_TRACKING_UPDATE',
              detail: input.event.note.slice(0, 1000),
              actorName: input.provider.info.name,
              isSystem: true,
              createdAt: eventAt,
            },
          });
        }
        result = outOfOrder
          ? 'Out-of-order tracking update stored for audit; newer courier fields were preserved.'
          : input.event.note ? 'Tracking message appended to the order history.' : 'Tracking update stored; it did not include a message.';
      } else if (eventKind === 'consignment_update') {
        const rawPayload = eventMetadata(input.event.payload);
        const changed = Array.isArray(rawPayload.changed) ? rawPayload.changed.filter((value): value is string => typeof value === 'string') : [];
        const metadata = eventMetadata(consignment.metadata);
        await tx.courierConsignment.update({
          where: { id: consignment.id },
          data: {
            metadata: {
              ...metadata,
              latestConsignmentUpdate: rawPayload.values ?? rawPayload,
              latestConsignmentUpdateAt: input.event.occurredAt,
              changedCourierFields: changed,
            } as Prisma.InputJsonValue,
          },
        });
        if (order && changed.length > 0) {
          const note = `${input.provider.info.name} changed courier-side fields: ${changed.join(', ')}. Review the courier event; internal customer details were not overwritten.`;
          await tx.order.update({ where: { id: order.id }, data: { courierSyncStatus: 'REQUIRED', courierSyncNote: note } });
          result = `Courier-side changes recorded for staff review: ${changed.join(', ')}.`;
          await tx.orderDeliveryLog.create({
            data: { orderId: order.id, event: 'COURIER_CONSIGNMENT_UPDATE', detail: result, actorName: input.provider.info.name, isSystem: true },
          });
        }
      }
    } else {
      result = lookup.ambiguous
        ? 'Unmatched: webhook identifier points to multiple courier consignments; no order was changed.'
        : 'Unmatched: webhook stored for staff review; no courier consignment matched its preferred identifier.';
      processed = false;
    }

    await tx.courierEvent.update({
      where: { id: input.storedEventId },
      data: {
        orderId,
        eventType: input.event.eventType.slice(0, 60),
        normalizedStatus: nextStatus,
        processingResult: result.slice(0, 500),
        processed,
        processedAt: processed ? new Date() : null,
      },
    });
    if (input.actor) {
      await recordActivity(tx, input.actor, {
        module: 'settings',
        action: 'COURIER_WEBHOOK_RETRIED',
        entityType: 'CourierEvent',
        entityId: input.storedEventId,
        entityRef: input.event.providerEventId,
        afterData: { result, orderId },
      });
    }
    return { accepted: true, duplicate: false, reason: result, statusCode: 200, orderId };
  });
}

/**
 * Public webhook entry point. Authentication is verified against the exact raw
 * request body before any event or payload is persisted.
 */
export async function processCourierWebhook(input: {
  provider: string;
  rawBody: string;
  headers: Headers;
  payload: unknown;
}): Promise<WebhookResult> {
  const providerId = input.provider.trim().toLowerCase();
  if (providerId === 'demo' && !isCourierDemoAllowed()) {
    return { accepted: false, duplicate: false, reason: 'The demo courier is disabled outside development builds.', statusCode: 403 };
  }
  let provider: ReturnType<typeof getProvider>;
  try {
    provider = getProvider(providerId);
  } catch {
    return { accepted: false, duplicate: false, reason: 'Unknown or unavailable courier provider.', statusCode: 404 };
  }
  if (!hasCourierCapability(provider, 'webhooks')) {
    return { accepted: false, duplicate: false, reason: `${provider.info.name} does not accept webhooks.`, statusCode: 404 };
  }
  const account = await prisma.courierAccount.findUnique({ where: { provider: providerId } });
  const credentials = providerCredentials(account, providerId);
  if (!verifyCourierWebhook(provider, { headers: input.headers, rawBody: input.rawBody, credentials })) {
    return { accepted: false, duplicate: false, reason: 'Webhook authentication failed.', statusCode: 401 };
  }
  const parsed = parseCourierWebhook(provider, input.payload);
  if (!parsed) {
    return { accepted: false, duplicate: false, reason: 'Webhook payload does not match a supported event shape.', statusCode: 400 };
  }
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);
  const providerEventId = webhookEventId({ headers: input.headers, event, rawBody: input.rawBody, credentials });
  const rawBodyHash = createHash('sha256').update(input.rawBody, 'utf8').digest('hex');
  let stored = await prisma.courierEvent.findUnique({
    where: { provider_providerEventId: { provider: providerId, providerEventId } },
    select: { id: true, processed: true, processingResult: true, orderId: true },
  });
  if (stored?.processed) {
    return { accepted: true, duplicate: true, reason: stored.processingResult ?? 'Duplicate webhook already processed.', statusCode: 200, orderId: stored.orderId };
  }
  if (stored && isUnmatchedWebhookResult(stored.processingResult)) {
    return { accepted: true, duplicate: true, reason: stored.processingResult, statusCode: 200, orderId: stored.orderId };
  }
  if (!stored) {
    try {
      stored = await prisma.courierEvent.create({
        data: {
          provider: providerId,
          providerEventId,
          eventType: event.eventType.slice(0, 60),
          payload: event.payload as Prisma.InputJsonValue,
          rawBodyHash,
          signatureValid: true,
          processed: false,
        },
        select: { id: true, processed: true, processingResult: true, orderId: true },
      });
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      stored = await prisma.courierEvent.findUniqueOrThrow({
        where: { provider_providerEventId: { provider: providerId, providerEventId } },
        select: { id: true, processed: true, processingResult: true, orderId: true },
      });
      if (stored.processed || isUnmatchedWebhookResult(stored.processingResult)) {
        return { accepted: true, duplicate: true, reason: stored.processingResult ?? 'Duplicate webhook already processed.', statusCode: 200, orderId: stored.orderId };
      }
    }
  }

  return processStoredCourierEvent({ storedEventId: stored.id, providerId, provider, event });
}

/**
 * Development-only helper for the simulator screen: advances the scripted journey
 * to the elapsed point and posts the resulting event through the same webhook
 * processor, so the demo exercises the real path end to end.
 */
export async function simulateDemoCourierTick(user: SessionUser, orderId: string): Promise<{ status: CourierProviderStatus; applied: string | null }> {
  requireCourierPermission(user);
  if (!isCourierDemoAllowed()) throw new DomainError('The demo courier only runs in development builds.', 'DEMO_FORBIDDEN');
  const consignment = await prisma.courierConsignment.findFirst({
    where: { orderId, provider: 'demo' },
    select: { trackingCode: true, submittedAt: true, orderId: true, order: { select: { storeId: true, status: true, isExchange: true } } },
  });
  if (!consignment?.trackingCode) throw new DomainError('This order has no demo consignment.', 'NO_CONSIGNMENT');
  if (!canAccessStore(user, consignment.order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(consignment.order);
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

/** Recent courier events, for the settings screen's audit/review panel. */
export async function recentCourierEvents(take = 15) {
  return prisma.courierEvent.findMany({
    orderBy: { receivedAt: 'desc' },
    take,
    select: {
      id: true,
      provider: true,
      providerEventId: true,
      eventType: true,
      normalizedStatus: true,
      processingResult: true,
      processed: true,
      signatureValid: true,
      receivedAt: true,
      processedAt: true,
      orderId: true,
      payload: true,
      rawBodyHash: true,
      order: { select: { id: true, code: true } },
    },
  });
}

export type CourierWebhookReviewEvent = Awaited<ReturnType<typeof recentCourierEvents>>[number];

export async function getCourierWebhookEvent(eventId: string) {
  return prisma.courierEvent.findUnique({ where: { id: eventId } });
}

/** A staff-only view of retained webhook details for audit. */
export async function courierWebhookReviewPayload(eventId: string) {
  const event = await getCourierWebhookEvent(eventId);
  if (!event) throw new NotFoundError('Courier event');
  return {
    id: event.id,
    provider: event.provider,
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    normalizedStatus: event.normalizedStatus,
    signatureValid: event.signatureValid,
    processed: event.processed,
    processingResult: event.processingResult,
    receivedAt: event.receivedAt,
    rawBodyHash: event.rawBodyHash,
    payload: event.payload,
  };
}

/** Retry a previously authenticated event after staff have linked its parcel. */
export async function retryCourierWebhookEvent(user: SessionUser, eventId: string): Promise<{ orderId: string | null }> {
  if (!user.isAdministrator && !user.permissions.has('settings.manage')) {
    throw new ForbiddenError('You need the settings.manage permission to retry courier webhooks.');
  }
  const stored = await getCourierWebhookEvent(eventId);
  if (!stored) throw new NotFoundError('Courier event');
  if (!stored.signatureValid) throw new DomainError('An event without valid authentication cannot be replayed.', 'WEBHOOK_UNTRUSTED');
  if (stored.processed) throw new DomainError('This courier event has already been applied.', 'WEBHOOK_ALREADY_PROCESSED');
  if (!isUnmatchedWebhookResult(stored.processingResult) && stored.processingResult !== null) {
    throw new DomainError('This courier event is not in a retryable state.', 'WEBHOOK_NOT_RETRYABLE');
  }
  const provider = getProvider(stored.provider);
  const account = await prisma.courierAccount.findUnique({ where: { provider: stored.provider } });
  const credentials = providerCredentials(account, stored.provider);
  if (!hasCourierCapability(provider, 'webhooks')) throw new DomainError(`${provider.info.name} no longer supports webhook processing.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  const parsed = parseCourierWebhook(provider, stored.payload);
  if (!parsed) throw new DomainError('The stored courier event no longer matches its provider format.', 'WEBHOOK_INVALID_EVENT');
  const event = sanitizeCourierWebhookEvent(provider, parsed, credentials);
  const outcome = await processStoredCourierEvent({
    storedEventId: stored.id,
    providerId: stored.provider,
    provider,
    event,
    allowUnmatchedRetry: true,
    actor: user,
  });
  if (!outcome.accepted) throw new DomainError(outcome.reason ?? 'Courier event retry failed.', 'WEBHOOK_RETRY_REJECTED');
  return { orderId: outcome.orderId ?? null };
}

/** Provider-independent payment reads; payment reconciliation writes stay in the Payments service. */
export async function fetchCourierPaymentReport(
  user: SessionUser,
  providerId: string,
  input: { startDate?: string; endDate?: string; page?: number; perPage?: number },
) {
  if (!user.isAdministrator && !user.permissions.has('payments.view')) throw new ForbiddenError('You need the payments.view permission to read courier statements.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return listCourierPaymentSummaries(resolved.provider, resolved.credentials, input);
}

export async function fetchCourierPaymentDetail(user: SessionUser, providerId: string, paymentId: string) {
  if (!user.isAdministrator && !user.permissions.has('payments.view')) throw new ForbiddenError('You need the payments.view permission to read courier payment details.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return fetchCourierPayment(resolved.provider, resolved.credentials, paymentId);
}

export async function checkCourierFraud(user: SessionUser, providerId: string, phone: string) {
  requireCourierPermission(user);
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return runCourierFraudCheck(resolved.provider, resolved.credentials, phone);
}

async function settingsCourierOperation(user: SessionUser, providerId: string, capability: Parameters<typeof hasCourierCapability>[1]) {
  if (!user.isAdministrator && !user.permissions.has('settings.manage')) throw new ForbiddenError('You need the settings.manage permission to manage courier integrations.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  if (!hasCourierCapability(resolved.provider, capability)) {
    throw new DomainError(`${resolved.provider.info.name} does not support the ${capability} operation.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  }
  return resolved;
}

/** Provider-specific operational APIs remain behind capability-checked adapters. */
export async function courierBalance(user: SessionUser, providerId: string) {
  const resolved = await settingsCourierOperation(user, providerId, 'balance');
  return getCourierBalance(resolved.provider, resolved.credentials);
}

export async function courierParcelStates(user: SessionUser, providerId: string) {
  const resolved = await settingsCourierOperation(user, providerId, 'parcelStates');
  return getCourierParcelStates(resolved.provider, resolved.credentials);
}

export async function courierParcelsByState(user: SessionUser, providerId: string, state: string, options?: import('@/integrations/courier/types').CourierPageOptions) {
  const resolved = await settingsCourierOperation(user, providerId, 'parcelStates');
  return getCourierParcelsByState(resolved.provider, resolved.credentials, state, options);
}

export async function courierStatistics(user: SessionUser, providerId: string, query?: Record<string, string>) {
  const resolved = await settingsCourierOperation(user, providerId, 'statistics');
  return getCourierStatistics(resolved.provider, resolved.credentials, query);
}

export async function createCourierPickup(user: SessionUser, providerId: string, request: import('@/integrations/courier/types').CourierPickupRequest) {
  const resolved = await settingsCourierOperation(user, providerId, 'pickups');
  return createCourierPickupAdapter(resolved.provider, resolved.credentials, request);
}

export async function createCourierReturn(user: SessionUser, providerId: string, request: import('@/integrations/courier/types').CourierReturnRequest) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return createCourierReturnAdapter(resolved.provider, resolved.credentials, request);
}

export async function courierReturns(user: SessionUser, providerId: string, options?: import('@/integrations/courier/types').CourierPageOptions) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return listCourierReturns(resolved.provider, resolved.credentials, options);
}

export async function courierReturn(user: SessionUser, providerId: string, id: string | number) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return getCourierReturn(resolved.provider, resolved.credentials, id);
}

export async function courierPoliceStations(user: SessionUser, providerId: string, forceRefresh = false) {
  const resolved = await settingsCourierOperation(user, providerId, 'policeStations');
  return getCourierPoliceStations(resolved.provider, resolved.credentials, forceRefresh);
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
