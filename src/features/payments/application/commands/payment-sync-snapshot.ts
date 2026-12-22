import 'server-only';
import type { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';

import type { CourierPaymentConsignment, CourierPaymentSnapshot } from '@/integrations/courier/types';
import {
  clearCourierPaymentFinancials,
  recalculateOrderFinancials,
  syncCourierConsignmentFinancials,
} from '@/features/financials/server';
import { outstandingAfterCollections } from '@/features/financials/domain/order-financials';
import { courierCollectedAmount, isCancelledProviderStatus } from '@/features/financials/domain/courier-money';
import { isValidCourierConsignmentId } from '../queries/payment-summary';
import { paymentIdIdentityKey, preferredPaymentId, normalizedIdentifier, normalizedOptionalDate, normalizedMoney, normalizedOptionalMoney, type UnmatchedConsignment, type MatchOutcome } from './payment-sync-normalize';
import type { SessionUser } from '@/lib/auth/session';
export function validatePaymentSnapshot(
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

export type ConsignmentMoneyField = 'collectedAmount' | 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge';

export function consignmentMoneyTotal(
  consignments: CourierPaymentConsignment[],
  field: ConsignmentMoneyField,
): Prisma.Decimal | null {
  if (consignments.length === 0 || consignments.some((row) => row[field] === null)) return null;
  return money(sum(consignments.map((row) => dec(row[field]))));
}

/**
 * Where a payment-level figure came from.
 *
 * `PAYMENT_API` is the courier's own payment-level field. `CONSIGNMENT_ROWS` is
 * the documented fallback for providers that omit that field: the sum of *every*
 * consignment row in the same response (matched, unmatched and removed alike).
 * It is never a sum of matched orders.
 *
 * `CARRIED_FORWARD` means this response did not report the figure at all, so the
 * last value the courier did report is kept rather than overwritten with zero.
 */
export type PaymentLevelSource = 'PAYMENT_API' | 'CONSIGNMENT_ROWS' | 'CARRIED_FORWARD';

export type PaymentLevelFigure = { amount: Prisma.Decimal | null; source: PaymentLevelSource | null };

function paymentLevelFigure(present: boolean, paymentValue: Prisma.Decimal | null, rowValue: Prisma.Decimal | null): PaymentLevelFigure {
  if (present && paymentValue !== null) return { amount: paymentValue, source: 'PAYMENT_API' };
  if (rowValue !== null) return { amount: rowValue, source: 'CONSIGNMENT_ROWS' };
  return { amount: null, source: null };
}

/** Payment-level collected: the courier's field, else every consignment row's collection. */
export function apiPaymentLevelCollectedTotal(snapshot: CourierPaymentSnapshot): PaymentLevelFigure {
  const present = snapshot.totalCollected !== null && snapshot.totalCollected !== undefined;
  return paymentLevelFigure(
    present,
    present ? money(dec(snapshot.totalCollected)) : null,
    consignmentMoneyTotal(snapshot.consignments, 'collectedAmount'),
  );
}

/** Payment-level fee: the courier's field, else the complete consignment-row sum. */
export function apiPaymentLevelChargeTotal(
  snapshot: CourierPaymentSnapshot,
  field: Exclude<ConsignmentMoneyField, 'collectedAmount'>,
): PaymentLevelFigure {
  const present = snapshot[field] !== null && snapshot[field] !== undefined;
  return paymentLevelFigure(
    present,
    present ? money(dec(snapshot[field])) : null,
    consignmentMoneyTotal(snapshot.consignments, field),
  );
}

/**
 * Reconciles one complete API row set. Invoice, order code, tracking code, equal
 * amounts and other identifiers are never used for automatic association.
 */
export async function matchConsignments(
  tx: Tx,
  user: SessionUser,
  payment: { id: string; provider: string; paymentId: string; paidAt: Date | null; createdAt: Date; storeId?: string | null },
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
    // Same-store association validation: a payment never links an order from
    // another store, even when a consignment ID collides across providers.
    where: {
      ...(payment.storeId ? { storeId: payment.storeId } : {}),
      consignment: { is: { provider: payment.provider, consignmentId: { in: consignmentIds } } },
    },
    select: {
      id: true,
      code: true,
      storeId: true,
      channel: true,
      settlementStatus: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true, source: true } },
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
      },
    });
    if (active && active.courierPaymentId !== payment.id) {
      const owner = active.courierPayment?.paymentId ?? 'another payment';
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

    /*
     * The association keeps only the matched order balance used for
     * reconciliation. The courier's own money facts are written to
     * OrderCollection / OrderCharge keyed by this provider payment and
     * consignment, so a resync upserts instead of accumulating.
     *
     * The balance is what the courier was asked to collect: money already
     * collected by the courier itself is excluded, otherwise every resync would
     * subtract its own previous collection and collapse this figure to zero.
     */
    const amount = outstandingAfterCollections(
      order.collectable?.amount ?? null,
      sum(order.collections.filter((collection) => collection.source !== 'COURIER').map((collection) => collection.amount)),
    );
    const associationData = {
      activeOrderId: order.id,
      isActive: true,
      amount,
      matchedBy: 'AUTOMATIC',
      courierReference: reference,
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
    /*
     * The courier's own money for this consignment:
     *  - collected comes from the consignment's `cod_amount` (the amount the
     *    courier says it collected), never from the booking COD, the order's
     *    collectable amount, pre-collected money or the payment-batch aggregate.
     *  - a cancelled consignment collected nothing and is stored as zero.
     *  - the COD charge is derived from the collected amount and the delivery
     *    charge; it is never read from the provider's own COD field.
     */
    await syncCourierConsignmentFinancials(tx, order.id, {
      providerId: payment.provider,
      paymentId: payment.paymentId,
      consignmentId,
      collectedAmount: courierCollectedAmount({
        providerStatus: consignment.status,
        codAmount: consignment.codAmount,
      }),
      deliveryCharge: consignment.deliveryCharge,
      otherCharge: consignment.otherCharge,
      returnCharge: consignment.returnCharge,
      providerStatus: consignment.status,
      cancelled: isCancelledProviderStatus(consignment.status),
      raw: consignment.responsePayload === null || consignment.responsePayload === undefined
        ? undefined
        : (consignment.responsePayload as Prisma.InputJsonValue),
      paidAt: payment.paidAt ?? payment.createdAt,
      actor: user,
    });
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
    await clearCourierPaymentFinancials(tx, association.orderId, payment.provider, payment.paymentId);
    await syncOrderSettlement(tx, association.orderId);
  }

  return { matched, unmatched };
}

/**
 * Settlement is derived from the authoritative collection records. A courier
 * match changes which collections exist, never a cached money column.
 */
async function syncOrderSettlement(tx: Tx, orderId: string): Promise<void> {
  await recalculateOrderFinancials(tx, orderId);
}
