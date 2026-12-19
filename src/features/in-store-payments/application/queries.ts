import 'server-only';
import type { Prisma } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { computeOrderProfitSnapshot } from '@/features/orders/domain/profit';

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

export const ORDER_FINANCIAL_SELECT = {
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
} satisfies Prisma.OrderSelect;

export type OrderFinancialRow = Prisma.OrderGetPayload<{ select: typeof ORDER_FINANCIAL_SELECT }>;

export function requireInStorePermission(user: SessionUser, permission: 'payments.in_store.view' | 'payments.in_store.create' | 'payments.in_store.manage') {
  if (!user.isAdministrator && !user.permissions.has(permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to manage in-store payments.`);
  }
}

export function snapshotOrder(order: OrderFinancialRow) {
  return computeOrderProfitSnapshot(order);
}
