import 'server-only';
import { prisma } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec } from '@/lib/money';
import type { SessionUser } from '@/lib/auth/session';
import { listCourierPaymentSummaries } from '@/integrations/courier/service';
import type { CourierPaymentSnapshot, CourierPaymentSummary } from '@/integrations/courier/types';
import { canonicalPaymentId, findPaymentBySnapshotId } from './payment-allocation';
import type { UnmatchedPaymentReference } from '../queries/payment-reconciliation';
import { paymentProviderFor, paymentIdIdentityKey, normalizedIdentifier } from './payment-sync-normalize';
import { validatePaymentSnapshot } from './payment-sync-snapshot';
import { applyProviderSnapshot, lockOrdersForPaymentSnapshots, lockExistingPaymentRowsForSnapshots, upsertPaymentFromProvider } from './payment-sync-settlement';
import { fetchCourierPayment as fetchPaymentFromAdapter } from '@/integrations/courier/service';
export type SyncPaymentsResult = {
  newCount: number;
  updatedCount: number;
  unmatchedCount: number;
  failed: Array<{ reference: string; reason: string }>;
  provider: string;
  /** False means one detail was missing/invalid and the entire sync wrote nothing. */
  applied: boolean;
};

/**
 * Fetches and validates every detail first, then commits the whole provider sync
 * as one transaction. A single failed/incomplete detail leaves every payment and
 * order exactly as it was before the run.
 */
export async function syncCourierPayments(user: SessionUser, providerId: string): Promise<SyncPaymentsResult> {
  providerId = providerId.trim().toLowerCase();
  const { provider, credentials, supportsPayments } = await paymentProviderFor(providerId);
  if (!supportsPayments) {
    throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  }
  if (!provider.isConfigured(credentials)) {
    throw new ValidationError(`${provider.info.name} is not configured yet. Add its credentials in courier settings.`);
  }

  let summaries: CourierPaymentSummary[];
  try {
    summaries = await listCourierPaymentSummaries(provider, credentials);
    if (!Array.isArray(summaries)) throw new Error('The courier returned an invalid payment list.');
  } catch (error) {
    throw new DomainError(
      `Could not reach ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was imported.`,
      'COURIER_UNAVAILABLE',
    );
  }

  const failed: SyncPaymentsResult['failed'] = [];
  const snapshots: CourierPaymentSnapshot[] = [];
  const seenIds = new Set<string>();
  for (const summary of summaries) {
    const requestedId = normalizedIdentifier(summary?.paymentId);
    if (!requestedId) {
      failed.push({ reference: '(missing payment ID)', reason: 'The courier payment list contains an item without a payment ID.' });
      continue;
    }
    const canonicalId = canonicalPaymentId(providerId, requestedId);
    const identityKey = paymentIdIdentityKey(providerId, canonicalId);
    if (seenIds.has(identityKey)) {
      failed.push({ reference: canonicalId, reason: 'The courier payment list contains a duplicate payment ID.' });
      continue;
    }
    seenIds.add(identityKey);
    try {
      const snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
      snapshots.push(validatePaymentSnapshot(providerId, snapshot, canonicalId));
    } catch (error) {
      failed.push({ reference: canonicalId, reason: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  if (failed.length > 0) {
    const result: SyncPaymentsResult = { newCount: 0, updatedCount: 0, unmatchedCount: 0, failed, provider: providerId, applied: false };
    await recordActivity(prisma, user, {
      module: 'payments',
      action: 'COURIER_PAYMENTS_SYNC_FAILED',
      entityType: 'CourierPayment',
      entityId: null,
      entityRef: providerId,
      afterData: { applied: false, failed: failed.length },
    });
    return result;
  }

  try {
    return await withTransaction(async (tx) => {
      // Lock every exact-match order in one globally sorted pass before locking
      // any payment row; this prevents cross-payment deadlocks during batch sync.
      const existingPaymentIds = await lockOrdersForPaymentSnapshots(tx, providerId, snapshots);
      await lockExistingPaymentRowsForSnapshots(tx, existingPaymentIds);
      let newCount = 0;
      let updatedCount = 0;
      let unmatchedCount = 0;
      for (const snapshot of snapshots) {
        const imported = await applyProviderSnapshot(tx, user, providerId, snapshot, true);
        if (imported.created) newCount += 1;
        else updatedCount += 1;
        unmatchedCount += imported.unmatched;
      }
      await recordActivity(tx, user, {
        module: 'payments',
        action: 'COURIER_PAYMENTS_SYNCED',
        entityType: 'CourierPayment',
        entityId: null,
        entityRef: providerId,
        afterData: { new: newCount, updated: updatedCount, unmatched: unmatchedCount, failed: 0, applied: true },
      });
      return { newCount, updatedCount, unmatchedCount, failed: [], provider: providerId, applied: true };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('The courier payment sync conflicted with another active order association. Nothing was changed.');
    }
    throw error;
  }
}

/**
 * Add a payment by courier ID. Complete API details are applied atomically; if an
 * initial lookup fails, a new unverified shell is retained for later verification.
 */
export async function importCourierPayment(
  user: SessionUser,
  input: { provider: string; paymentId: string },
): Promise<{ id: string; verified: boolean; message: string }> {
  const providerId = input.provider.trim().toLowerCase();
  const { provider, credentials, supportsPayments } = await paymentProviderFor(providerId);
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
    const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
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

  const existing = await findPaymentBySnapshotId(prisma, provider.info.id, requestedId);
  if (existing) {
    throw new ConflictError(`This payment already exists. The courier lookup failed, so its existing data was left unchanged${failure ? ` (${failure})` : ''}.`);
  }

  let payment: { id: string };
  try {
    payment = await withTransaction(async (tx) => {
      const duplicate = await findPaymentBySnapshotId(tx, provider.info.id, requestedId);
      if (duplicate) throw new ConflictError('This courier payment has already been recorded.');
      return tx.courierPayment.create({
        data: {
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
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  const { provider, credentials, supportsPayments } = await paymentProviderFor(payment.provider);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);
  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not verify with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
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
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  const { provider, credentials, supportsPayments } = await paymentProviderFor(payment.provider);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);

  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not resync with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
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