import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { outstandingAfterCollections } from '@/features/financials/domain/order-financials';
import { dec, formatMoneyInteger, lineAmount, sum } from '@/lib/money';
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

/*
 * Courier booking attempts (durable concurrency + reconciliation).
 *
 * Every submission path — single, selected bulk, and status-wide bulk —
 * claims a CourierBookingAttempt row BEFORE any network call. The claim
 * runs inside a short transaction that locks the order row, so two requests
 * racing the same order serialize on it: the second sees the first's
 * SUBMITTING attempt and stops instead of creating a duplicate parcel at
 * the provider. The external call then happens outside any transaction.
 *
 * Outcomes are settled per parcel:
 *   SUCCEEDED  provider returned a usable booking (consignment/tracking);
 *              the normalized result is stored so the local persist can be
 *              replayed without ever re-submitting.
 *   FAILED     the provider definitively did not create the parcel
 *              (validation, 4xx rejection, capability, credentials):
 *              a retry may claim a fresh attempt.
 *   UNKNOWN    the outcome cannot be proven either way (timeout/network,
 *              5xx, malformed or unmatchable response, duplicate response
 *              rows, success without booking identifiers): the attempt
 *              blocks further submissions until `reconcileCourierBooking`
 *              settles it by invoice lookup.
 */
class BookingAttemptAlreadySucceededError extends Error {
  readonly attemptId: string;
  readonly booking: import('@/integrations/courier/types').CourierBookingResult;
  constructor(attemptId: string, booking: import('@/integrations/courier/types').CourierBookingResult) {
    super('This order was already booked with the courier; the stored result is being recorded locally instead of booking again.');
    this.name = 'BookingAttemptAlreadySucceededError';
    this.attemptId = attemptId;
    this.booking = booking;
  }
}

const SUBMITTING_STALE_MS = 10 * 60 * 1000;

/** Maximum parcels per provider bulk request (Steadfast's documented limit). */
const PROVIDER_BULK_BATCH_SIZE = 500;

type BookingOutcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

/** Provider codes whose outcome is documented as definitive — never ambiguous. */
export const STEADFAST_AVAILABILITY_UNAVAILABLE_CODE = 'SERVICE_AVAILABILITY_UNAVAILABLE';
export const STEADFAST_SUSPENDED_CODE = 'SERVICE_TEMPORARILY_SUSPENDED';

/**
 * Classifies a thrown provider error. The transport marks network failures
 * (including its 15s timeout) `retryable` with no HTTP status — the request
 * may already have been processed, so those are UNKNOWN, never FAILED.
 * Definitive rejections (field validation, 4xx, capability/credential
 * problems detected before any parcel could be created) are FAILED.
 *
 * Two Steadfast codes are explicitly definitive despite looking "retryable":
 * SERVICE_AVAILABILITY_UNAVAILABLE means the provider could not check
 * availability and invites the exact same request again shortly — nothing
 * was created, so the same invoice/data is safe to resend without invoice
 * reconciliation. SERVICE_TEMPORARILY_SUSPENDED is a definitive rejection
 * for the destination. Both must be checked before the generic retryable
 * branch, which would otherwise strand them as UNKNOWN.
 */
function classifyCourierError(error: unknown): Exclude<BookingOutcome, 'SUCCEEDED'> {
  if (error instanceof CourierIntegrationError) {
    const code = error.code?.trim().toUpperCase();
    if (code === STEADFAST_AVAILABILITY_UNAVAILABLE_CODE || code === STEADFAST_SUSPENDED_CODE) return 'FAILED';
    if (code === 'THIS_INVOICE_ALREADY_EXISTS') {
      // The adapter reconciles by invoice before surfacing this; a retry
      // re-runs that reconciliation with the same immutable invoice, so it
      // can never create a second parcel. Definitive, not unknown.
      return 'FAILED';
    }
    if (error.code === 'COURIER_CAPABILITY_UNSUPPORTED') return 'FAILED';
    if (error.fieldErrors && Object.keys(error.fieldErrors).length > 0) return 'FAILED';
    if (error.retryable) return 'UNKNOWN';
    if (error.status === null) return 'FAILED';
    if (error.status >= 500) return 'UNKNOWN';
    if (error.status === 200) {
      // The provider answered successfully but the payload could not be
      // used (invoice mismatch, missing consignment id, …): a parcel may
      // exist. Reconcile by invoice before any retry.
      return 'UNKNOWN';
    }
    return 'FAILED';
  }
  // An unexpected throw mid-submission cannot prove the provider did not
  // process the request — treat it as ambiguous rather than retryable.
  return 'UNKNOWN';
}

function courierErrorReason(providerName: string, error: unknown): string {
  if (error instanceof CourierIntegrationError) return integrationDomainError(providerName, error).message;
  return error instanceof Error ? error.message : `${providerName} booking failed.`;
}

function bookingFromAttemptPayload(payload: unknown, expectedInvoice: string): import('@/integrations/courier/types').CourierBookingResult | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const candidate = payload as Partial<import('@/integrations/courier/types').CourierBookingResult>;
  if (candidate.invoice !== expectedInvoice) return null;
  if (!candidate.consignmentId && !candidate.trackingCode) return null;
  return candidate as import('@/integrations/courier/types').CourierBookingResult;
}

/**
 * Claims one booking attempt for an order under the order row's lock.
 * Throws BookingAttemptAlreadySucceededError when a previous attempt
 * already produced a provider booking that was never persisted locally
 * (crash between provider success and local write) — the caller replays
 * that stored result instead of submitting again.
 */
async function claimBookingAttempt(user: SessionUser, prepared: PreparedBooking): Promise<string> {
  return withTransaction(async (tx) => {
    await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Order" WHERE "id" = ${prepared.order.id} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: prepared.order.id },
      select: { status: true, consignment: { select: { id: true } } },
    });
    if (!order) throw new NotFoundError('Order');
    if (order.consignment) {
      throw new DomainError('This order already has a courier booking. Refresh its tracking instead of booking another parcel.', 'ALREADY_BOOKED');
    }
    if (order.status !== 'CONFIRMED') {
      const current = order.status.replaceAll('_', ' ').toLowerCase();
      throw new DomainError(`Must be Confirmed before courier booking (currently ${current}).`, 'ORDER_NOT_CONFIRMED');
    }
    const active = await tx.courierBookingAttempt.findFirst({
      where: { orderId: prepared.order.id, state: { in: ['SUBMITTING', 'UNKNOWN'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (active) {
      if (active.state === 'SUBMITTING' && active.createdAt.getTime() < Date.now() - SUBMITTING_STALE_MS) {
        // The submitting request died (restart/timeout) without settling:
        // its outcome is unknowable locally, so it becomes UNKNOWN and
        // blocks retries until reconciled — never a silent fresh booking.
        await tx.courierBookingAttempt.update({
          where: { id: active.id },
          data: { state: 'UNKNOWN', error: 'The booking request was interrupted before its outcome was recorded. Reconcile this attempt before booking again.' },
        });
        throw new DomainError('A previous booking attempt for this order was interrupted and its courier outcome is unknown. Reconcile it before booking again.', 'BOOKING_OUTCOME_UNKNOWN');
      }
      throw new DomainError(
        active.state === 'UNKNOWN'
          ? 'A previous courier booking attempt for this order has an unknown outcome. Reconcile it before booking again.'
          : 'A courier booking for this order is already in progress. Wait for it to finish instead of booking a duplicate parcel.',
        active.state === 'UNKNOWN' ? 'BOOKING_OUTCOME_UNKNOWN' : 'BOOKING_IN_PROGRESS',
      );
    }
    const succeeded = await tx.courierBookingAttempt.findFirst({
      where: { orderId: prepared.order.id, state: 'SUCCEEDED' },
      orderBy: { createdAt: 'desc' },
    });
    if (succeeded) {
      const booking = bookingFromAttemptPayload(succeeded.responsePayload, prepared.order.code);
      if (booking) throw new BookingAttemptAlreadySucceededError(succeeded.id, booking);
      throw new DomainError('A previous courier booking attempt succeeded but its stored result cannot be read. Reconcile it before booking again.', 'BOOKING_OUTCOME_UNKNOWN');
    }
    // No stored success to replay: a recent provider suspension for this
    // destination blocks a fresh claim until the cooldown passes (see
    // SERVICE_SUSPENSION_RETRY_COOLDOWN_MS).
    const suspended = await tx.courierBookingAttempt.findFirst({
      where: { orderId: prepared.order.id, state: 'FAILED' },
      orderBy: { createdAt: 'desc' },
    });
    if (
      suspended
      && attemptProviderCode(suspended.responsePayload) === STEADFAST_SUSPENDED_CODE
      && suspended.createdAt.getTime() > Date.now() - SERVICE_SUSPENSION_RETRY_COOLDOWN_MS
    ) {
      throw new DomainError(
        `This destination is temporarily suspended by the courier, so the parcel cannot be booked yet.${suspended.error ? ` (${suspended.error})` : ''} Wait for the suspension to lift, then book again with the same order — no new reference is needed.`,
        'SERVICE_TEMPORARILY_SUSPENDED',
      );
    }
    const attempt = await tx.courierBookingAttempt.create({
      data: {
        orderId: prepared.order.id,
        provider: prepared.resolved.provider.info.id,
        invoice: prepared.order.code,
        requestPayload: jsonInput(prepared.request),
        actorId: user.id,
      },
    });
    return attempt.id;
  });
}

/** Records the provider error code alongside the sanitized payload so settlement rules (e.g. suspension) can be audited and enforced later. */
function withProviderCode(payload: unknown, providerCode?: string | null): unknown {
  if (!providerCode) return payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    return { ...(payload as Record<string, unknown>), providerCode };
  }
  return { providerCode, detail: payload ?? null };
}

async function settleBookingAttempt(
  attemptId: string,
  state: BookingOutcome,
  options: {
    booking?: import('@/integrations/courier/types').CourierBookingResult;
    responsePayload?: unknown;
    error?: string | null;
    providerCode?: string | null;
  } = {},
): Promise<void> {
  const settledPayload = options.booking
    ? options.booking
    : options.responsePayload !== undefined
      ? withProviderCode(options.responsePayload, options.providerCode)
      : options.providerCode
        ? withProviderCode(null, options.providerCode)
        : undefined;
  await prisma.courierBookingAttempt.update({
    where: { id: attemptId },
    data: {
      state,
      consignmentId: options.booking?.consignmentId ?? undefined,
      trackingCode: options.booking?.trackingCode ?? undefined,
      responsePayload: settledPayload !== undefined ? jsonInput(settledPayload) : undefined,
      error: options.error ? options.error.slice(0, 1000) : null,
      completedAt: state === 'UNKNOWN' ? null : new Date(),
    },
  });
}

function attemptProviderCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const row = payload as Record<string, unknown>;
  const code = row.providerCode ?? row.code;
  return typeof code === 'string' && code.trim() ? code.trim().toUpperCase() : null;
}

/**
 * After a provider suspension (Steadfast SERVICE_TEMPORARILY_SUSPENDED) the
 * destination stays unbookable until the provider lifts it. Re-claiming
 * immediately would just burn another definitive rejection, so a fresh
 * suspension blocks new claims for a cooldown; the provider message recorded
 * on the attempt explains why to staff. The cooldown (not a permanent block)
 * lets booking resume by itself once the suspension has had time to clear —
 * the only outward signal of "lifted" is a booking the provider accepts.
 */
const SERVICE_SUSPENSION_RETRY_COOLDOWN_MS = 60 * 60 * 1000;

async function persistStoredAttemptBooking(
  user: SessionUser,
  prepared: PreparedBooking,
  booking: import('@/integrations/courier/types').CourierBookingResult,
): Promise<void> {
  await safelyPersistBooking(user, prepared, booking);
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
): Promise<{ trackingCode: string | null; consignmentId: string | null; invoice: string; provider: string }> {
  const prepared = await prepareCourierBooking(user, input);
  let attemptId: string;
  try {
    attemptId = await claimBookingAttempt(user, prepared);
  } catch (error) {
    if (error instanceof BookingAttemptAlreadySucceededError) {
      await persistStoredAttemptBooking(user, prepared, error.booking);
      return {
        trackingCode: error.booking.trackingCode,
        consignmentId: error.booking.consignmentId ?? input.consignmentId ?? null,
        invoice: error.booking.invoice,
        provider: prepared.resolved.provider.info.id,
      };
    }
    throw error;
  }
  let result: import('@/integrations/courier/types').CourierBookingResult;
  try {
    result = await bookWithCourier(prepared.resolved.provider, prepared.resolved.credentials, prepared.request);
  } catch (error) {
    const outcome = classifyCourierError(error);
    const reason = courierErrorReason(prepared.resolved.provider.info.name, error);
    await settleBookingAttempt(attemptId, outcome, {
      error: reason,
      responsePayload: error instanceof CourierIntegrationError ? error.detail : undefined,
      providerCode: error instanceof CourierIntegrationError ? error.code : null,
    });
    if (outcome === 'UNKNOWN') {
      throw new DomainError(
        `${prepared.resolved.provider.info.name} did not confirm whether this parcel was created (${reason}). The attempt is marked for reconciliation — do not book again until it is checked by invoice.`,
        'BOOKING_OUTCOME_UNKNOWN',
      );
    }
    throw integrationDomainError(prepared.resolved.provider.info.name, error instanceof CourierIntegrationError ? error : new CourierIntegrationError(prepared.resolved.provider.info.id, reason));
  }
  if (!result.consignmentId && !result.trackingCode) {
    await settleBookingAttempt(attemptId, 'UNKNOWN', {
      booking: result,
      error: `${prepared.resolved.provider.info.name} accepted the request but returned no consignment ID or tracking code; reconcile by invoice before retrying.`,
    });
    throw new DomainError(
      `${prepared.resolved.provider.info.name} accepted the request but returned no consignment ID or tracking code. The attempt is marked for reconciliation — check the parcel by invoice before booking again.`,
      'BOOKING_OUTCOME_UNKNOWN',
    );
  }
  await settleBookingAttempt(attemptId, 'SUCCEEDED', { booking: result });
  try {
    await safelyPersistBooking(user, prepared, result);
  } catch {
    // The provider parcel exists and its full result is stored on the
    // attempt; the local write can be replayed without re-submitting.
    throw new DomainError('The courier booked the parcel but recording it locally needs attention. Reconcile this booking instead of booking again.', 'BOOKING_RECORDED_NEEDS_ATTENTION');
  }
  return {
    trackingCode: result.trackingCode,
    consignmentId: result.consignmentId ?? input.consignmentId ?? null,
    invoice: result.invoice,
    provider: prepared.resolved.provider.info.id,
  };
}

export type BulkBookingOutcome = {
  updated: Array<{ orderId: string; code: string }>;
  failed: Array<{ orderId: string; code: string; reason: string }>;
  /** Parcels whose provider outcome is unproven (timeout, ambiguous/missing/duplicate results, blocked by an unknown attempt). Never safe to auto-retry. */
  unknown: Array<{ orderId: string; code: string; reason: string }>;
};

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
   * set. Selected-order callers keep the established all-or-nothing default
   * for everything found BEFORE any parcel is submitted.
   */
  options: { requireBulk?: boolean; continueOnIneligible?: boolean } = {},
): Promise<BulkBookingOutcome> {
  requireCourierPermission(user);
  if (orderIds.length === 0) return { updated: [], failed: [], unknown: [] };
  // No command-level selection cap: provider bulk calls are batched at the
  // provider's per-request maximum (500) below, and every order keeps its own
  // durable attempt, so a large selection settles parcel by parcel.
  const updated: BulkBookingOutcome['updated'] = [];
  const failed: BulkBookingOutcome['failed'] = [];
  const unknown: BulkBookingOutcome['unknown'] = [];
  const prepared: PreparedBooking[] = [];

  for (const orderId of orderIds) {
    try {
      prepared.push(await prepareCourierBooking(user, {
        orderId,
        provider: providerId,
        consignmentId: consignmentIds?.[orderId],
      }, { demoConsignmentIdOptional: true }));
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Order is not eligible for courier booking.';
      // An order that already carries a consignment is a reconciliation case
      // (it must not be booked again), not an ordinary eligibility failure.
      if (error instanceof DomainError && error.code === 'ALREADY_BOOKED') {
        unknown.push({ orderId, code: orderId, reason });
      } else {
        failed.push({ orderId, code: orderId, reason });
      }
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

  type ExecGroup = {
    provider: ResolvedCourier['provider'];
    first: PreparedBooking;
    bulkCapable: boolean;
    items: PreparedBooking[];
  };
  const execGroups: ExecGroup[] = [];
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
    execGroups.push({ provider, first, bulkCapable, items: group });
  }

  /*
   * Claim phase: one durable attempt per order, all claimed BEFORE the first
   * external call. A claim replayed from a previously-succeeded attempt is
   * persisted locally without any provider call. Claim blocks (concurrent
   * submission, unknown prior outcome, already booked) are reported, and in
   * selected mode they abort the set before anything is submitted — claimed
   * attempts are then definitively failed so they can be claimed afresh.
   */
  const claimedAttemptByOrder = new Map<string, string>();
  let claimBlockedCount = 0;
  for (const group of execGroups) {
    for (const item of group.items) {
      try {
        const attemptId = await claimBookingAttempt(user, item);
        claimedAttemptByOrder.set(item.order.id, attemptId);
      } catch (error) {
        claimBlockedCount += 1;
        if (error instanceof BookingAttemptAlreadySucceededError) {
          try {
            await persistStoredAttemptBooking(user, item, error.booking);
            updated.push({ orderId: item.order.id, code: item.order.code });
          } catch {
            unknown.push({ orderId: item.order.id, code: item.order.code, reason: 'This parcel was already booked with the courier, but recording it locally needs attention. Reconcile it instead of booking again.' });
          }
          continue;
        }
        const reason = error instanceof Error ? error.message : 'This order cannot be booked right now.';
        if (error instanceof DomainError && (error.code === 'ORDER_NOT_CONFIRMED' || error.code === STEADFAST_SUSPENDED_CODE)) {
          // A provider suspension is a definitive, explained failure — the
          // parcel simply cannot be booked until the destination clears.
          failed.push({ orderId: item.order.id, code: item.order.code, reason });
        } else {
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
        }
      }
    }
  }
  if (claimBlockedCount > 0 && !options.continueOnIneligible) {
    for (const [orderId, attemptId] of claimedAttemptByOrder) {
      const item = prepared.find((entry) => entry.order.id === orderId);
      await settleBookingAttempt(attemptId, 'FAILED', {
        error: `Aborted before submission because another selected order could not be claimed (${item?.order.code ?? orderId}).`,
      });
    }
    throw new DomainError(
      `No new parcels were submitted: ${claimBlockedCount} of ${orderIds.length} selected orders already have a booking in progress or an outcome that needs reconciliation. Nothing was sent to the courier for this selection.`,
      'BULK_COURIER_INELIGIBLE',
    );
  }

  for (const group of execGroups) {
    const { provider, first } = group;
    const claimed = group.items.filter((item) => claimedAttemptByOrder.has(item.order.id));
    if (claimed.length === 0) continue;

    if (group.bulkCapable && (claimed.length > 1 || options.requireBulk)) {
      /*
       * Submit in batches of at most 500 (Steadfast's documented per-request
       * maximum). Attempts for every order were claimed up front, so batching
       * only splits provider calls: each parcel still settles independently,
       * and a failed batch request never touches other batches' outcomes.
       */
      const results: import('@/integrations/courier/types').CourierBulkBookingResult[] = [];
      const unmatched: PreparedBooking[] = [];
      for (let offset = 0; offset < claimed.length; offset += PROVIDER_BULK_BATCH_SIZE) {
        const batch = claimed.slice(offset, offset + PROVIDER_BULK_BATCH_SIZE);
        try {
          results.push(...await bulkBookWithCourier(provider, first.resolved.credentials, batch.map((item) => item.request)));
          unmatched.push(...batch);
        } catch (error) {
          // Overall request failure for this batch: a retryable/5xx/timeout
          // failure may still have created some parcels, so every submitted
          // order in the batch is UNKNOWN until reconciled by invoice; a
          // definitive rejection is FAILED.
          const outcome = classifyCourierError(error);
          const reason = courierErrorReason(provider.info.name, error);
          for (const item of batch) {
            await settleBookingAttempt(claimedAttemptByOrder.get(item.order.id)!, outcome, {
              error: reason,
              responsePayload: error instanceof CourierIntegrationError ? error.detail : undefined,
              providerCode: error instanceof CourierIntegrationError ? error.code : null,
            });
            (outcome === 'UNKNOWN' ? unknown : failed).push({ orderId: item.order.id, code: item.order.code, reason });
          }
        }
      }

      /*
       * Match provider results back to orders by invoice identity, never by
       * assumed position: a provider that reorders its response must not have
       * a parcel attached to the wrong order. Missing or duplicate results
       * for an invoice are UNKNOWN (reconcile before retrying); results
       * naming unknown invoices are ignored.
       */
      const byInvoice = new Map<string, import('@/integrations/courier/types').CourierBulkBookingResult[]>();
      for (const result of results) {
        const key = result.booking?.invoice ?? result.invoice;
        if (key) byInvoice.set(key, [...(byInvoice.get(key) ?? []), result]);
      }
      for (const item of unmatched) {
        const attemptId = claimedAttemptByOrder.get(item.order.id)!;
        const matches = byInvoice.get(item.request.orderCode) ?? [];
        if (matches.length === 0) {
          const reason = `${provider.info.name} returned no result for invoice ${item.request.orderCode}; reconcile this parcel by invoice before retrying.`;
          await settleBookingAttempt(attemptId, 'UNKNOWN', { error: reason });
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        if (matches.length > 1) {
          const reason = `${provider.info.name} returned duplicate results for invoice ${item.request.orderCode}; reconcile this parcel by invoice before retrying.`;
          await settleBookingAttempt(attemptId, 'UNKNOWN', { error: reason, responsePayload: matches.map((match) => match.responsePayload) });
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        const result = matches[0]!;
        const outcome: BookingOutcome = result.outcome ?? (result.success && result.booking
          ? (result.booking.consignmentId || result.booking.trackingCode ? 'SUCCEEDED' : 'UNKNOWN')
          : 'FAILED');
        if (outcome === 'UNKNOWN') {
          const reason = result.message ?? `${provider.info.name} returned an ambiguous result for this parcel; reconcile it by invoice before retrying.`;
          await settleBookingAttempt(attemptId, 'UNKNOWN', { booking: result.booking, responsePayload: result.responsePayload, error: reason, providerCode: result.code });
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        if (outcome === 'FAILED' || !result.success || !result.booking) {
          const fieldSummary = result.fieldErrors
            ? Object.entries(result.fieldErrors).map(([field, messages]) => `${field}: ${messages.join(', ')}`).join('; ')
            : null;
          const reason = fieldSummary ?? result.message ?? `${provider.info.name} did not book this parcel.`;
          await settleBookingAttempt(attemptId, 'FAILED', { responsePayload: result.responsePayload, error: reason, providerCode: result.code });
          failed.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        if (!result.booking.consignmentId && !result.booking.trackingCode) {
          const reason = `${provider.info.name} reported success for this parcel but returned no consignment ID or tracking code; reconcile it by invoice before retrying.`;
          await settleBookingAttempt(attemptId, 'UNKNOWN', { booking: result.booking, error: reason });
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        await settleBookingAttempt(attemptId, 'SUCCEEDED', { booking: result.booking });
        try {
          await safelyPersistBooking(user, item, result.booking);
          updated.push({ orderId: item.order.id, code: item.order.code });
        } catch {
          unknown.push({ orderId: item.order.id, code: item.order.code, reason: 'The courier booked this parcel but recording it locally needs attention. Reconcile it instead of booking again.' });
        }
      }
      continue;
    }

    for (const item of claimed) {
      const attemptId = claimedAttemptByOrder.get(item.order.id)!;
      try {
        const result = await bookWithCourier(provider, item.resolved.credentials, item.request);
        if (!result.consignmentId && !result.trackingCode) {
          const reason = `${provider.info.name} accepted the request but returned no consignment ID or tracking code; reconcile it by invoice before retrying.`;
          await settleBookingAttempt(attemptId, 'UNKNOWN', { booking: result, error: reason });
          unknown.push({ orderId: item.order.id, code: item.order.code, reason });
          continue;
        }
        await settleBookingAttempt(attemptId, 'SUCCEEDED', { booking: result });
        try {
          await safelyPersistBooking(user, item, result);
          updated.push({ orderId: item.order.id, code: item.order.code });
        } catch {
          unknown.push({ orderId: item.order.id, code: item.order.code, reason: 'The courier booked this parcel but recording it locally needs attention. Reconcile it instead of booking again.' });
        }
      } catch (error) {
        const outcome = classifyCourierError(error);
        const reason = courierErrorReason(provider.info.name, error);
        await settleBookingAttempt(attemptId, outcome, {
          error: reason,
          responsePayload: error instanceof CourierIntegrationError ? error.detail : undefined,
          providerCode: error instanceof CourierIntegrationError ? error.code : null,
        });
        (outcome === 'UNKNOWN' ? unknown : failed).push({ orderId: item.order.id, code: item.order.code, reason });
      }
    }
  }
  return { updated, failed, unknown };
}

/**
 * Reconciles the latest booking attempt for an order without ever
 * submitting a new parcel:
 *  - a SUCCEEDED attempt's stored result is persisted locally (the crash
 *    window between provider success and local write);
 *  - an UNKNOWN attempt is settled through the provider's invoice lookup
 *    where the adapter offers one: a found parcel is persisted, a
 *    definitive not-found releases the order for a fresh booking, and
 *    anything else leaves the attempt UNKNOWN (still blocking retries).
 */
export async function reconcileCourierBooking(
  user: SessionUser,
  orderId: string,
): Promise<{ outcome: 'BOOKED' | 'NOT_FOUND' | 'UNKNOWN'; reason: string; trackingCode?: string | null; consignmentId?: string | null }> {
  requireCourierPermission(user);
  const order = await loadBookingOrder(orderId);
  if (!order) throw new NotFoundError('Order');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  requireResourceStorePermission(user, order.storeId, 'courier.booking.create');

  if (order.consignment) {
    return order.status === 'READY_TO_DISPATCH'
      ? { outcome: 'BOOKED', reason: 'This order is booked and Ready to Dispatch.', trackingCode: null, consignmentId: null }
      : { outcome: 'UNKNOWN', reason: 'This order has a courier consignment but is not Ready to Dispatch; the booking needs manual attention.' };
  }

  const attempt = await prisma.courierBookingAttempt.findFirst({
    where: { orderId, state: { in: ['SUCCEEDED', 'UNKNOWN'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (!attempt) {
    return { outcome: 'NOT_FOUND', reason: 'No unresolved booking attempt exists for this order; it can be booked normally.' };
  }

  const prepared = await prepareCourierBooking(user, { orderId, provider: attempt.provider }).catch(() => null);

  if (attempt.state === 'SUCCEEDED') {
    const booking = bookingFromAttemptPayload(attempt.responsePayload, order.code);
    if (!booking || !prepared) {
      return { outcome: 'UNKNOWN', reason: 'A previous attempt succeeded but its stored result cannot be replayed automatically.' };
    }
    await persistStoredAttemptBooking(user, prepared, booking);
    return { outcome: 'BOOKED', reason: 'The stored courier booking was recorded locally.', trackingCode: booking.trackingCode, consignmentId: booking.consignmentId };
  }

  // UNKNOWN: ask the provider what happened to this invoice, if it can answer.
  const resolved = prepared?.resolved ?? (await resolveSpecific(attempt.provider, order.storeId).catch(() => null));
  const lookup = (resolved?.provider as unknown as { statusByInvoice?: (credentials: ResolvedCourier['credentials'], invoice: string) => Promise<unknown> } | undefined)?.statusByInvoice;
  if (!resolved || typeof lookup !== 'function' || !prepared) {
    return { outcome: 'UNKNOWN', reason: 'The courier offers no invoice lookup for this attempt; check with the courier before booking again.' };
  }
  let existing: unknown;
  try {
    existing = await lookup.call(resolved.provider, resolved.credentials, attempt.invoice);
  } catch (error) {
    if (error instanceof CourierIntegrationError && error.status === 404) {
      await settleBookingAttempt(attempt.id, 'FAILED', { error: 'Invoice lookup found no parcel at the courier; the order can be booked again.' });
      return { outcome: 'NOT_FOUND', reason: 'The courier has no parcel for this invoice; the order can be booked again.' };
    }
    return { outcome: 'UNKNOWN', reason: `Invoice lookup did not settle the outcome (${courierErrorReason(resolved.provider.info.name, error)}).` };
  }

  let booking: import('@/integrations/courier/types').CourierBookingResult | null = null;
  try {
    if (resolved.provider.info.id === 'steadfast') {
      const { parseBooking } = await import('@/integrations/courier/steadfast-booking');
      booking = parseBooking(existing as never, prepared.request, existing);
    }
  } catch {
    booking = null;
  }
  if (!booking) {
    // No usable parcel in the lookup response: the provider definitively
    // has nothing for this invoice, so a fresh booking is safe.
    await settleBookingAttempt(attempt.id, 'FAILED', { error: 'Invoice lookup found no parcel at the courier; the order can be booked again.' });
    return { outcome: 'NOT_FOUND', reason: 'The courier has no parcel for this invoice; the order can be booked again.' };
  }
  await settleBookingAttempt(attempt.id, 'SUCCEEDED', { booking });
  await persistStoredAttemptBooking(user, prepared, booking);
  return { outcome: 'BOOKED', reason: 'The courier parcel was found by invoice and recorded locally.', trackingCode: booking.trackingCode, consignmentId: booking.consignmentId };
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
      // Existing customer email, when the order is linked to a customer record;
      // adapters omit the field entirely when it is absent.
      customer: { select: { email: true } },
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
        // Historical snapshots: unitPrice/lineTotal are the money values the
        // courier item description prints — never current catalogue prices.
        select: { productTitle: true, variantLabel: true, sku: true, quantity: true, status: true, unitPrice: true, lineTotal: true, lineDiscount: true },
      },
      consignment: { select: { id: true, cancelledAt: true } },
      version: true,
    },
  });
}

/**
 * The booking note sent to the courier: one BRACKETED SKU entry PER UNIT
 * (a ×3 line contributes `[SKU]` three times, space-joined, line order
 * preserved — never `SKU × 3` shorthand) prepended to the order's own note.
 * Lines arrive already restricted to active, non-cancelled lines by
 * `loadBookingOrder`. With no lines or no SKUs the existing note is returned
 * unchanged; with no existing note the SKU list alone is the note. Never
 * truncates — length is validated by the caller against the provider limit
 * on this fully formatted note (brackets included) before any network call.
 */
export function courierBookingNoteWithSkus(
  lines: Array<{ sku: string; quantity: number }>,
  existingNote: string | null | undefined,
): string | null {
  const base = existingNote?.trim() ? existingNote.trim() : null;
  const skuList = lines.flatMap((line) => {
    const sku = line.sku.trim();
    if (!sku) return [];
    const units = Math.max(0, Math.floor(line.quantity) || 0);
    return Array.from({ length: units }, () => `[${sku}]`);
  });
  if (skuList.length === 0) return base;
  const prefix = skuList.join(' ');
  return base ? `${prefix} ${base}` : prefix;
}

/**
 * Provider booking-note length limits enforced pre-flight on the COMPLETE
 * generated note. Providers not listed fall back to the persisted
 * courier-note column limit, so a generated note can never overflow storage
 * either. Over-limit notes are rejected with a clear error — never truncated.
 */
const BOOKING_NOTE_LIMITS: Record<string, number> = { steadfast: 480 };
const BOOKING_NOTE_FALLBACK_LIMIT = 500;

/** Whole-integer taka with the symbol suffixed, as courier descriptions print it: `1,200৳`. */
function wholeTaka(value: Parameters<typeof formatMoneyInteger>[0]): string {
  const formatted = formatMoneyInteger(value);
  const symbol = formatted.indexOf('৳');
  return symbol >= 0 ? `${formatted.slice(0, symbol)}${formatted.slice(symbol + 1)}৳` : formatted;
}

/**
 * One courier item-description entry: SKU + saved unit price × quantity.
 * The extended amount is the line's stored `lineTotal` snapshot, which is
 * `(unitPrice × quantity) − lineDiscount` (see pricing.ts). When the line
 * carries a discount the entry spells the subtraction out so the printed
 * equation is always mathematically truthful — `SKU 1,200৳ × 2 = 2,400৳`
 * with no discount, `SKU 1,200৳ × 2 = 2,400৳ - 200৳ = 2,200৳` with one.
 * A blank SKU prints the `—` placeholder rather than inventing a title.
 */
function itemDescriptionEntry(line: BookingOrder['lines'][number]): string {
  const sku = line.sku.trim() || '—';
  const gross = lineAmount(line.quantity, line.unitPrice);
  const extended = dec(line.lineTotal);
  const discount = gross.minus(extended);
  const head = `${sku} ${wholeTaka(line.unitPrice)} × ${line.quantity}`;
  return discount.greaterThan(0)
    ? `${head} = ${wholeTaka(gross)} - ${wholeTaka(discount)} = ${wholeTaka(extended)}`
    : `${head} = ${wholeTaka(extended)}`;
}

/**
 * The `item_description` sent to the courier: one
 * `SKU unit-price × qty = extended` entry per active line, comma-joined in
 * order-line sequence. Bounded to Steadfast's 255-character limit by the
 * same safe rule as before — whole entries only, then a residual
 * `+ N more items` suffix, then an item-count fallback — so an SKU or
 * amount is never cut in half and a valid booking never fails on format.
 */
export function descriptionForOrder(lines: BookingOrder['lines']): string {
  const parts = lines.map(itemDescriptionEntry);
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
  const baseNote = input.note?.trim() || order.courierNote || order.deliveryNote || null;
  const note = courierBookingNoteWithSkus(order.lines, baseNote);
  if (note) {
    const noteLimit = BOOKING_NOTE_LIMITS[provider.info.id] ?? BOOKING_NOTE_FALLBACK_LIMIT;
    if (note.length > noteLimit) {
      throw new ValidationError(
        `The generated booking note (item SKUs plus the order note) is ${note.length} characters, which exceeds ${provider.info.name}'s permitted length of ${noteLimit}. Shorten the order note and try again — nothing was sent and nothing was truncated.`,
        { note: [`Exceeds the ${noteLimit}-character courier limit`] },
      );
    }
  }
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
      recipientEmail: order.customer?.email ?? null,
      itemDescription: descriptionForOrder(order.lines),
      totalLot,
      // No delivery type here: the adapter resolves its account-level default
      // setting (and its own safe fallback) so general booking logic carries
      // no provider-specific choice.
      exchange: order.isExchange,
      ...(provider.info.id === DEMO_PROVIDER_ID && consignmentId ? { consignmentId } : {}),
    },
  };
}

/**
 * The immutable invoice an existing parcel was booked under. The order code
 * is the booking invoice at booking time, but the code can later be renamed
 * (pre-dispatch) — reconciliation must keep using the ORIGINAL invoice,
 * pinned into consignment metadata at rename time, never the new code.
 */
export function consignmentBookingInvoice(metadata: unknown, fallback: string): string {
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const record = metadata as Record<string, unknown>;
    for (const key of ['bookingInvoice', 'invoice'] as const) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return fallback;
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
