import 'server-only';
import type { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { dec, money } from '@/lib/money';

import {
  clearCourierPaymentFinancials,
  courierChargeKey,
  readCourierConsignmentRecords,
  recalculateOrderFinancials,
  refreshDerivedCourierCodCharge,
  lockCourierPaymentRow,
  lockOrderFinancialContext,
} from '@/features/financials/server';
import { refreshCourierPaymentMatchCounts, recomputePaymentTotals } from './payment-allocation';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Courier-payment reconciliation commands.
 *
 * Everything here belongs to one provider payment and one consignment. Nothing
 * reads or writes the order's collectable amount, its pre-collected/online
 * money, another provider's records, or the order's payment-batch membership.
 * The payment batch remains the owner of the full order-level financial
 * snapshot; this feature only reconciles what the courier reported.
 */

function requirePaymentMatchPermission(user: SessionUser): void {
  if (!user.isSuperAdmin && !can(user, 'payments.match')) {
    throw new ForbiddenError('You need the "payments.match" permission for this action.');
  }
}

type AssociationContext = {
  id: string;
  orderId: string;
  isActive: boolean;
  order: { code: string; storeId: string; consignment: { consignmentId: string } | null };
  courierPayment: { id: string; provider: string; paymentId: string };
};

async function loadAssociation(
  tx: Tx,
  input: { paymentId: string; associationId: string },
): Promise<AssociationContext> {
  const association = await tx.orderPaymentAssociation.findUnique({
    where: { id: input.associationId },
    select: {
      id: true,
      orderId: true,
      isActive: true,
      courierPaymentId: true,
      order: { select: { code: true, storeId: true, consignment: { select: { consignmentId: true } } } },
      courierPayment: { select: { id: true, provider: true, paymentId: true } },
    },
  });
  if (!association) throw new NotFoundError('Payment match');
  if (association.courierPaymentId !== input.paymentId) {
    throw new ConflictError('This order is not associated with the selected courier payment.');
  }
  return association as AssociationContext;
}

export type DeliveryChargeInput = {
  paymentId: string;
  associationId: string;
  amount: string;
  note: string | null;
  idempotencyKey?: string | null;
  confirmed: true;
};

export type ConsignmentMoneyView = {
  collected: string | null;
  deliveryCharge: string | null;
  codCharge: string | null;
  netReceived: string | null;
  deliveryProvisional: boolean;
};

function viewOf(records: Awaited<ReturnType<typeof readCourierConsignmentRecords>>): ConsignmentMoneyView {
  const asString = (value: Prisma.Decimal | null) => (value === null ? null : value.toFixed(2));
  return {
    collected: asString(records.collected),
    deliveryCharge: asString(records.deliveryCharge),
    codCharge: asString(records.codCharge),
    netReceived: asString(records.netReceived),
    deliveryProvisional: records.deliveryProvisional,
  };
}

/**
 * Records a provisional delivery charge when the courier did not report one.
 *
 * A later authoritative courier sync replaces the value, keeps the charge row
 * (no duplicate), and records the override in the charge metadata and the
 * activity log. The derived COD charge and net received are recomputed, and any
 * payment-batch snapshot of the order becomes stale.
 */
export async function addCourierDeliveryCharge(
  user: SessionUser,
  input: DeliveryChargeInput,
): Promise<{ paymentId: string; orderId: string; chargeId: string; money: ConsignmentMoneyView }> {
  requirePaymentMatchPermission(user);
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) {
    throw new ValidationError('Enter a delivery charge greater than zero.', { amount: ['Enter a delivery charge greater than zero.'] });
  }
  const note = input.note?.trim() ?? '';
  if (note.length > 500) throw new ValidationError('Keep the note under 500 characters.', { note: ['Too long'] });

  return withTransaction(async (tx) => {
    const observed = await loadAssociation(tx, input);
    if (!observed.isActive) {
      throw new DomainError('This consignment is no longer an active match for the payment.', 'NOT_CURRENT_MATCH');
    }
    const consignmentId = observed.order.consignment?.consignmentId ?? null;
    if (!consignmentId) {
      throw new ConflictError('This order has no courier consignment ID, so a delivery charge cannot be tied to the payment.');
    }
    // Canonical order AccountingBatch → PaymentBatch → Order, then the
    // courier payment row: never take the order before its batch context.
    if (!(await lockOrderFinancialContext(tx, observed.orderId))) throw new NotFoundError('Order');
    if (!(await lockCourierPaymentRow(tx, input.paymentId))) throw new NotFoundError('Courier payment');

    const association = await loadAssociation(tx, input);
    if (!association.isActive) {
      throw new DomainError('This consignment is no longer an active match for the payment.', 'NOT_CURRENT_MATCH');
    }
    const key = courierChargeKey(association.courierPayment.provider, association.courierPayment.paymentId, consignmentId, 'COURIER_DELIVERY');
    const existing = await tx.orderCharge.findFirst({
      where: { orderId: association.orderId, sourceKey: key },
      select: { id: true, source: true, metadata: true },
    });
    const provisional = existing
      ? (existing.metadata as Prisma.JsonObject | null)?.provisional === true
      : false;
    if (existing && !provisional) {
      throw new ConflictError('The courier already reported a delivery charge for this consignment; it cannot be replaced manually.');
    }

    const now = new Date();
    const metadata = {
      providerId: association.courierPayment.provider,
      paymentId: association.courierPayment.paymentId,
      consignmentId,
      provisional: true,
      note: note.length > 0 ? note : null,
      enteredById: user.id,
      enteredByName: user.name,
    } satisfies Prisma.InputJsonObject;
    const data = {
      amount,
      chargeType: 'COURIER_DELIVERY' as const,
      source: 'MANUAL' as const,
      sourceKey: key,
      externalRef: consignmentId,
      chargedAt: now,
      metadata,
      recordedById: user.id,
      recordedByName: user.name,
    };
    let chargeId: string;
    if (existing) {
      await tx.orderCharge.update({ where: { id: existing.id }, data });
      chargeId = existing.id;
    } else {
      chargeId = (await tx.orderCharge.create({ data: { ...data, orderId: association.orderId }, select: { id: true } })).id;
    }

    const records = await refreshDerivedCourierCodCharge(tx, {
      orderId: association.orderId,
      providerId: association.courierPayment.provider,
      paymentId: association.courierPayment.paymentId,
      consignmentId,
      actor: user,
    });
    await recalculateOrderFinancials(tx, association.orderId);
    await refreshCourierPaymentMatchCounts(tx, input.paymentId);
    await recomputePaymentTotals(tx, input.paymentId);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'COURIER_DELIVERY_CHARGE_ADDED',
      entityType: 'OrderCharge',
      entityId: chargeId,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason: note.length > 0 ? note : null,
      afterData: {
        providerId: association.courierPayment.provider,
        paymentId: association.courierPayment.paymentId,
        consignmentId,
        amount: amount.toFixed(2),
        provisional: true,
        codCharge: records.codCharge === null ? null : records.codCharge.toFixed(2),
        netReceived: records.netReceived === null ? null : records.netReceived.toFixed(2),
      },
    });
    return { paymentId: input.paymentId, orderId: association.orderId, chargeId, money: viewOf(records) };
  });
}

/**
 * Removes a matched order from a courier payment.
 *
 * The association is deactivated (never deleted) so the match history, actor
 * and reason remain visible, and automatic rematching on a later resync is
 * suppressed. Only the courier money recorded for this provider payment and
 * consignment is removed; the order itself, its manual/online collections,
 * other providers' records and its payment-batch membership are untouched.
 */
export async function removePaymentOrderMatch(
  user: SessionUser,
  input: { paymentId: string; associationId: string; reason: string; confirmed: true },
): Promise<{ paymentId: string; orderId: string; removedAmounts: ConsignmentMoneyView }> {
  requirePaymentMatchPermission(user);
  const reason = input.reason.trim();
  if (input.confirmed !== true || reason.length < 5) {
    throw new ValidationError('Confirm the removal and provide a reason of at least 5 characters.');
  }

  return withTransaction(async (tx) => {
    const observed = await loadAssociation(tx, input);
    if (!observed.isActive) {
      throw new DomainError('This order was already removed from the payment.', 'MATCH_ALREADY_REMOVED');
    }
    // Canonical order AccountingBatch → PaymentBatch → Order, then the
    // courier payment row: never take the order before its batch context.
    if (!(await lockOrderFinancialContext(tx, observed.orderId))) throw new NotFoundError('Order');
    if (!(await lockCourierPaymentRow(tx, input.paymentId))) throw new NotFoundError('Courier payment');

    const association = await loadAssociation(tx, input);
    if (!association.isActive) {
      throw new DomainError('This order was already removed from the payment.', 'MATCH_ALREADY_REMOVED');
    }
    const consignmentId = association.order.consignment?.consignmentId ?? null;
    const before = consignmentId
      ? await readCourierConsignmentRecords(
          tx,
          association.orderId,
          association.courierPayment.provider,
          association.courierPayment.paymentId,
          consignmentId,
        )
      : null;

    const removedAt = new Date();
    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isActive: false,
        activeOrderId: null,
        isIncluded: false,
        replacedAt: removedAt,
        replacedReason: reason,
        suppressAutomaticMatch: true,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await clearCourierPaymentFinancials(tx, association.orderId, association.courierPayment.provider, association.courierPayment.paymentId);
    await recalculateOrderFinancials(tx, association.orderId);
    await refreshCourierPaymentMatchCounts(tx, input.paymentId);
    await recomputePaymentTotals(tx, input.paymentId);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_ORDER_MATCH_REMOVED',
      entityType: 'OrderPaymentAssociation',
      entityId: association.id,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason,
      beforeData: {
        providerId: association.courierPayment.provider,
        paymentId: association.courierPayment.paymentId,
        consignmentId,
        money: before ? viewOf(before) : null,
      },
      afterData: {
        isActive: false,
        activeOrderId: null,
        relationshipKeptForHistory: true,
        orderRetained: true,
        paymentBatchMembershipUntouched: true,
        automaticRematchSuppressed: true,
      },
    });
    return {
      paymentId: input.paymentId,
      orderId: association.orderId,
      removedAmounts: before
        ? viewOf(before)
        : { collected: null, deliveryCharge: null, codCharge: null, netReceived: null, deliveryProvisional: false },
    };
  });
}
