import 'server-only';
import type { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';
import { recordActivity } from '@/lib/activity';
import { computeCollectableAmount, inStoreDeliveryChargeViolation } from '@/features/financials/domain/order-financials';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';

/**
 * Collection and charge writes.
 *
 * Collections are append-only facts about money received. Charges are facts
 * about money retained by a provider or applied to an order. Both are keyed by
 * a stable provider reference when they come from a provider, so a repeated
 * synchronization or webhook upserts the same row instead of duplicating money.
 */

export type CollectionSource = 'MANUAL' | 'COURIER' | 'ONLINE';
export type PaymentMethodValue = 'CASH' | 'BKASH' | 'NAGAD' | 'BANK_TRANSFER' | 'OTHER';
export type ChargeTypeValue =
  | 'COURIER_DELIVERY'
  | 'COURIER_COD'
  | 'COURIER_OTHER'
  | 'COURIER_RETURN'
  | 'MANUAL'
  | 'SYSTEM';
export type ChargeSourceValue = 'COURIER' | 'MANUAL' | 'SYSTEM';

export type RecordCollectionInput = {
  orderId: string;
  amount: Prisma.Decimal | string | number;
  source: CollectionSource;
  paymentMethod?: PaymentMethodValue;
  sourceKey?: string | null;
  externalRef?: string | null;
  collectedAt?: Date;
  metadata?: Prisma.InputJsonValue;
  actor?: { id: string; name: string } | null;
};

export type RecordChargeInput = {
  orderId: string;
  amount: Prisma.Decimal | string | number;
  chargeType: ChargeTypeValue;
  source: ChargeSourceValue;
  sourceKey?: string | null;
  externalRef?: string | null;
  chargedAt?: Date;
  metadata?: Prisma.InputJsonValue;
  actor?: { id: string; name: string } | null;
};

/**
 * Recomputes and stores the authoritative collectable amount for an order from
 * its pricing inputs. In-store sales can never carry a delivery charge; that
 * rule is enforced here so no code path can persist a counter sale with one.
 */
export async function syncOrderCollectable(tx: Tx, orderId: string): Promise<Prisma.Decimal> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      id: true,
      channel: true,
      grossAmount: true,
      lineDiscountTotal: true,
      orderDiscountAmount: true,
      deliveryCharge: true,
    },
  });
  if (inStoreDeliveryChargeViolation(order.channel, order.deliveryCharge)) {
    throw new ValidationError('An in-store sale cannot carry a delivery charge.', {
      deliveryCharge: ['In-store sales are paid at the counter; the delivery charge must be zero.'],
    });
  }
  const amount = computeCollectableAmount({
    grossAmount: order.grossAmount,
    lineDiscountTotal: order.lineDiscountTotal,
    orderDiscountAmount: order.orderDiscountAmount,
    deliveryCharge: order.deliveryCharge,
  });
  await tx.orderCollectable.upsert({
    where: { orderId },
    create: { orderId, amount, computedAt: new Date() },
    update: { amount, computedAt: new Date() },
  });
  return amount;
}

export async function recordOrderCollection(tx: Tx, input: RecordCollectionInput): Promise<{ id: string }> {
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) {
    throw new ValidationError('A collected amount must be greater than zero.', { amount: ['Enter the amount received.'] });
  }
  const data = {
    amount,
    source: input.source,
    paymentMethod: input.paymentMethod ?? 'CASH',
    sourceKey: input.sourceKey ?? null,
    externalRef: input.externalRef ?? null,
    collectedAt: input.collectedAt ?? new Date(),
    metadata: input.metadata,
    recordedById: input.actor?.id ?? null,
    recordedByName: input.actor?.name ?? null,
  };
  let id: string;
  if (input.sourceKey) {
    const existing = await tx.orderCollection.findFirst({
      where: { orderId: input.orderId, source: input.source, sourceKey: input.sourceKey },
      select: { id: true },
    });
    if (existing) {
      await tx.orderCollection.update({ where: { id: existing.id }, data });
      id = existing.id;
    } else {
      id = (await tx.orderCollection.create({ data: { ...data, orderId: input.orderId }, select: { id: true } })).id;
    }
  } else {
    id = (await tx.orderCollection.create({ data: { ...data, orderId: input.orderId }, select: { id: true } })).id;
  }
  await recalculateOrderFinancials(tx, input.orderId);
  return { id };
}

export async function recordOrderCharge(tx: Tx, input: RecordChargeInput): Promise<{ id: string }> {
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) {
    throw new ValidationError('A charge amount must be greater than zero.', { amount: ['Enter the charge amount.'] });
  }
  const data = {
    amount,
    chargeType: input.chargeType,
    source: input.source,
    sourceKey: input.sourceKey ?? null,
    externalRef: input.externalRef ?? null,
    chargedAt: input.chargedAt ?? new Date(),
    metadata: input.metadata,
    recordedById: input.actor?.id ?? null,
    recordedByName: input.actor?.name ?? null,
  };
  let id: string;
  if (input.sourceKey) {
    const existing = await tx.orderCharge.findFirst({
      where: { orderId: input.orderId, chargeType: input.chargeType, sourceKey: input.sourceKey },
      select: { id: true },
    });
    if (existing) {
      await tx.orderCharge.update({ where: { id: existing.id }, data });
      id = existing.id;
    } else {
      id = (await tx.orderCharge.create({ data: { ...data, orderId: input.orderId }, select: { id: true } })).id;
    }
  } else {
    id = (await tx.orderCharge.create({ data: { ...data, orderId: input.orderId }, select: { id: true } })).id;
  }
  await recalculateOrderFinancials(tx, input.orderId);
  return { id };
}

export async function voidOrderCollection(tx: Tx, collectionId: string): Promise<string | null> {
  const collection = await tx.orderCollection.findUnique({ where: { id: collectionId }, select: { orderId: true } });
  if (!collection) return null;
  await tx.orderCollection.delete({ where: { id: collectionId } });
  await recalculateOrderFinancials(tx, collection.orderId);
  return collection.orderId;
}

export async function voidOrderCharge(tx: Tx, chargeId: string): Promise<string | null> {
  const charge = await tx.orderCharge.findUnique({ where: { id: chargeId }, select: { orderId: true } });
  if (!charge) return null;
  await tx.orderCharge.delete({ where: { id: chargeId } });
  await recalculateOrderFinancials(tx, charge.orderId);
  return charge.orderId;
}

/** Stable provider key for a courier-reported fact. */
export function courierCollectionKey(providerId: string, paymentId: string, consignmentId: string): string {
  return `courier:${providerId}:${paymentId}:${consignmentId}`.slice(0, 120);
}

export function courierChargeKey(providerId: string, paymentId: string, consignmentId: string, chargeType: ChargeTypeValue): string {
  return `courier:${providerId}:${paymentId}:${consignmentId}:${chargeType}`.slice(0, 120);
}

export type CourierConsignmentFinancials = {
  providerId: string;
  paymentId: string;
  consignmentId: string;
  collectedAmount: Prisma.Decimal | string | null;
  deliveryCharge: Prisma.Decimal | string | null;
  codCharge: Prisma.Decimal | string | null;
  otherCharge: Prisma.Decimal | string | null;
  returnCharge: Prisma.Decimal | string | null;
  paidAt?: Date | null;
  actor?: { id: string; name: string } | null;
};

const COURIER_CHARGE_TYPES: Array<{ type: ChargeTypeValue; pick: (input: CourierConsignmentFinancials) => Prisma.Decimal | string | null }> = [
  { type: 'COURIER_DELIVERY', pick: (input) => input.deliveryCharge },
  { type: 'COURIER_COD', pick: (input) => input.codCharge },
  { type: 'COURIER_OTHER', pick: (input) => input.otherCharge },
  { type: 'COURIER_RETURN', pick: (input) => input.returnCharge },
];

/**
 * Upserts the courier's own reported collection and charges for one consignment.
 *
 * Only consignment-level values are used: a payment-batch total is never
 * distributed across orders. Values the provider no longer reports are removed,
 * so a resync replaces the courier's facts instead of accumulating them.
 */
export async function syncCourierConsignmentFinancials(tx: Tx, orderId: string, input: CourierConsignmentFinancials): Promise<void> {
  const collectedAt = input.paidAt ?? new Date();
  const metadata = {
    providerId: input.providerId,
    paymentId: input.paymentId,
    consignmentId: input.consignmentId,
  } satisfies Prisma.InputJsonObject;

  const collected = input.collectedAmount === null ? null : money(dec(input.collectedAmount));
  const collectionKey = courierCollectionKey(input.providerId, input.paymentId, input.consignmentId);
  if (collected !== null && collected.greaterThan(0)) {
    const data = {
      amount: collected,
      source: 'COURIER' as const,
      paymentMethod: 'CASH' as const,
      sourceKey: collectionKey,
      externalRef: input.consignmentId,
      collectedAt,
      metadata,
      recordedById: input.actor?.id ?? null,
      recordedByName: input.actor?.name ?? null,
    };
    const existing = await tx.orderCollection.findFirst({
      where: { orderId, source: 'COURIER', sourceKey: collectionKey },
      select: { id: true },
    });
    if (existing) await tx.orderCollection.update({ where: { id: existing.id }, data });
    else await tx.orderCollection.create({ data: { ...data, orderId } });
  } else {
    await tx.orderCollection.deleteMany({ where: { orderId, source: 'COURIER', sourceKey: collectionKey } });
  }

  for (const { type, pick } of COURIER_CHARGE_TYPES) {
    const raw = pick(input);
    const amount = raw === null || raw === undefined ? null : money(dec(raw));
    const key = courierChargeKey(input.providerId, input.paymentId, input.consignmentId, type);
    if (amount !== null && amount.greaterThan(0)) {
      const data = {
        amount,
        chargeType: type,
        source: 'COURIER' as const,
        sourceKey: key,
        externalRef: input.consignmentId,
        chargedAt: collectedAt,
        metadata,
        recordedById: input.actor?.id ?? null,
        recordedByName: input.actor?.name ?? null,
      };
      const existing = await tx.orderCharge.findFirst({
        where: { orderId, chargeType: type, sourceKey: key },
        select: { id: true },
      });
      if (existing) await tx.orderCharge.update({ where: { id: existing.id }, data });
      else await tx.orderCharge.create({ data: { ...data, orderId } });
    } else {
      await tx.orderCharge.deleteMany({ where: { orderId, chargeType: type, sourceKey: key } });
    }
  }
}

/**
 * Removes every courier-reported financial fact recorded for one payment, used
 * when a consignment leaves that payment or when the association is undone.
 * Other payments' records for the same order are untouched.
 */
export async function clearCourierPaymentFinancials(tx: Tx, orderId: string, providerId: string, paymentId: string): Promise<void> {
  const prefix = `courier:${providerId}:${paymentId}:`;
  await tx.orderCollection.deleteMany({ where: { orderId, source: 'COURIER', sourceKey: { startsWith: prefix } } });
  await tx.orderCharge.deleteMany({ where: { orderId, source: 'COURIER', sourceKey: { startsWith: prefix } } });
}

/** Total money recorded against an order, optionally restricted to one source. */
export async function recordedTotal(
  tx: Tx,
  orderId: string,
  options: { sources?: CollectionSource[] } = {},
): Promise<Prisma.Decimal> {
  const rows = await tx.orderCollection.findMany({
    where: { orderId, ...(options.sources ? { source: { in: options.sources } } : {}) },
    select: { amount: true },
  });
  return money(sum(rows.map((row) => row.amount)));
}
