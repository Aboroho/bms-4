import 'server-only';
import type { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';
import type { SessionUser } from '@/lib/auth/session';
import type { CourierPaymentConsignment, CourierPaymentSnapshot } from '@/integrations/courier/types';
import { recalculateOrderFinancials } from '@/features/financials/server';
import { isValidCourierConsignmentId } from '../queries/payment-summary';
import { amountDueToCourier } from '../queries/payment-list';
import { paymentIdIdentityKey, preferredPaymentId, normalizedIdentifier, normalizedOptionalDate, normalizedMoney, normalizedOptionalMoney, type UnmatchedConsignment, type MatchOutcome } from './payment-sync-normalize';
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

export function apiPaymentLevelCollectedTotal(snapshot: CourierPaymentSnapshot): Prisma.Decimal | null {
  return snapshot.totalCollected === null || snapshot.totalCollected === undefined
    ? consignmentMoneyTotal(snapshot.consignments, 'collectedAmount')
    : money(dec(snapshot.totalCollected));
}

export function apiPaymentLevelChargeTotal(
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
export async function matchConsignments(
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
