import 'server-only';
import type { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';

import { ValidationError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';
import { recordActivity } from '@/lib/activity';
import { computeCollectableAmount, inStoreDeliveryChargeViolation } from '@/features/financials/domain/order-financials';
import { COURIER_COD_RATE, courierCodCharge, courierNetReceived, isCancelledProviderStatus, normalizeProviderStatus } from '@/features/financials/domain/courier-money';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { courierWebhookDeliveryChargeKey } from '@/features/financials/domain/courier-charge-keys';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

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
  /** The amount the courier reported collecting for this consignment (0 when cancelled). */
  collectedAmount: Prisma.Decimal | string | null;
  /** Authoritative provider delivery charge; null means the provider did not report one. */
  deliveryCharge: Prisma.Decimal | string | null;
  otherCharge: Prisma.Decimal | string | null;
  returnCharge: Prisma.Decimal | string | null;
  /** Raw provider status, preserved for interpretation and audit. */
  providerStatus?: string | null;
  /** True when the provider reported the consignment as cancelled. */
  cancelled?: boolean;
  /** Raw provider response for this consignment, kept as evidence. */
  raw?: Prisma.InputJsonValue;
  paidAt?: Date | null;
  actor?: SessionUser | null;
};

/** The provider's own charges that are not derived. */
const COURIER_PROVIDER_CHARGES: Array<{ type: ChargeTypeValue; pick: (input: CourierConsignmentFinancials) => Prisma.Decimal | string | null }> = [
  { type: 'COURIER_OTHER', pick: (input) => input.otherCharge },
  { type: 'COURIER_RETURN', pick: (input) => input.returnCharge },
];

function jsonObject(value: unknown): Prisma.JsonObject | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Prisma.JsonObject;
}

export type CourierConsignmentRecords = {
  collected: Prisma.Decimal | null;
  deliveryCharge: Prisma.Decimal | null;
  deliveryProvisional: boolean;
  codCharge: Prisma.Decimal | null;
  netReceived: Prisma.Decimal | null;
  cancelled: boolean;
  providerStatus: string | null;
};

/** Reads exactly one consignment's courier money for one provider payment. */
export async function readCourierConsignmentRecords(
  tx: Tx,
  orderId: string,
  providerId: string,
  paymentId: string,
  consignmentId: string,
): Promise<CourierConsignmentRecords> {
  const collectionKey = courierCollectionKey(providerId, paymentId, consignmentId);
  const collection = await tx.orderCollection.findFirst({
    where: { orderId, source: 'COURIER', sourceKey: collectionKey },
    select: { amount: true, metadata: true },
  });
  const charges = await tx.orderCharge.findMany({
    where: { orderId, sourceKey: { startsWith: `courier:${providerId}:${paymentId}:${consignmentId}` } },
    select: { amount: true, chargeType: true, source: true, metadata: true },
  });
  const delivery = charges.find((charge) => charge.chargeType === 'COURIER_DELIVERY');
  const deliveryProvisional = jsonObject(delivery?.metadata)?.provisional === true;
  const metadata = jsonObject(collection?.metadata);
  const providerStatus = typeof metadata?.providerStatus === 'string' ? metadata.providerStatus : null;
  const cancelled = metadata?.cancelled === true;
  const collected = collection ? money(dec(collection.amount)) : null;
  const deliveryCharge = delivery ? money(dec(delivery.amount)) : null;
  const codCharge = courierCodCharge(collected, deliveryCharge);
  return {
    collected,
    deliveryCharge,
    deliveryProvisional,
    codCharge,
    netReceived: courierNetReceived(collected, deliveryCharge, codCharge),
    cancelled,
    providerStatus,
  };
}

/**
 * Upserts the derived COD charge for one consignment.
 *
 * The COD charge is computed from the collected amount and the delivery charge
 * actually in force (provider-reported or a provisional manual value). It is
 * deleted when either input is unknown: a missing delivery charge must never
 * read as a zero COD fee. The record is keyed by the consignment, so a repeated
 * synchronization updates it instead of adding a second charge.
 */
async function syncDerivedCodCharge(
  tx: Tx,
  input: { orderId: string; providerId: string; paymentId: string; consignmentId: string; collected: Prisma.Decimal | null; delivery: Prisma.Decimal | null; chargedAt: Date; actor?: SessionUser | null; providerStatus?: string | null },
): Promise<void> {
  const key = courierChargeKey(input.providerId, input.paymentId, input.consignmentId, 'COURIER_COD');
  const amount = courierCodCharge(input.collected, input.delivery);
  if (amount === null) {
    await tx.orderCharge.deleteMany({ where: { orderId: input.orderId, sourceKey: key } });
    return;
  }
  const metadata = {
    providerId: input.providerId,
    paymentId: input.paymentId,
    consignmentId: input.consignmentId,
    providerStatus: input.providerStatus ?? null,
    derived: 'COD_1_PERCENT',
    rate: COURIER_COD_RATE.toFixed(2),
    collected: input.collected === null ? null : input.collected.toFixed(2),
    deliveryCharge: input.delivery === null ? null : input.delivery.toFixed(2),
  } satisfies Prisma.InputJsonObject;
  const data = {
    amount,
    chargeType: 'COURIER_COD' as const,
    source: 'SYSTEM' as const,
    sourceKey: key,
    externalRef: input.consignmentId,
    chargedAt: input.chargedAt,
    metadata,
    recordedById: input.actor?.id ?? null,
    recordedByName: input.actor?.name ?? null,
  };
  const existing = await tx.orderCharge.findFirst({
    where: { orderId: input.orderId, chargeType: 'COURIER_COD', sourceKey: key },
    select: { id: true },
  });
  if (existing) await tx.orderCharge.update({ where: { id: existing.id }, data });
  else await tx.orderCharge.create({ data: { ...data, orderId: input.orderId } });
}

/**
 * Upserts the courier's own reported money for one consignment and derives the
 * COD charge from it.
 *
 * Only consignment-level values are used: a payment-batch total is never
 * distributed across orders, and the order's collectable/pre-collected money is
 * never consulted. A cancelled consignment stores zero rather than its stale
 * COD amount. A delivery charge reported by the courier overrides a provisional
 * value entered by staff, and the override is recorded in the charge metadata
 * and the activity log; when the provider stops reporting a charge, a
 * provisional manual value is kept exactly as the staff entered it.
 */
export async function syncCourierConsignmentFinancials(tx: Tx, orderId: string, input: CourierConsignmentFinancials): Promise<void> {
  const collectedAt = input.paidAt ?? new Date();
  const cancelled = input.cancelled === true || isCancelledProviderStatus(input.providerStatus);
  const providerStatus = normalizeProviderStatus(input.providerStatus);
  const baseMetadata = {
    providerId: input.providerId,
    paymentId: input.paymentId,
    consignmentId: input.consignmentId,
    providerStatus,
    cancelled,
  } satisfies Prisma.InputJsonObject;

  const collected = cancelled
    ? money(dec(0))
    : input.collectedAmount === null || input.collectedAmount === undefined
      ? null
      : money(dec(input.collectedAmount));
  const collectionKey = courierCollectionKey(input.providerId, input.paymentId, input.consignmentId);
  if (collected !== null) {
    const raw = jsonObject(input.raw);
    const metadata: Prisma.InputJsonObject = {
      ...baseMetadata,
      ...(cancelled ? { cancelledAtSync: collectedAt.toISOString() } : {}),
      ...(raw ? { raw } : {}),
    };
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

  // Delivery charge: authoritative provider value wins; a provisional manual
  // value survives a provider response that does not report one.
  const deliveryKey = courierChargeKey(input.providerId, input.paymentId, input.consignmentId, 'COURIER_DELIVERY');
  const deliveryAmount = input.deliveryCharge === null || input.deliveryCharge === undefined
    ? null
    : money(dec(input.deliveryCharge));
  const existingDelivery = await tx.orderCharge.findFirst({
    where: { orderId, sourceKey: deliveryKey },
    select: { id: true, amount: true, source: true, metadata: true },
  });
  const existingProvisional = jsonObject(existingDelivery?.metadata)?.provisional === true;
  // A provider-reported zero is a real value (free delivery); only a missing
  // charge leaves the stored value untouched.
  if (deliveryAmount !== null) {
    const overriding = existingProvisional && existingDelivery
      ? {
          previously: existingDelivery.amount.toFixed(2),
          overriddenAt: collectedAt.toISOString(),
          overriddenBy: 'COURIER',
        }
      : undefined;
    const metadata: Prisma.InputJsonObject = {
      ...baseMetadata,
      authoritative: true,
      ...(overriding ? { overriddenProvisional: overriding } : {}),
    };
    const data = {
      amount: deliveryAmount,
      chargeType: 'COURIER_DELIVERY' as const,
      source: 'COURIER' as const,
      sourceKey: deliveryKey,
      externalRef: input.consignmentId,
      chargedAt: collectedAt,
      metadata,
      recordedById: input.actor?.id ?? null,
      recordedByName: input.actor?.name ?? null,
    };
    if (existingDelivery) await tx.orderCharge.update({ where: { id: existingDelivery.id }, data });
    else await tx.orderCharge.create({ data: { ...data, orderId } });
    // A courier webhook may have recorded the same fee before this payment was
    // reconciled. The authoritative payment row replaces it instead of stacking
    // a second delivery charge on the order.
    await tx.orderCharge.deleteMany({
      where: {
        orderId,
        chargeType: 'COURIER_DELIVERY',
        sourceKey: courierWebhookDeliveryChargeKey(input.providerId, input.consignmentId),
      },
    });
    if (overriding && input.actor) {
      await recordActivity(tx, input.actor, {
        module: 'payments',
        action: 'COURIER_DELIVERY_CHARGE_OVERRIDDEN',
        entityType: 'OrderCharge',
        entityId: existingDelivery!.id,
        entityRef: input.consignmentId,
        afterData: {
          providerId: input.providerId,
          paymentId: input.paymentId,
          consignmentId: input.consignmentId,
          previousAmount: overriding.previously,
          amount: deliveryAmount.toFixed(2),
          source: 'COURIER',
        },
      });
    }
  } else if (existingDelivery && !existingProvisional) {
    // The provider used to report a charge and no longer does. A manual value is
    // preserved above; an authoritative one is removed with its evidence.
    await tx.orderCharge.delete({ where: { id: existingDelivery.id } });
  }

  for (const { type, pick } of COURIER_PROVIDER_CHARGES) {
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
        metadata: baseMetadata,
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

  const deliveryInForce = deliveryAmount !== null
    ? deliveryAmount
    : existingProvisional && existingDelivery
      ? money(dec(existingDelivery.amount))
      : null;
  await syncDerivedCodCharge(tx, {
    orderId,
    providerId: input.providerId,
    paymentId: input.paymentId,
    consignmentId: input.consignmentId,
    collected,
    delivery: deliveryInForce,
    chargedAt: collectedAt,
    actor: input.actor,
    providerStatus,
  });
}

/**
 * Recomputes the derived COD charge after a delivery charge is entered or
 * corrected outside a provider sync.
 */
export async function refreshDerivedCourierCodCharge(
  tx: Tx,
  input: { orderId: string; providerId: string; paymentId: string; consignmentId: string; actor?: SessionUser | null },
): Promise<CourierConsignmentRecords> {
  const records = await readCourierConsignmentRecords(tx, input.orderId, input.providerId, input.paymentId, input.consignmentId);
  await syncDerivedCodCharge(tx, {
    orderId: input.orderId,
    providerId: input.providerId,
    paymentId: input.paymentId,
    consignmentId: input.consignmentId,
    collected: records.collected,
    delivery: records.deliveryCharge,
    chargedAt: new Date(),
    actor: input.actor,
    providerStatus: records.providerStatus,
  });
  return readCourierConsignmentRecords(tx, input.orderId, input.providerId, input.paymentId, input.consignmentId);
}

/**
 * Removes every courier-reported financial fact recorded for one payment, used
 * when a consignment leaves that payment or when the match is removed. Other
 * payments' and providers' records for the same order are untouched.
 */
export async function clearCourierPaymentFinancials(tx: Tx, orderId: string, providerId: string, paymentId: string): Promise<void> {
  const prefix = `courier:${providerId}:${paymentId}:`;
  await tx.orderCollection.deleteMany({ where: { orderId, source: 'COURIER', sourceKey: { startsWith: prefix } } });
  // `MANUAL` here is only the provisional delivery charge staff entered for this
  // consignment; withdrawing the match withdraws it too so nothing keeps
  // counting against an association that is no longer active.
  await tx.orderCharge.deleteMany({ where: { orderId, source: { in: ['COURIER', 'SYSTEM', 'MANUAL'] }, sourceKey: { startsWith: prefix } } });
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
