import 'server-only';
import type { Prisma } from '@prisma/client';


import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';
import {
  ORDER_FINANCIAL_SELECT,
  orderFinancialsFromRow,
} from '@/features/financials/server';
import {
  buildPaymentBatchSnapshot,
  courierMetrics,
  evaluatePaymentBatchEligibility,
  paymentBatchAccountingBlockers,
  type PaymentBatchBreakdown,
} from '@/features/payment-batches/domain/payment-batch';

export type PaymentBatchPermission =
  | 'payments.batches.view'
  | 'payments.batches.create'
  | 'payments.batches.manage';

export function requirePaymentBatchPermission(user: SessionUser, permission: PaymentBatchPermission): void {
  if (!user.isSuperAdmin && !can(user, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}

/** Stores a user may touch: `null` for administrators, otherwise the assigned stores. */
export function accessibleStoreIds(user: SessionUser): string[] | null {
  if (user.isSuperAdmin) return null;
  return [...assignedStoreIds(user)];
}

export async function listPaymentBatches(user: SessionUser) {
  requirePaymentBatchPermission(user, 'payments.batches.view');
  const storeIds = accessibleStoreIds(user);
  return prisma.paymentBatch.findMany({
    where: storeIds ? { storeId: { in: storeIds } } : {},
    select: {
      id: true,
      reference: true,
      title: true,
      storeId: true,
      store: { select: { name: true } },
      totalCollected: true,
      totalCharges: true,
      totalRefunds: true,
      totalProductCost: true,
      profitLossAmount: true,
      isResolved: true,
      staleOrderCount: true,
      lastSyncedAt: true,
      lastSyncedByName: true,
      createdByName: true,
      createdAt: true,
      accountingBatchId: true,
      accountingBatch: { select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true } },
      _count: { select: { orders: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export async function listPaymentBatchStores(user: SessionUser) {
  requirePaymentBatchPermission(user, 'payments.batches.view');
  const storeIds = accessibleStoreIds(user);
  return prisma.store.findMany({
    where: { isActive: true, deletedAt: null, ...(storeIds ? { id: { in: storeIds } } : {}) },
    select: { id: true, name: true, code: true },
    orderBy: { name: 'asc' },
  });
}

/**
 * Orders a payment batch could accept from a store, with the reason each
 * rejected candidate is rejected. "Select all" in the UI selects exactly the
 * eligible subset this returns.
 */
export async function listEligiblePaymentBatchOrders(user: SessionUser, storeId: string) {
  requirePaymentBatchPermission(user, 'payments.batches.view');
  if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
  const orders = await prisma.order.findMany({
    where: { storeId },
    select: ORDER_FINANCIAL_SELECT,
    orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return orders.map((order) => {
    const financials = orderFinancialsFromRow(order);
    const eligibility = evaluatePaymentBatchEligibility({
      code: order.code,
      storeId: order.storeId,
      targetStoreId: storeId,
      channel: order.channel,
      lines: order.lines,
      financials,
      alreadyBatched: order.paymentBatchOrder !== null,
    });
    const snapshot = buildPaymentBatchSnapshot({
      id: order.id,
      code: order.code,
      channel: order.channel,
      collectable: order.collectable?.amount ?? null,
      collections: order.collections,
      charges: order.charges,
      refunds: order.refunds,
      lines: order.lines,
      exchangeLinks: order.exchangeLinks,
      consignmentCod: order.consignment?.codAmount ?? null,
    });
    return {
      id: order.id,
      code: order.code,
      orderDate: order.orderDate.toISOString(),
      customerName: order.customerName,
      channel: order.channel,
      status: order.status,
      eligible: eligibility.eligible,
      reasons: eligibility.reasons,
      totalCollected: snapshot.totalCollected.toFixed(2),
      totalCharges: snapshot.totalCharges.toFixed(2),
      netReceived: snapshot.netReceived.toFixed(2),
      totalRefunds: snapshot.totalRefunds.toFixed(2),
      productCost: snapshot.productCost.toFixed(2),
      profitLoss: snapshot.profitLoss.toFixed(2),
      resolved: snapshot.resolved,
      courier: serializeCourier(financials, order.consignment?.codAmount ?? null),
    };
  });
}

function serializeCourier(financials: ReturnType<typeof orderFinancialsFromRow>, cod: Prisma.Decimal | null) {
  const metrics = courierMetrics(financials, cod);
  return {
    courierCod: metrics.courierCod === null ? null : metrics.courierCod.toFixed(2),
    courierCollected: metrics.courierCollected.toFixed(2),
    courierDeliveryCharge: metrics.courierDeliveryCharge.toFixed(2),
    courierCodCharge: metrics.courierCodCharge.toFixed(2),
    receivedFromCourier: metrics.receivedFromCourier.toFixed(2),
  };
}

export type PaymentBatchBreakdownView = PaymentBatchBreakdown;

export async function getPaymentBatch(user: SessionUser, paymentBatchId: string) {
  requirePaymentBatchPermission(user, 'payments.batches.view');
  const batch = await prisma.paymentBatch.findUnique({
    where: { id: paymentBatchId },
    select: {
      id: true,
      reference: true,
      title: true,
      storeId: true,
      store: { select: { id: true, name: true } },
      totalCollected: true,
      totalCharges: true,
      totalRefunds: true,
      totalProductCost: true,
      totalOriginalExchangedCost: true,
      profitLossAmount: true,
      isResolved: true,
      staleOrderCount: true,
      lastSyncedAt: true,
      lastSyncedByName: true,
      createdByName: true,
      createdAt: true,
      updatedAt: true,
      accountingBatchId: true,
      accountingBatch: { select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true } },
      orders: {
        orderBy: [{ createdAt: 'asc' }],
        select: {
          id: true,
          orderId: true,
          orderCode: true,
          totalCollected: true,
          totalCharges: true,
          netReceived: true,
          totalRefunds: true,
          productCost: true,
          originalExchangedCost: true,
          profitLoss: true,
          resolved: true,
          breakdown: true,
          snapshotAt: true,
          isStale: true,
          staleReason: true,
        },
      },
    },
  });
  if (!batch) throw new NotFoundError('Payment batch');
  if (!hasStoreAccess(user, batch.storeId)) throw new ForbiddenError('You do not have access to that store.');
  const locked = batch.accountingBatch?.accountingStatus === 'ACCOUNTED';
  return {
    ...batch,
    orderCount: batch.orders.length,
    locked,
    blockers: paymentBatchAccountingBlockers({
      isResolved: batch.isResolved,
      staleOrderCount: batch.staleOrderCount,
      orderCount: batch.orders.length,
    }),
    orders: batch.orders.map((order) => ({
      ...order,
      breakdown: order.breakdown as unknown as PaymentBatchBreakdown,
    })),
  };
}

/** Payment batches an accounting batch may pick up: unattached and fully resolved. */
export async function listPaymentBatchCandidatesForAccounting(user: SessionUser, storeId: string) {
  requirePaymentBatchPermission(user, 'payments.batches.view');
  if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
  const batches = await prisma.paymentBatch.findMany({
    where: { storeId, accountingBatchId: null },
    select: {
      id: true,
      reference: true,
      title: true,
      totalCollected: true,
      profitLossAmount: true,
      isResolved: true,
      staleOrderCount: true,
      createdAt: true,
      createdByName: true,
      _count: { select: { orders: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 500,
  });
  return batches.map((batch) => ({
    id: batch.id,
    reference: batch.reference,
    title: batch.title,
    totalCollected: batch.totalCollected.toString(),
    profitLossAmount: batch.profitLossAmount.toString(),
    isResolved: batch.isResolved,
    staleOrderCount: batch.staleOrderCount,
    orderCount: batch._count.orders,
    createdAt: batch.createdAt.toISOString(),
    createdByName: batch.createdByName,
    blockers: paymentBatchAccountingBlockers({
      isResolved: batch.isResolved,
      staleOrderCount: batch.staleOrderCount,
      orderCount: batch._count.orders,
    }),
  }));
}
