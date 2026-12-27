import 'server-only';

import type { OrderStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { isValidPhone, normalizePhone } from '@/lib/validation/phone';
import { getProvider, hasCourierCapability, providerCredentials } from '@/integrations/courier';
import { checkCourierFraud } from '@/integrations/courier/service';
import { CourierIntegrationError } from '@/integrations/courier/types';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Phone delivery history for order entry: what Steadfast knows about a
 * number across all merchants, beside what BMS itself has recorded. The two
 * are always fetched and displayed separately — never merged, never sharing
 * a denominator. Informational only: nothing here blocks or alters an order.
 *
 * The Steadfast side uses the SELECTED STORE's Steadfast account (courier
 * accounts are store-scoped), resolved through the same
 * `providerCredentials()` policy as booking (stored encrypted credentials,
 * environment overrides second). See docs/integrations/steadfast-fraud-check.md.
 */

export type SteadfastHistorySection =
  | {
      state: 'ok';
      /** Whole percents of finished parcels; null when nothing has finished. */
      deliveryRatio: number | null;
      cancellationRatio: number | null;
      volumeBand: string | null;
      volumeRange: string | null;
      deliveredCount: number | null;
      cancelledCount: number | null;
      totalReports: number | null;
      fraudCategories: Array<{ code: string; count: number }> | null;
      doubtfulReports: boolean | null;
    }
  | { state: 'not-configured'; message: string }
  | { state: 'not-active'; message: string }
  | { state: 'rate-limited'; message: string }
  | { state: 'error'; message: string; retryable: boolean };

/**
 * BMS's own record for the number, from Order rows whose saved customer
 * phone (or alternate phone) is exactly this canonical number.
 *
 * Status grouping (OrderStatus):
 * - delivered: DELIVERED, PARTIALLY_DELIVERED (partial counts as delivered,
 *   matching Steadfast's definition of a finished-as-delivered parcel);
 * - cancelled: CANCELLED;
 * - other terminal: RETURNED, EXCHANGED, DAMAGED, LOST, MIXED — finished,
 *   but neither delivered nor cancelled, so counted in neither ratio side;
 * - in progress: everything else (PENDING … DISPATCHED, the *_PROCESSING
 *   statuses, PARTIALLY_EXCHANGED) — not finished, excluded from the ratio.
 *
 * The ratio is delivered / (delivered + cancelled) × 100, and is null (not
 * 0) when the number has no delivered or cancelled orders yet.
 */
export type BmsPhoneHistory = {
  totalOrders: number;
  delivered: number;
  cancelled: number;
  inProgress: number;
  otherTerminal: number;
  deliveryRatioPct: number | null;
};

export type PhoneDeliveryHistory = {
  /** Canonical national number the history belongs to (01XXXXXXXXX). */
  phone: string;
  steadfast: SteadfastHistorySection;
  bms: BmsPhoneHistory;
};

const DELIVERED_STATUSES: ReadonlySet<OrderStatus> = new Set(['DELIVERED', 'PARTIALLY_DELIVERED']);
const OTHER_TERMINAL_STATUSES: ReadonlySet<OrderStatus> = new Set(['RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'MIXED']);

/** Exact-phone aggregate over BMS orders — one grouped query, no rows pulled into Node. */
export async function phoneDeliveryHistory(canonicalPhone: string): Promise<BmsPhoneHistory> {
  const rows = await prisma.order.groupBy({
    by: ['status'],
    where: { OR: [{ customerPhone: canonicalPhone }, { customerAltPhone: canonicalPhone }] },
    _count: { _all: true },
  });
  let totalOrders = 0;
  let delivered = 0;
  let cancelled = 0;
  let inProgress = 0;
  let otherTerminal = 0;
  for (const row of rows) {
    const count = row._count._all;
    totalOrders += count;
    if (DELIVERED_STATUSES.has(row.status)) delivered += count;
    else if (row.status === 'CANCELLED') cancelled += count;
    else if (OTHER_TERMINAL_STATUSES.has(row.status)) otherTerminal += count;
    else inProgress += count;
  }
  const finished = delivered + cancelled;
  return {
    totalOrders,
    delivered,
    cancelled,
    inProgress,
    otherTerminal,
    deliveryRatioPct: finished > 0 ? Math.round((delivered / finished) * 100) : null,
  };
}

/**
 * Resolve and call the selected store's Steadfast fraud check. Never throws
 * for provider/configuration problems — each becomes a typed section state
 * the UI can explain. Only invalid input (a programming error upstream)
 * throws.
 */
async function steadfastHistoryForStore(storeId: string, canonicalPhone: string): Promise<SteadfastHistorySection> {
  const account = await prisma.courierAccount.findUnique({
    where: { storeId_provider: { storeId, provider: 'steadfast' } },
  });
  const provider = getProvider('steadfast');

  let credentials: ReturnType<typeof providerCredentials>;
  try {
    credentials = providerCredentials(account, 'steadfast');
  } catch {
    // Stored credentials that cannot be read (e.g. saved unencrypted) are a
    // settings problem; surface it without any credential detail.
    return {
      state: 'error',
      message: "This store's Steadfast credentials need attention in Courier settings.",
      retryable: false,
    };
  }

  const environmentConfigured = provider.isConfigured(providerCredentials(null, 'steadfast'));
  if (!account && !environmentConfigured) {
    return { state: 'not-configured', message: 'Steadfast delivery-history checks are not set up for this store.' };
  }
  if (account && !account.isActive && !environmentConfigured) {
    return { state: 'not-active', message: 'The Steadfast account for this store is turned off.' };
  }
  if (!provider.isConfigured(credentials)) {
    return { state: 'not-configured', message: 'Steadfast delivery-history checks are not set up for this store.' };
  }
  if (!hasCourierCapability(provider, 'fraudCheck')) {
    return { state: 'not-configured', message: 'Steadfast delivery-history checks are not available.' };
  }

  try {
    const check = await checkCourierFraud(provider, credentials, canonicalPhone);
    // Project only the fields the UI shows — never the raw provider payload.
    return {
      state: 'ok',
      deliveryRatio: check.deliveryRatio,
      cancellationRatio: check.cancellationRatio,
      volumeBand: check.volumeBand,
      volumeRange: check.volumeRange,
      deliveredCount: check.deliveredCount,
      cancelledCount: check.cancelledCount,
      totalReports: check.totalReports,
      fraudCategories: check.fraudCategories ? check.fraudCategories.map(({ code, count }) => ({ code, count })) : null,
      doubtfulReports: check.doubtfulReports,
    };
  } catch (error) {
    if (error instanceof CourierIntegrationError && error.status === 429) {
      return { state: 'rate-limited', message: 'Steadfast checking limit reached for now. Try again later.' };
    }
    if (error instanceof CourierIntegrationError && (error.status === 401 || error.status === 403)) {
      return {
        state: 'error',
        message: "Steadfast rejected this store's credentials. Check Courier settings.",
        retryable: false,
      };
    }
    return {
      state: 'error',
      message: 'Could not check Steadfast delivery history right now.',
      retryable: error instanceof CourierIntegrationError ? error.retryable : true,
    };
  }
}

/**
 * Full phone history for order entry. `user` is the already-authorized
 * caller (the server action enforces orders.create on `storeId`); the
 * function itself only guarantees the phone is valid and canonical.
 */
export async function checkPhoneDeliveryHistory(
  user: SessionUser,
  input: { storeId: string; phone: string },
): Promise<PhoneDeliveryHistory> {
  void user; // authorization is enforced by the server action's store guard
  const canonical = normalizePhone(input.phone);
  if (!canonical || !isValidPhone(canonical)) {
    throw new ValidationError('Enter a valid Bangladeshi mobile number to check its delivery history.', {
      phone: ['Invalid phone number'],
    });
  }
  const [steadfast, bms] = await Promise.all([
    steadfastHistoryForStore(input.storeId, canonical),
    phoneDeliveryHistory(canonical),
  ]);
  return { phone: canonical, steadfast, bms };
}
