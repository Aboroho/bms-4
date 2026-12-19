import 'server-only';
import type { Prisma } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { accountingBatchIdSchema } from '@/features/accounting-batches/schemas/accounting-batches.schema';

export async function listAccountingBatches(user: SessionUser) {
  requireBatchPermission(user, 'accounting_batches.view');
  return prisma.accountingBatch.findMany({
    select: {
      id: true,
      reference: true,
      accountingPeriod: true,
      accountingStatus: true,
      totalInStoreProfitLoss: true,
      totalCourierPaymentProfitLoss: true,
      totalExpenses: true,
      profitLossAmount: true,
      createdByName: true,
      createdAt: true,
      finalizedAt: true,
      finalizedByName: true,
      lastRevertedAt: true,
      lastRevertedByName: true,
      lastReversalReason: true,
      _count: { select: { courierPayments: true, inStorePayments: true, expenses: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export async function listAccountingBatchCandidates(user: SessionUser) {
  requireBatchPermission(user, 'accounting_batches.view');
  const [courierPayments, inStorePayments, expenses] = await Promise.all([
    prisma.courierPayment.findMany({
      where: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      select: ELIGIBLE_COURIER_SELECT,
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      take: 500,
    }),
    prisma.inStorePayment.findMany({
      where: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      select: ELIGIBLE_IN_STORE_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
    }),
    prisma.expense.findMany({
      where: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      select: ELIGIBLE_EXPENSE_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
    }),
  ]);

  return {
    courierPayments: courierPayments.map((payment) => ({
      id: payment.id,
      provider: payment.provider,
      paymentId: payment.paymentId,
      status: payment.status,
      paidAt: payment.paidAt?.toISOString() ?? null,
      amount: payment.amount.toString(),
      apiTotalCollected: payment.apiTotalCollected?.toString() ?? null,
      apiTotalReceived: payment.apiTotalReceived?.toString() ?? null,
      profitLossAmount: payment.profitLossAmount.toString(),
      totalOrderCount: payment.totalOrderCount,
      matchedOrderCount: payment.matchedOrderCount,
      unmatchedOrderCount: payment.unmatchedOrderCount,
      activeOrderCount: payment._count.associations,
    })),
    inStorePayments: inStorePayments.map((payment) => ({
      id: payment.id,
      reference: payment.reference,
      totalCollected: payment.totalCollected.toString(),
      profitLossAmount: payment.profitLossAmount.toString(),
      createdAt: payment.createdAt.toISOString(),
      activeOrderCount: payment._count.associations,
    })),
    expenses: expenses.map((expense) => ({
      id: expense.id,
      type: expense.type,
      amount: expense.amount.toString(),
      notes: expense.notes,
      salaryUser: expense.salaryUser,
      createdAt: expense.createdAt.toISOString(),
    })),
  };
}

export async function getAccountingBatch(user: SessionUser, rawBatchId: unknown) {
  requireBatchPermission(user, 'accounting_batches.view');
  const input = accountingBatchIdSchema.parse({ batchId: rawBatchId });
  const batch = await prisma.accountingBatch.findUnique({
    where: { id: input.batchId },
    select: {
      id: true,
      reference: true,
      accountingPeriod: true,
      accountingStatus: true,
      totalInStoreProfitLoss: true,
      totalCourierPaymentProfitLoss: true,
      totalExpenses: true,
      profitLossAmount: true,
      createdById: true,
      createdByName: true,
      createdAt: true,
      updatedAt: true,
      finalizedAt: true,
      finalizedById: true,
      finalizedByName: true,
      lastRevertedAt: true,
      lastRevertedById: true,
      lastRevertedByName: true,
      lastReversalReason: true,
      courierPayments: {
        orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          provider: true,
          paymentId: true,
          status: true,
          amount: true,
          apiTotalCollected: true,
          apiTotalReceived: true,
          profitLossAmount: true,
          accountingStatus: true,
          associations: {
            where: { isActive: true, isIncluded: true },
            select: { order: { select: { id: true, code: true } } },
          },
        },
      },
      inStorePayments: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          reference: true,
          totalCollected: true,
          profitLossAmount: true,
          accountingStatus: true,
          associations: { where: { isActive: true }, select: { order: { select: { id: true, code: true } } } },
        },
      },
      expenses: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, type: true, amount: true, notes: true, salaryUser: { select: { id: true, name: true } } },
      },
    },
  });
  if (!batch) throw new NotFoundError('Accounting batch');
  return batch;
}

export function requireBatchPermission(user: SessionUser, permission: 'accounting_batches.view' | 'accounting_batches.create' | 'accounting_batches.finalize' | 'accounting_batches.revert' | 'accounting_batches.delete') {
  if (!user.isAdministrator && !user.permissions.has(permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}

const ELIGIBLE_COURIER_SELECT = {
  id: true,
  provider: true,
  paymentId: true,
  status: true,
  paidAt: true,
  amount: true,
  apiTotalCollected: true,
  apiTotalReceived: true,
  profitLossAmount: true,
  totalOrderCount: true,
  matchedOrderCount: true,
  unmatchedOrderCount: true,
  createdAt: true,
  _count: { select: { associations: { where: { isActive: true, isIncluded: true } } } },
} satisfies Prisma.CourierPaymentSelect;

const ELIGIBLE_IN_STORE_SELECT = {
  id: true,
  reference: true,
  totalCollected: true,
  profitLossAmount: true,
  createdAt: true,
  _count: { select: { associations: { where: { isActive: true } } } },
} satisfies Prisma.InStorePaymentSelect;

const ELIGIBLE_EXPENSE_SELECT = {
  id: true,
  type: true,
  amount: true,
  notes: true,
  salaryUser: { select: { id: true, name: true } },
  createdAt: true,
} satisfies Prisma.ExpenseSelect;
