import 'server-only';
import type { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { dec, money } from '@/lib/money';

import type { CourierPaymentConsignment, CourierPaymentSnapshot } from '@/integrations/courier/types';
import { lockCourierPaymentRow, lockOrdersFinancialContext } from '@/features/financials/server';
import { courierCodCharge, courierNetReceived } from '@/features/financials/domain/courier-money';
import { isValidCourierConsignmentId } from '../queries/payment-summary';
import { findPaymentBySnapshotId, recomputePaymentTotals, refreshCourierPaymentMatchCounts } from './payment-allocation';
import type { UnmatchedPaymentReference } from '../queries/payment-reconciliation';
import { preferredPaymentId, toPaymentStatus } from './payment-sync-normalize';
import { matchConsignments, apiPaymentLevelCollectedTotal, apiPaymentLevelChargeTotal, validatePaymentSnapshot, type PaymentLevelFigure, type PaymentLevelSource } from './payment-sync-snapshot';
import type { SessionUser } from '@/lib/auth/session';
function toUnmatchedPaymentReference(consignment: CourierPaymentConsignment, reason: string): UnmatchedPaymentReference {
  // Unmatched consignments have no local order, so their COD charge is derived
  // from the courier's own collected amount and delivery charge — never read from
  // the provider's COD field, which the courier computes differently.
  const collectedAmount = consignment.collectedAmount === null ? null : money(dec(consignment.collectedAmount));
  const deliveryCharge = consignment.deliveryCharge === null ? null : money(dec(consignment.deliveryCharge));
  const codCharge = courierCodCharge(collectedAmount, deliveryCharge);
  const totalReceived = courierNetReceived(collectedAmount, deliveryCharge, codCharge);
  return {
    invoice: consignment.invoice,
    consignmentId: consignment.consignmentId,
    customerName: consignment.recipientName ?? null,
    customerPhone: consignment.recipientPhone ?? null,
    codAmount: consignment.codAmount ?? null,
    collectedAmount: collectedAmount === null ? null : collectedAmount.toFixed(2),
    deliveryCharge: deliveryCharge === null ? null : deliveryCharge.toFixed(2),
    codCharge: codCharge === null ? null : codCharge.toFixed(2),
    totalReceived: totalReceived === null ? null : totalReceived.toFixed(2),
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

/** Lock exact-match system orders (with their payment/accounting context) before the payment row to serialize association changes safely. */
export async function lockOrdersForPaymentSnapshots(
  tx: Tx,
  providerId: string,
  snapshots: CourierPaymentSnapshot[],
  storeId?: string | null,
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
    Promise.all(snapshots.map((snapshot) => findPaymentBySnapshotId(tx, providerId, snapshot.paymentId, storeId))),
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
  // orders in one stable order before taking any payment-row locks. The
  // financial-context form takes AccountingBatch → PaymentBatch → Order for
  // every candidate first, so the settlement refreshes during matching can
  // never wait on a batch lock held by a resync that is waiting for an order.
  await lockOrdersFinancialContext(tx, orderIds);
  return paymentIds;
}

export async function lockExistingPaymentRowsForSnapshots(tx: Tx, paymentIds: string[]): Promise<void> {
  for (const paymentId of [...paymentIds].sort()) {
    if (!(await lockCourierPaymentRow(tx, paymentId))) throw new NotFoundError('Courier payment');
  }
}

/** Writes a validated provider snapshot and its order reconciliation in one transaction. */
export async function applyProviderSnapshot(
  tx: Tx,
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  /** Store/account the payment belongs to; written on new rows. */
  scope: { storeId: string; accountId?: string | null },
  ordersAlreadyLocked = false,
): Promise<SnapshotApplyResult> {
  if (!ordersAlreadyLocked) await lockOrdersForPaymentSnapshots(tx, providerId, [snapshot], scope.storeId);
  const existing = await findPaymentBySnapshotId(tx, providerId, snapshot.paymentId, scope.storeId);
  // Courier payments are provider reconciliation records. They are not
  // accounting sources, so a resync can never rewrite an accounted period; the
  // orders' money facts live in OrderCollection/OrderCharge.
  if (existing && !(await lockCourierPaymentRow(tx, existing.id))) throw new NotFoundError('Courier payment');
  const paymentId = existing
    ? preferredPaymentId(providerId, existing.paymentId, snapshot.paymentId)
    : snapshot.paymentId;
  /*
   * Payment-level figures come from the courier's payment detail, not from the
   * orders this payment happens to match. Each one records where it came from so
   * the UI can label it, and a figure the response does not report at all keeps
   * the previously saved value instead of being wiped to zero by a thinner
   * response.
   */
  const previous = existing
    ? await tx.courierPayment.findUnique({
        where: { id: existing.id },
        select: {
          apiTotalCollected: true,
          deliveryCharge: true,
          codCharge: true,
          otherCharge: true,
          returnCharge: true,
          metadata: true,
        },
      })
    : null;
  const carryForward = (figure: PaymentLevelFigure, value: Prisma.Decimal | null | undefined): PaymentLevelFigure =>
    figure.amount === null && value !== null && value !== undefined
      ? { amount: money(value), source: 'CARRIED_FORWARD' }
      : figure;
  const collected = carryForward(apiPaymentLevelCollectedTotal(snapshot), previous?.apiTotalCollected);
  const delivery = carryForward(apiPaymentLevelChargeTotal(snapshot, 'deliveryCharge'), previous?.deliveryCharge);
  const cod = carryForward(apiPaymentLevelChargeTotal(snapshot, 'codCharge'), previous?.codCharge);
  const other = carryForward(apiPaymentLevelChargeTotal(snapshot, 'otherCharge'), previous?.otherCharge);
  const returns = carryForward(apiPaymentLevelChargeTotal(snapshot, 'returnCharge'), previous?.returnCharge);
  const apiTotalCollected = collected.amount;
  const apiTotalReceived = money(dec(snapshot.totalReceived ?? snapshot.amount));
  const effectiveTotalReceived = apiTotalReceived;
  const paymentLevelSources: Partial<Record<'collected' | 'received' | 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge', PaymentLevelSource>> = {
    collected: collected.source ?? undefined,
    // The adapter requires a documented payment-level total received.
    received: 'PAYMENT_API',
    deliveryCharge: delivery.source ?? undefined,
    codCharge: cod.source ?? undefined,
    otherCharge: other.source ?? undefined,
    returnCharge: returns.source ?? undefined,
  };
  const previousMetadata = previous?.metadata && typeof previous.metadata === 'object' && !Array.isArray(previous.metadata)
    ? (previous.metadata as Prisma.JsonObject)
    : null;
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
    deliveryCharge: delivery.amount,
    codCharge: cod.amount,
    otherCharge: other.amount,
    returnCharge: returns.amount,
    paidBills: snapshot.paidBills,
    dueBills: snapshot.dueBills ?? null,
    isVerified: true,
    verificationError: null,
    metadata: { ...(previousMetadata ?? {}), paymentLevelSources } as Prisma.InputJsonValue,
  };
  const paymentSelect = { id: true, provider: true, paymentId: true, paidAt: true, createdAt: true } as const;
  const payment = existing
    ? await tx.courierPayment.update({ where: { id: existing.id }, data, select: paymentSelect })
    : await tx.courierPayment.create({
        data: {
          ...(data as unknown as Prisma.CourierPaymentUncheckedCreateInput),
          storeId: scope.storeId,
          courierAccountId: scope.accountId ?? null,
          provider: providerId,
          paymentId,
          unallocatedAmount: effectiveTotalReceived,
        },
        select: paymentSelect,
      });

  const match = await matchConsignments(tx, user, {
    id: payment.id,
    provider: payment.provider,
    paymentId: payment.paymentId,
    paidAt: payment.paidAt,
    createdAt: payment.createdAt,
    storeId: scope.storeId,
  }, snapshot.consignments);
  await refreshCourierPaymentMatchCounts(tx, payment.id, match.unmatched.length);
  await recomputePaymentTotals(tx, payment.id);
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
export async function upsertPaymentFromProvider(
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  expectedPaymentId: string,
  scope: { storeId: string; accountId?: string | null },
): Promise<SnapshotApplyResult> {
  const validated = validatePaymentSnapshot(providerId, snapshot, expectedPaymentId);
  try {
    return await withTransaction((tx) => applyProviderSnapshot(tx, user, providerId, validated, scope));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('The payment could not be resynced because this order is already linked to another courier payment. Nothing was changed.');
    }
    throw error;
  }
}
