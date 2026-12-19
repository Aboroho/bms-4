import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, money, sum } from '@/lib/money';
import type { SessionUser } from '@/lib/auth/session';
import { getProvider, providerCredentials, providerSupportsPayments } from '@/integrations/courier';
import { fetchCourierPayment as fetchPaymentFromAdapter, listCourierPaymentSummaries } from '@/integrations/courier/service';
import type { CourierCredentials, CourierPaymentConsignment, CourierPaymentSnapshot, CourierPaymentSummary, CourierProvider } from '@/integrations/courier/types';
import { lockCourierPaymentRow, lockOrderRow, recalculateOrderFinancials, refreshCourierPaymentSummary } from '@/features/financials/application/workflows/recalculation';
import { isValidCourierConsignmentId } from '../queries/payment-summary';
import { canonicalPaymentId, findPaymentBySnapshotId, recomputePaymentTotals, refreshCourierPaymentMatchCounts } from './payment-allocation';
import { amountDueToCourier } from '../queries/payment-list';
import type { UnmatchedPaymentReference } from '../queries/payment-reconciliation';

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
async function paymentProviderFor(providerId: string): Promise<{
  provider: CourierProvider;
  credentials: CourierCredentials;
  supportsPayments: boolean;
}> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const account = await prisma.courierAccount.findUnique({ where: { provider: normalizedProviderId } });
  const provider = getProvider(normalizedProviderId);
  return {
    provider,
    credentials: providerCredentials(account, normalizedProviderId),
    supportsPayments: providerSupportsPayments(provider),
  };
}

/** Provider statuses normalised onto our payment statuses (spec 12.1). */
function toPaymentStatus(status: string): 'UNPAID' | 'UNVERIFIED' | 'PAID' | 'PARTIAL' | 'CANCELLED_PAYMENT' {
  const value = status.trim().toLowerCase();
  if (['paid', 'completed', 'complete', 'settled', 'success'].includes(value)) return 'PAID';
  if (['partial', 'partially_paid'].includes(value)) return 'PARTIAL';
  if (['cancelled', 'canceled', 'rejected'].includes(value)) return 'CANCELLED_PAYMENT';
  if (['processing', 'pending', 'unpaid', 'hold'].includes(value)) return 'UNPAID';
  return 'UNVERIFIED';
}

type UnmatchedConsignment = { consignment: CourierPaymentConsignment; reason: string };

type MatchOutcome = { matched: string[]; unmatched: UnmatchedConsignment[] };

/** Keep old numeric Steadfast rows interoperable without truncating new IDs. */
function paymentIdIdentityKey(providerId: string, value: string): string {
  const canonical = canonicalPaymentId(providerId, value);
  if (providerId === 'steadfast') {
    const match = /^(?:SFC[-_ ]?)(\d+)$/i.exec(canonical) ?? /^(\d+)$/.exec(canonical);
    if (match) return `steadfast:numeric:${match[1]}`;
  }
  // Other providers' IDs are opaque; preserve exact case after normalization.
  return `${providerId}:${canonical}`;
}

function preferredPaymentId(providerId: string, left: string, right: string): string {
  const candidates = [canonicalPaymentId(providerId, left), canonicalPaymentId(providerId, right)];
  if (providerId === 'steadfast') {
    return candidates.find((candidate) => /^SFC[-_ ]?[A-Za-z0-9][A-Za-z0-9._/-]*$/i.test(candidate)) ?? candidates[0]!;
  }
  return candidates[0]!;
}

function normalizedIdentifier(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function normalizedOptionalDate(value: unknown): string | null {
  const date = normalizedIdentifier(value);
  return date && Number.isFinite(new Date(date).getTime()) ? date : null;
}

function normalizedMoney(value: unknown, field: string, allowNull = true): string | null {
  if (value === null || value === undefined || value === '') {
    if (allowNull) return null;
    throw new DomainError(`Courier payment detail is incomplete: ${field} is missing. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} is not a valid amount. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const parsed = dec(text);
  if (parsed.lessThan(0)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} cannot be negative. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  return money(parsed).toFixed(2);
}

/** Invalid display-only COD amounts must not block an otherwise complete payment sync. */
function normalizedOptionalMoney(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    return normalizedMoney(value, 'consignment COD amount');
  } catch {
    return null;
  }
}

/** Validate the whole API response before opening a write transaction. */
function validatePaymentSnapshot(
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  expectedPaymentId: string,
): CourierPaymentSnapshot {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new DomainError('Courier payment detail is empty. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const paymentId = normalizedIdentifier(snapshot.paymentId);
  if (!paymentId || paymentIdIdentityKey(providerId, paymentId) !== paymentIdIdentityKey(providerId, expectedPaymentId)) {
    throw new DomainError('Courier returned a different payment ID than the one requested. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const canonicalId = preferredPaymentId(providerId, paymentId, expectedPaymentId);
  const status = normalizedIdentifier(snapshot.status);
  if (!status) throw new DomainError('Courier payment detail is missing its status. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  const statusLabel = normalizedIdentifier(snapshot.statusLabel);
  const createdAt = normalizedOptionalDate(snapshot.createdAt);
  const readyAt = normalizedOptionalDate(snapshot.readyAt);
  if (!Array.isArray(snapshot.consignments)) {
    throw new DomainError('Courier payment detail did not include its associated-order rows. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }

  const rows = snapshot.consignments.map((entry, index): CourierPaymentConsignment => {
    if (!entry || typeof entry !== 'object') {
      throw new DomainError(`Courier payment order row ${index + 1} is invalid. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const consignmentId = normalizedIdentifier(entry.consignmentId);
    const invoice = normalizedIdentifier(entry.invoice);
    const trackingCode = normalizedIdentifier(entry.trackingCode);
    if ([consignmentId, invoice, trackingCode].some((identifier) => identifier !== null && identifier.length > 80)) {
      throw new DomainError(`Courier payment order row ${index + 1} contains an identifier longer than 80 characters. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const reference = normalizedIdentifier(entry.reference) ?? invoice ?? consignmentId ?? trackingCode;
    if (!reference || reference.length > 80) {
      throw new DomainError(`Courier payment order row ${index + 1} has no usable reference. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const rawTotalLot = normalizedIdentifier(entry.totalLot);
    const parsedTotalLot = rawTotalLot === null ? null : Number(rawTotalLot);
    const totalLot = parsedTotalLot !== null && Number.isInteger(parsedTotalLot) && parsedTotalLot > 0 ? parsedTotalLot : null;
    return {
      consignmentId,
      reference,
      invoice,
      trackingCode,
      trackingLink: normalizedIdentifier(entry.trackingLink),
      recipientName: normalizedIdentifier(entry.recipientName),
      recipientPhone: normalizedIdentifier(entry.recipientPhone),
      recipientAddress: normalizedIdentifier(entry.recipientAddress),
      totalLot,
      codAmount: normalizedOptionalMoney(entry.codAmount),
      exchange: normalizedIdentifier(entry.exchange),
      status: normalizedIdentifier(entry.status),
      note: normalizedIdentifier(entry.note),
      createdAt: normalizedOptionalDate(entry.createdAt),
      updatedAt: normalizedOptionalDate(entry.updatedAt),
      collectedAmount: normalizedMoney(entry.collectedAmount, `order row ${index + 1} collected amount`),
      deliveryCharge: normalizedMoney(entry.deliveryCharge, `order row ${index + 1} courier delivery charge`),
      codCharge: normalizedMoney(entry.codCharge, `order row ${index + 1} COD charge`),
      otherCharge: normalizedMoney(entry.otherCharge, `order row ${index + 1} other charge`),
      returnCharge: normalizedMoney(entry.returnCharge, `order row ${index + 1} return charge`),
    };
  });
  const refs = new Set<string>();
  const consignmentIds = new Set<string>();
  for (const row of rows) {
    if (refs.has(row.reference)) {
      throw new DomainError(`Courier payment detail contains duplicate reference ${row.reference}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    refs.add(row.reference);
    if (isValidCourierConsignmentId(row.consignmentId)) {
      const key = row.consignmentId!.trim();
      if (consignmentIds.has(key)) {
        throw new DomainError(`Courier payment detail contains duplicate consignment ID ${row.consignmentId}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
      }
      consignmentIds.add(key);
    }
  }

  const rawCount = snapshot.totalOrderCount;
  const totalOrderCount = rawCount === null || rawCount === undefined ? rows.length : Number(rawCount);
  if (!Number.isInteger(totalOrderCount) || totalOrderCount !== rows.length) {
    throw new DomainError('Courier payment detail order count does not match the associated-order rows. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const amount = normalizedMoney(snapshot.totalReceived ?? snapshot.amount, 'total received', false)!;
  const totalCollected = normalizedMoney(snapshot.totalCollected, 'total collected');
  const total = normalizedMoney(snapshot.total, 'total');
  const paidAt = normalizedIdentifier(snapshot.paidAt);
  if (paidAt && !Number.isFinite(new Date(paidAt).getTime())) {
    throw new DomainError('Courier payment detail contains an invalid payment date. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const deliveryCharge = normalizedMoney(snapshot.deliveryCharge, 'batch courier delivery charge');
  const codCharge = normalizedMoney(snapshot.codCharge, 'COD charge');
  const otherCharge = normalizedMoney(snapshot.otherCharge, 'other courier charge');
  const returnCharge = normalizedMoney(snapshot.returnCharge, 'return charge');
  const validateCount = (value: number | null | undefined, field: string) => {
    if (value === null || value === undefined) return null;
    const count = Number(value);
    if (!Number.isInteger(count) || count < 0) {
      throw new DomainError(`Courier payment detail contains an invalid ${field}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    return count;
  };
  const dueBills = validateCount(snapshot.dueBills, 'due-bill count');
  const paidBills = validateCount(snapshot.paidBills, 'paid-bill count');

  return {
    ...snapshot,
    paymentId: canonicalId,
    status,
    statusLabel,
    createdAt,
    readyAt,
    amount,
    totalReceived: amount,
    totalCollected,
    total,
    totalOrderCount,
    dueBills,
    paidBills,
    deliveryCharge,
    codCharge,
    otherCharge,
    returnCharge,
    paidAt,
    consignments: rows,
  };
}

type ConsignmentMoneyField = 'collectedAmount' | 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge';

function consignmentMoneyTotal(
  consignments: CourierPaymentConsignment[],
  field: ConsignmentMoneyField,
): Prisma.Decimal | null {
  if (consignments.length === 0 || consignments.some((row) => row[field] === null)) return null;
  return money(sum(consignments.map((row) => dec(row[field]))));
}

function apiPaymentLevelCollectedTotal(snapshot: CourierPaymentSnapshot): Prisma.Decimal | null {
  return snapshot.totalCollected === null || snapshot.totalCollected === undefined
    ? consignmentMoneyTotal(snapshot.consignments, 'collectedAmount')
    : money(dec(snapshot.totalCollected));
}

function apiPaymentLevelChargeTotal(
  snapshot: CourierPaymentSnapshot,
  field: Exclude<ConsignmentMoneyField, 'collectedAmount'>,
): Prisma.Decimal | null {
  return snapshot[field] === null || snapshot[field] === undefined
    ? consignmentMoneyTotal(snapshot.consignments, field)
    : money(dec(snapshot[field]));
}

/**
 * Reconciles one complete API row set. Invoice, order code, tracking code, equal
 * amounts and other identifiers are never used for automatic association.
 */
async function matchConsignments(
  tx: Tx,
  user: SessionUser,
  payment: { id: string; provider: string },
  consignments: CourierPaymentConsignment[],
): Promise<MatchOutcome> {
  const matched: string[] = [];
  const unmatched: UnmatchedConsignment[] = [];
  const seenOrderIds = new Set<string>();
  const expectedOrderIds = new Set<string>();
  const consignmentIds = [...new Set(consignments
    .map((consignment) => isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null)
    .filter((consignmentId): consignmentId is string => consignmentId !== null))];
  const matchingOrders = consignmentIds.length === 0 ? [] : await tx.order.findMany({
    where: { consignment: { is: { provider: payment.provider, consignmentId: { in: consignmentIds } } } },
    select: {
      id: true,
      code: true,
      storeId: true,
      customerCollectable: true,
      amountPaid: true,
      channel: true,
      settlementStatus: true,
      consignment: { select: { consignmentId: true } },
    },
  });
  const ordersByConsignmentId = new Map<string, typeof matchingOrders>();
  for (const order of matchingOrders) {
    const consignmentId = order.consignment?.consignmentId;
    if (!consignmentId) continue;
    ordersByConsignmentId.set(consignmentId, [...(ordersByConsignmentId.get(consignmentId) ?? []), order]);
  }

  for (const consignment of consignments) {
    const reference = consignment.reference.trim();
    const consignmentId = isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null;
    if (!consignmentId) {
      unmatched.push({ consignment, reason: 'No valid courier consignment ID was reported; automatic matching was skipped.' });
      continue;
    }

    const orders = ordersByConsignmentId.get(consignmentId) ?? [];
    if (orders.length > 1) {
      throw new DomainError(`Courier consignment ID ${consignmentId} belongs to more than one order. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const order = orders[0];
    if (!order) {
      unmatched.push({ consignment, reason: 'No system order has this courier consignment ID.' });
      continue;
    }
    if (seenOrderIds.has(order.id)) {
      throw new DomainError(`The payment contains more than one consignment for order ${order.code}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    seenOrderIds.add(order.id);

    if (order.channel === 'IN_STORE' || order.settlementStatus === 'NOT_APPLICABLE') {
      unmatched.push({ consignment, reason: 'Order is not eligible for courier settlement.' });
      continue;
    }

    const active = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: {
        id: true,
        courierPaymentId: true,
        matchedBy: true,
        courierPayment: { select: { paymentId: true } },
        inStorePayment: { select: { reference: true } },
      },
    });
    if (active && active.courierPaymentId !== payment.id) {
      const owner = active.courierPayment?.paymentId ?? active.inStorePayment?.reference ?? 'another payment';
      unmatched.push({ consignment, reason: `Order is already associated with payment ${owner}.` });
      continue;
    }

    // If a previously matched consignment disappeared and later returns, revive
    // its original relationship and preserve its inclusion decision. Legacy
    // explicitly suppressed history remains suppressed unless migration revived it.
    const prior = active ? null : await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, courierPaymentId: payment.id, suppressAutomaticMatch: false },
      select: { id: true },
    });
    if (!active && !prior) {
      const suppressed = await tx.orderPaymentAssociation.findFirst({
        where: { orderId: order.id, courierPaymentId: payment.id, suppressAutomaticMatch: true },
        select: { id: true },
      });
      if (suppressed) {
        unmatched.push({ consignment, reason: 'This order was explicitly removed from the payment; automatic rematching remains suppressed.' });
        continue;
      }
    }

    // The reconciliation amount remains system-calculated. Store the provider's
    // normalized per-consignment collection separately from the order balance.
    const amount = amountDueToCourier(order.customerCollectable, order.amountPaid);
    const associationData = {
      activeOrderId: order.id,
      isActive: true,
      amount,
      courierCollectedAmount: consignment.collectedAmount === null ? null : dec(consignment.collectedAmount),
      matchedBy: 'AUTOMATIC',
      courierReference: reference,
      allocatedDelivery: consignment.deliveryCharge === null ? null : dec(consignment.deliveryCharge),
      allocatedCod: consignment.codCharge === null ? null : dec(consignment.codCharge),
      allocatedOther: consignment.otherCharge === null ? null : dec(consignment.otherCharge),
      allocatedReturn: consignment.returnCharge === null ? null : dec(consignment.returnCharge),
      suppressAutomaticMatch: false,
      actorId: user.id,
      actorName: user.name,
    };
    if (active) {
      await tx.orderPaymentAssociation.update({ where: { id: active.id }, data: associationData });
    } else if (prior) {
      await tx.orderPaymentAssociation.update({ where: { id: prior.id }, data: associationData });
    } else {
      await tx.orderPaymentAssociation.create({
        data: { ...associationData, orderId: order.id, courierPaymentId: payment.id },
      });
    }
    await syncOrderSettlement(tx, order.id);
    expectedOrderIds.add(order.id);
    matched.push(order.code);
  }

  // Every active association must still be backed by an exact current ID match.
  const activeAssociations = await tx.orderPaymentAssociation.findMany({
    where: { courierPaymentId: payment.id, isActive: true },
    select: { id: true, orderId: true },
  });
  for (const association of activeAssociations) {
    if (expectedOrderIds.has(association.orderId)) continue;
    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isActive: false,
        activeOrderId: null,
        replacedAt: new Date(),
        replacedReason: 'Removed by courier payment resync: no longer reported with an exact consignment ID.',
        actorId: null,
        actorName: 'System',
        suppressAutomaticMatch: false,
      },
    });
    await syncOrderSettlement(tx, association.orderId);
  }

  return { matched, unmatched };
}

/**
 * Derives settlement and courier-derived order fields from its exact active
 * payment association. Payment inclusion changes never detach this relationship
 * or alter the order's settlement and collected amounts.
 */
async function syncOrderSettlement(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { customerCollectable: true, amountPaid: true, channel: true, settlementStatus: true, collectedAmount: true },
  });
  const association = await tx.orderPaymentAssociation.findFirst({
    where: { orderId, isActive: true },
    select: {
      amount: true,
      courierCollectedAmount: true,
      courierPaymentId: true,
      allocatedDelivery: true,
      allocatedCod: true,
      allocatedOther: true,
      allocatedReturn: true,
    },
  });

  if (order.channel === 'IN_STORE') {
    await tx.order.update({
      where: { id: orderId },
      data: {
        collectedAmount: order.amountPaid ?? order.collectedAmount ?? dec(0),
        courierDeductionDelivery: null,
        courierDeductionCod: null,
        courierDeductionOther: null,
        courierDeductionReturn: null,
        version: { increment: 1 },
      },
    });
    await recalculateOrderFinancials(tx, orderId);
    return;
  }

  const advance = money(dec(order.amountPaid ?? 0));
  // Prefer the latest normalized per-consignment collection for the order
  // projection. If no collection value is available, retain the order-balance
  // fallback without presenting that estimate as courier-collected.
  const courierCollected = money(dec(association?.courierCollectedAmount ?? association?.amount ?? 0));
  const totalCollected = money(advance.plus(courierCollected));
  const collectable = money(dec(order.customerCollectable));
  // Exact consignment matching is the system's settlement event; do not infer
  // order settlement from the courier's API payment status or payment Accounting Status.
  const settlement = association?.courierPaymentId
    ? 'SETTLED'
    : totalCollected.greaterThanOrEqualTo(collectable)
      ? 'SETTLED'
      : totalCollected.greaterThan(0)
        ? 'IN_PAYMENT'
        : 'UNSETTLED';
  const courierDeductionOther = association?.allocatedOther ?? null;

  // Courier-reported fees are written only to courier deduction fields. The
  // customer-facing Order.deliveryCharge and customerCollectable stay unchanged.
  await tx.order.update({
    where: { id: orderId },
    data: {
      settlementStatus: settlement,
      collectedAmount: totalCollected,
      courierDeductionDelivery: association?.allocatedDelivery ?? null,
      courierDeductionCod: association?.allocatedCod ?? null,
      courierDeductionOther,
      courierDeductionReturn: association?.allocatedReturn ?? null,
      version: { increment: 1 },
    },
  });
  await recalculateOrderFinancials(tx, orderId);
}

function toUnmatchedPaymentReference(consignment: CourierPaymentConsignment, reason: string): UnmatchedPaymentReference {
  const totalReceived = consignment.collectedAmount === null
    || consignment.deliveryCharge === null
    || consignment.codCharge === null
    ? null
    : money(dec(consignment.collectedAmount).minus(consignment.deliveryCharge).minus(consignment.codCharge)).toFixed(2);
  return {
    invoice: consignment.invoice,
    consignmentId: consignment.consignmentId,
    customerName: consignment.recipientName ?? null,
    customerPhone: consignment.recipientPhone ?? null,
    codAmount: consignment.codAmount ?? null,
    collectedAmount: consignment.collectedAmount,
    deliveryCharge: consignment.deliveryCharge,
    codCharge: consignment.codCharge,
    totalReceived,
    reason,
  };
}

type SnapshotApplyResult = {
  id: string;
  created: boolean;
  unmatched: number;
  matched: number;
  matchedOrders: string[];
  unmatchedRows: UnmatchedPaymentReference[];
};

/** Lock exact-match system orders before the payment row to serialize association changes safely. */
async function lockOrdersForPaymentSnapshots(
  tx: Tx,
  providerId: string,
  snapshots: CourierPaymentSnapshot[],
): Promise<string[]> {
  const consignmentIds = [...new Set(snapshots.flatMap((snapshot) => snapshot.consignments)
    .map((consignment) => isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null)
    .filter((consignmentId): consignmentId is string => consignmentId !== null))];
  const [orders, existingPayments] = await Promise.all([
    consignmentIds.length === 0
      ? Promise.resolve([])
      : tx.order.findMany({
        where: { consignment: { is: { provider: providerId, consignmentId: { in: consignmentIds } } } },
        select: { id: true },
      }),
    Promise.all(snapshots.map((snapshot) => findPaymentBySnapshotId(tx, providerId, snapshot.paymentId))),
  ]);
  const paymentIds = [...new Set(existingPayments.filter((payment) => payment !== null).map((payment) => payment.id))].sort();
  const existingAssociations = paymentIds.length === 0
    ? []
    : await tx.orderPaymentAssociation.findMany({
      where: { courierPaymentId: { in: paymentIds }, isActive: true },
      select: { orderId: true },
    });
  const orderIds = [...new Set([
    ...orders.map((order) => order.id),
    ...existingAssociations.map((association) => association.orderId),
  ])].sort();
  // Matching a new snapshot may also remove associations that disappeared from
  // the provider response, so lock both exact-ID matches and currently-linked
  // orders in one stable order before taking any payment-row locks.
  for (const orderId of orderIds) await lockOrderRow(tx, orderId);
  return paymentIds;
}

async function lockExistingPaymentRowsForSnapshots(tx: Tx, paymentIds: string[]): Promise<void> {
  for (const paymentId of [...paymentIds].sort()) {
    if (!(await lockCourierPaymentRow(tx, paymentId))) throw new NotFoundError('Courier payment');
  }
}

/** Writes a validated provider snapshot and its order reconciliation in one transaction. */
async function applyProviderSnapshot(
  tx: Tx,
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  ordersAlreadyLocked = false,
): Promise<SnapshotApplyResult> {
  if (!ordersAlreadyLocked) await lockOrdersForPaymentSnapshots(tx, providerId, [snapshot]);
  const existing = await findPaymentBySnapshotId(tx, providerId, snapshot.paymentId);
  if (existing) {
    const accountingStatus = await lockCourierPaymentRow(tx, existing.id);
    if (!accountingStatus) throw new NotFoundError('Courier payment');
    if (accountingStatus === 'ACCOUNTED') {
      throw new DomainError('This courier payment is Accounted and locked. Resync would change historical financial data.', 'ACCOUNTED_RECORD_LOCKED');
    }
  }
  const paymentId = existing
    ? preferredPaymentId(providerId, existing.paymentId, snapshot.paymentId)
    : snapshot.paymentId;
  const apiTotalCollected = apiPaymentLevelCollectedTotal(snapshot);
  const apiTotalReceived = money(dec(snapshot.totalReceived ?? snapshot.amount));
  const effectiveTotalReceived = apiTotalReceived;
  const data: Prisma.CourierPaymentUpdateInput = {
    paymentId,
    status: toPaymentStatus(snapshot.status),
    apiStatus: snapshot.status,
    apiStatusLabel: snapshot.statusLabel ?? null,
    apiCreatedAt: snapshot.createdAt ? new Date(snapshot.createdAt) : null,
    apiReadyAt: snapshot.readyAt ? new Date(snapshot.readyAt) : null,
    method: snapshot.method ?? null,
    paidAt: snapshot.paidAt ? new Date(snapshot.paidAt) : null,
    amount: effectiveTotalReceived,
    apiTotalCollected,
    apiTotalReceived,
    totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    deliveryCharge: apiPaymentLevelChargeTotal(snapshot, 'deliveryCharge'),
    codCharge: apiPaymentLevelChargeTotal(snapshot, 'codCharge'),
    otherCharge: apiPaymentLevelChargeTotal(snapshot, 'otherCharge'),
    returnCharge: apiPaymentLevelChargeTotal(snapshot, 'returnCharge'),
    paidBills: snapshot.paidBills,
    dueBills: snapshot.dueBills ?? null,
    isVerified: true,
    verificationError: null,
  };
  const payment = existing
    ? await tx.courierPayment.update({ where: { id: existing.id }, data, select: { id: true } })
    : await tx.courierPayment.create({
        data: {
          ...(data as Prisma.CourierPaymentCreateInput),
          provider: providerId,
          paymentId,
          unallocatedAmount: effectiveTotalReceived,
        },
        select: { id: true },
      });

  const match = await matchConsignments(tx, user, { id: payment.id, provider: providerId }, snapshot.consignments);
  await refreshCourierPaymentMatchCounts(tx, payment.id, match.unmatched.length);
  await recomputePaymentTotals(tx, payment.id);
  await refreshCourierPaymentSummary(tx, payment.id);
  const unmatchedRows = match.unmatched.map(({ consignment, reason }) => toUnmatchedPaymentReference(consignment, reason));
  await tx.courierPayment.update({
    where: { id: payment.id },
    data: { unmatchedRows: unmatchedRows as Prisma.InputJsonValue },
  });
  return {
    id: payment.id,
    created: !existing,
    unmatched: match.unmatched.length,
    matched: match.matched.length,
    matchedOrders: match.matched,
    unmatchedRows,
  };
}

/** Persists one provider snapshot, creating or updating by provider + payment id. */
async function upsertPaymentFromProvider(
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  expectedPaymentId: string,
): Promise<SnapshotApplyResult> {
  const validated = validatePaymentSnapshot(providerId, snapshot, expectedPaymentId);
  try {
    return await withTransaction((tx) => applyProviderSnapshot(tx, user, providerId, validated));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('The payment could not be resynced because this order is already linked to another courier payment. Nothing was changed.');
    }
    throw error;
  }
}
