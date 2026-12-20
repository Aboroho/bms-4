import 'server-only';

import type { Prisma } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';
import { lockInStorePaymentRow, lockOrderRow, refreshInStorePaymentSummary } from '@/features/financials/recalculation';
import { addInStorePaymentOrdersSchema, createInStorePaymentSchema, removeInStorePaymentOrdersSchema } from './schemas';

const PAYMENT_SELECT = {
  id: true,
  reference: true,
  totalCollected: true,
  profitLossAmount: true,
  accountingStatus: true,
  accountingBatchId: true,
  accountingBatch: { select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true } },
  createdById: true,
  createdByName: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { associations: { where: { isActive: true } } } },
} satisfies Prisma.InStorePaymentSelect;

const ORDER_FINANCIAL_SELECT = {
  id: true,
  code: true,
  orderDate: true,
  channel: true,
  status: true,
  isExchange: true,
  originalOrderId: true,
  customerName: true,
  customerCollectable: true,
  collectedAmount: true,
  amountPaid: true,
  courierDeductionDelivery: true,
  courierDeductionCod: true,
  refundedAmount: true,
  exchangeItemCost: true,
  profitLossAmount: true,
  lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
  exchangeLinksAsNew: {
    where: { status: { not: 'CANCELLED' } },
    select: { quantity: true, status: true, originalLine: { select: { productCostSnapshot: true } } },
  },
} satisfies Prisma.OrderSelect;

type OrderFinancialRow = Prisma.OrderGetPayload<{ select: typeof ORDER_FINANCIAL_SELECT }>;

function requireInStorePermission(user: SessionUser, permission: 'payments.in_store.view' | 'payments.in_store.create' | 'payments.in_store.manage') {
  if (!user.isAdministrator && !user.permissions.has(permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to manage in-store payments.`);
  }
}

function snapshotOrder(order: OrderFinancialRow) {
  return computeOrderProfitSnapshot(order);
}

function ensureEligibleOrder(order: OrderFinancialRow): void {
  if (order.channel !== 'IN_STORE') throw new ValidationError(`Order ${order.code} is not an in-store order.`);
  if (order.status === 'CANCELLED') throw new ConflictError(`Cancelled order ${order.code} cannot be added to an in-store payment.`);
}

async function insertAssociations(
  tx: Tx,
  user: SessionUser,
  paymentId: string,
  orderIds: string[],
): Promise<Array<{ id: string; orderId: string; orderCode: string; collected: string; profitLoss: string }>> {
  const inserted: Array<{ id: string; orderId: string; orderCode: string; collected: string; profitLoss: string }> = [];
  for (const orderId of [...orderIds].sort()) {
    if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
    if (!order) throw new NotFoundError('Order');
    ensureEligibleOrder(order);
    const active = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: {
        courierPayment: { select: { paymentId: true } },
        inStorePayment: { select: { reference: true } },
      },
    });
    if (active) {
      const owner = active.courierPayment?.paymentId ?? active.inStorePayment?.reference ?? 'another payment';
      throw new ConflictError(`Order ${order.code} is already associated with payment ${owner}.`);
    }
    const snapshot = snapshotOrder(order);
    let association;
    try {
      association = await tx.orderPaymentAssociation.create({
        data: {
          orderId: order.id,
          inStorePaymentId: paymentId,
          activeOrderId: order.id,
          amount: snapshot.totalCollected,
          matchedBy: 'MANUAL',
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError(`Order ${order.code} was associated with another payment at the same time. Nothing was changed.`);
      }
      throw error;
    }
    inserted.push({
      id: association.id,
      orderId: order.id,
      orderCode: order.code,
      collected: snapshot.totalCollected.toString(),
      profitLoss: snapshot.profitLossAmount.toString(),
    });
  }
  return inserted;
}

export async function listInStorePayments(user: SessionUser) {
  requireInStorePermission(user, 'payments.in_store.view');
  return prisma.inStorePayment.findMany({ select: PAYMENT_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
}

export async function listEligibleInStoreOrders(user: SessionUser, excludePaymentId?: string) {
  requireInStorePermission(user, 'payments.in_store.view');
  const orders = await prisma.order.findMany({
    where: {
      channel: 'IN_STORE',
      status: { not: 'CANCELLED' },
      paymentAssociations: { none: { isActive: true } },
    },
    select: ORDER_FINANCIAL_SELECT,
    orderBy: [{ orderDate: 'desc' }, { id: 'desc' }],
    take: 500,
  });
  void excludePaymentId;
  return orders.map((order) => {
    const snapshot = snapshotOrder(order);
    return {
      id: order.id,
      code: order.code,
      orderDate: order.orderDate.toISOString(),
      customerName: order.customerName,
      collectedAmount: snapshot.totalCollected.toString(),
      profitLossAmount: snapshot.profitLossAmount.toString(),
    };
  });
}

export async function getInStorePayment(user: SessionUser, paymentId: string) {
  requireInStorePermission(user, 'payments.in_store.view');
  const payment = await prisma.inStorePayment.findUnique({
    where: { id: paymentId },
    select: {
      ...PAYMENT_SELECT,
      associations: {
        where: { isActive: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          orderId: true,
          amount: true,
          createdAt: true,
          order: { select: ORDER_FINANCIAL_SELECT },
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('In-store payment');
  return {
    ...payment,
    associations: payment.associations.map((association) => {
      const snapshot = snapshotOrder(association.order);
      return {
        id: association.id,
        orderId: association.orderId,
        amount: association.amount.toString(),
        order: {
          id: association.order.id,
          code: association.order.code,
          date: association.order.orderDate.toISOString(),
          customerName: association.order.customerName,
          totalCollected: snapshot.totalCollected.toString(),
          profitLossAmount: snapshot.profitLossAmount.toString(),
        },
      };
    }),
  };
}

export async function createInStorePayment(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  requireInStorePermission(user, 'payments.in_store.create');
  const input = createInStorePaymentSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'in-store-payment.create');
    const reference = await nextDocumentNumber(tx, 'IN_STORE_PAYMENT');
    const payment = await tx.inStorePayment.create({ data: { reference }, select: { id: true, reference: true } });
    const associations = await insertAssociations(tx, user, payment.id, input.orderIds);
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_CREATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { orderIds: associations.map((entry) => entry.orderId), orderCount: associations.length },
    });
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_ASSOCIATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { associations },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'in-store-payment.create' }, data: { resultRef: payment.id } });
    }
    return payment;
  });
}

export async function addOrdersToInStorePayment(user: SessionUser, raw: unknown): Promise<{ paymentId: string; orderIds: string[] }> {
  requireInStorePermission(user, 'payments.in_store.manage');
  const input = addInStorePaymentOrdersSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    for (const orderId of [...input.orderIds].sort()) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }
    const status = await lockInStorePaymentRow(tx, input.paymentId);
    if (!status) throw new NotFoundError('In-store payment');
    if (status === 'ACCOUNTED') throw new ConflictError('Accounted in-store payments and their associations are locked.');
    const payment = await tx.inStorePayment.findUnique({ where: { id: input.paymentId }, select: { id: true, reference: true, accountingBatchId: true } });
    if (!payment) throw new NotFoundError('In-store payment');
    await reserveIdempotencyKey(tx, input.idempotencyKey, `in-store-payment.associate.${payment.id}`);
    const associations = await insertAssociations(tx, user, payment.id, input.orderIds);
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_ASSOCIATED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      afterData: { associations },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: `in-store-payment.associate.${payment.id}` }, data: { resultRef: payment.id } });
    }
    return { paymentId: payment.id, orderIds: associations.map((entry) => entry.orderId) };
  });
}

export async function removeOrdersFromInStorePayment(user: SessionUser, raw: unknown): Promise<{ paymentId: string; orderIds: string[] }> {
  requireInStorePermission(user, 'payments.in_store.manage');
  const input = removeInStorePaymentOrdersSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    for (const orderId of [...input.orderIds].sort()) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }
    const status = await lockInStorePaymentRow(tx, input.paymentId);
    if (!status) throw new NotFoundError('In-store payment');
    if (status === 'ACCOUNTED') throw new ConflictError('Accounted in-store payments and their associations are locked.');
    const payment = await tx.inStorePayment.findUnique({ where: { id: input.paymentId }, select: { id: true, reference: true } });
    if (!payment) throw new NotFoundError('In-store payment');

    const associations = await tx.orderPaymentAssociation.findMany({
      where: { inStorePaymentId: payment.id, orderId: { in: input.orderIds }, isActive: true },
      select: { id: true, orderId: true, amount: true, order: { select: { code: true } } },
    });
    if (associations.length !== input.orderIds.length) throw new ConflictError('One or more orders are no longer associated with this in-store payment.');
    await tx.orderPaymentAssociation.updateMany({
      where: { id: { in: associations.map((association) => association.id) }, inStorePaymentId: payment.id, isActive: true },
      data: {
        isActive: false,
        activeOrderId: null,
        replacedAt: new Date(),
        replacedReason: input.reason,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await refreshInStorePaymentSummary(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'in_store_payments',
      action: 'IN_STORE_PAYMENT_ORDERS_REMOVED',
      entityType: 'InStorePayment',
      entityId: payment.id,
      entityRef: payment.reference,
      reason: input.reason,
      beforeData: { associations: associations.map((association) => ({ orderId: association.orderId, amount: association.amount.toString() })) },
      afterData: { orderIds: input.orderIds, activeOrderCount: Math.max(0, associations.length - input.orderIds.length) },
    });
    return { paymentId: payment.id, orderIds: input.orderIds };
  });
}
