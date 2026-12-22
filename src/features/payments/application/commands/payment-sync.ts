import 'server-only';
import { prisma } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';

import type { CourierPaymentSnapshot } from '@/integrations/courier/types';
import { canonicalPaymentId, findPaymentBySnapshotId } from './payment-allocation';
import type { UnmatchedPaymentReference } from '../queries/payment-reconciliation';
import { paymentProviderFor } from './payment-sync-normalize';
import { validatePaymentSnapshot } from './payment-sync-snapshot';
import { upsertPaymentFromProvider } from './payment-sync-settlement';
import { fetchCourierPayment as fetchPaymentFromAdapter } from '@/integrations/courier/service';
import type { SessionUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
/**
 * Add a payment by courier ID. Complete API details are applied atomically; if an
 * initial lookup fails, a new unverified shell is retained for later verification.
 */
export async function importCourierPayment(
  user: SessionUser,
  input: { provider: string; paymentId: string; storeId: string },
): Promise<{ id: string; verified: boolean; message: string }> {
  const providerId = input.provider.trim().toLowerCase();
  requireResourceStorePermission(user, input.storeId, 'payments.import');
  const { provider, credentials, supportsPayments, accountId } = await paymentProviderFor(providerId, input.storeId);
  const requestedId = canonicalPaymentId(provider.info.id, input.paymentId);
  let snapshot: CourierPaymentSnapshot | null = null;
  let failure: string | null = null;

  if (!supportsPayments) {
    failure = `${provider.info.name} does not expose a payment API.`;
  } else if (!provider.isConfigured(credentials)) {
    failure = `${provider.info.name} is not configured yet.`;
  } else {
    try {
      snapshot = validatePaymentSnapshot(provider.info.id, await fetchPaymentFromAdapter(provider, credentials, requestedId), requestedId);
    } catch (error) {
      failure = error instanceof Error ? error.message : 'The courier could not be reached.';
    }
  }

  if (snapshot) {
    const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId, { storeId: input.storeId, accountId });
    await recordActivity(prisma, user, {
      module: 'payments',
      action: 'COURIER_PAYMENT_IMPORTED',
      entityType: 'CourierPayment',
      entityId: imported.id,
      entityRef: `${provider.info.id}/${requestedId}`,
      afterData: { source: 'api', unmatched: imported.unmatched, matched: imported.matched },
    });
    return { id: imported.id, verified: true, message: 'Payment details and associated orders were fetched from the courier.' };
  }

  const existing = await findPaymentBySnapshotId(prisma, provider.info.id, requestedId, input.storeId);
  if (existing) {
    throw new ConflictError(`This payment already exists. The courier lookup failed, so its existing data was left unchanged${failure ? ` (${failure})` : ''}.`);
  }

  let payment: { id: string };
  try {
    payment = await withTransaction(async (tx) => {
      const duplicate = await findPaymentBySnapshotId(tx, provider.info.id, requestedId, input.storeId);
      if (duplicate) throw new ConflictError('This courier payment has already been recorded.');
      return tx.courierPayment.create({
        data: {
          storeId: input.storeId,
          courierAccountId: accountId,
          provider: provider.info.id,
          paymentId: requestedId,
          status: 'UNVERIFIED',
          amount: dec(0),
          isVerified: false,
          verificationError: 'Could not fetch a complete payment detail. Verify it again when the courier API is available.',
        },
        select: { id: true },
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError('This courier payment has already been recorded.');
    throw error;
  }
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_UNVERIFIED',
    entityType: 'CourierPayment',
    entityId: payment.id,
    entityRef: `${provider.info.id}/${requestedId}`,
    reason: failure,
    afterData: { source: 'manual', detailsFetched: false },
  });
  return { id: payment.id, verified: false, message: 'Could not fetch complete details. The payment reference was saved as unverified; no partial API data was applied.' };
}

/** Verify retries retrieval for an unverified payment (spec 12.3). */
export async function verifyCourierPayment(user: SessionUser, paymentId: string): Promise<{ verified: boolean; message: string }> {
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true, storeId: true, courierAccountId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  requireResourceStorePermission(user, payment.storeId, 'payments.verify');
  const { provider, credentials, supportsPayments, accountId } = await paymentProviderFor(payment.provider, payment.storeId);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);
  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not verify with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId, { storeId: payment.storeId, accountId: payment.courierAccountId ?? accountId });
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_VERIFIED',
    entityType: 'CourierPayment',
    entityId: imported.id,
    entityRef: `${payment.provider}/${payment.paymentId}`,
  });
  return { verified: true, message: 'Verified with the courier.' };
}

/** Manual, atomic refresh of a payment and its latest associated-order details. */
export async function resyncCourierPayment(
  user: SessionUser,
  paymentId: string,
): Promise<{
  id: string;
  matched: number;
  unmatched: number;
  totalOrderCount: number;
  matchedOrders: string[];
  unmatchedRows: UnmatchedPaymentReference[];
}> {
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true, storeId: true, courierAccountId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  requireResourceStorePermission(user, payment.storeId, 'payments.sync');
  const { provider, credentials, supportsPayments, accountId } = await paymentProviderFor(payment.provider, payment.storeId);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);

  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not resync with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId, { storeId: payment.storeId, accountId: payment.courierAccountId ?? accountId });
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_RESYNCED',
    entityType: 'CourierPayment',
    entityId: imported.id,
    entityRef: `${payment.provider}/${payment.paymentId}`,
    afterData: {
      matched: imported.matched,
      unmatched: imported.unmatched,
      totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    },
  });
  return {
    id: imported.id,
    matched: imported.matched,
    unmatched: imported.unmatched,
    totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    matchedOrders: imported.matchedOrders,
    unmatchedRows: imported.unmatchedRows,
  };
}

/**
 * Provider plumbing for the settlement sync (spec 12.2–12.3).
 *
 * The service never talks to a courier directly: it resolves the configured
 * account, asks the adapter for a payment snapshot, and stores the result. A
 * provider without a payment API is reported as such instead of silently
 * importing nothing.
 */