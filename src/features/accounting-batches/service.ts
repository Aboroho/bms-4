import 'server-only';

import type { Prisma } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { recordActivity } from '@/lib/activity';
import { prisma, type Tx } from '@/lib/db';
import { nextDocumentNumber } from '@/lib/documents';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money } from '@/lib/money';
import { ordersMissingCourierDeliveryCharge } from '@/features/accounting-batches/eligibility';
import {
  lockCourierPaymentRow,
  lockInStorePaymentRow,
  lockOrderRow,
  refreshAccountingBatchSummary,
  refreshCourierPaymentSummary,
  refreshInStorePaymentSummary,
} from '@/features/financials/recalculation';
import {
  accountingBatchIdSchema,
  createAccountingBatchSchema,
  deleteAccountingBatchSchema,
  reverseAccountingBatchSchema,
} from './schemas';

function requireBatchPermission(user: SessionUser, permission: 'accounting_batches.view' | 'accounting_batches.create' | 'accounting_batches.finalize' | 'accounting_batches.revert' | 'accounting_batches.delete') {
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
  associations: {
    where: { isActive: true, isIncluded: true },
    select: { order: { select: { id: true, code: true, courierDeductionDelivery: true } } },
  },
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

type BatchSources = {
  courierPaymentIds: string[];
  inStorePaymentIds: string[];
  expenseIds: string[];
};

function summarizeSources(
  courierPayments: Array<{ profitLossAmount: Prisma.Decimal }>,
  inStorePayments: Array<{ profitLossAmount: Prisma.Decimal }>,
  expenses: Array<{ amount: Prisma.Decimal }>,
) {
  const totalCourierPaymentProfitLoss = money(courierPayments.reduce((sum, payment) => sum.plus(payment.profitLossAmount), dec(0)));
  const totalInStoreProfitLoss = money(inStorePayments.reduce((sum, payment) => sum.plus(payment.profitLossAmount), dec(0)));
  const totalExpenses = money(expenses.reduce((sum, expense) => sum.plus(expense.amount), dec(0)));
  const profitLossAmount = money(totalInStoreProfitLoss.plus(totalCourierPaymentProfitLoss).minus(totalExpenses));
  return { totalInStoreProfitLoss, totalCourierPaymentProfitLoss, totalExpenses, profitLossAmount };
}

function sourceCounts(sources: BatchSources) {
  return {
    courierPayments: sources.courierPaymentIds.length,
    inStorePayments: sources.inStorePaymentIds.length,
    expenses: sources.expenseIds.length,
  };
}

async function loadBatchSources(tx: Tx, batchId: string): Promise<BatchSources> {
  const [courierPayments, inStorePayments, expenses] = await Promise.all([
    tx.courierPayment.findMany({ where: { accountingBatchId: batchId }, select: { id: true }, orderBy: { id: 'asc' } }),
    tx.inStorePayment.findMany({ where: { accountingBatchId: batchId }, select: { id: true }, orderBy: { id: 'asc' } }),
    tx.expense.findMany({ where: { accountingBatchId: batchId }, select: { id: true }, orderBy: { id: 'asc' } }),
  ]);
  return {
    courierPaymentIds: courierPayments.map((payment) => payment.id),
    inStorePaymentIds: inStorePayments.map((payment) => payment.id),
    expenseIds: expenses.map((expense) => expense.id),
  };
}

async function lockBatchSourceRows(tx: Tx, batchId: string, sources: BatchSources): Promise<void> {
  const courierOrders = sources.courierPaymentIds.length === 0
    ? []
    : await tx.orderPaymentAssociation.findMany({
      where: { courierPaymentId: { in: sources.courierPaymentIds }, isActive: true, isIncluded: true },
      select: { orderId: true },
    });
  for (const orderId of [...new Set(courierOrders.map((association) => association.orderId))].sort()) await lockOrderRow(tx, orderId);
  for (const paymentId of [...sources.courierPaymentIds].sort()) await lockCourierPaymentRow(tx, paymentId);
  for (const paymentId of [...sources.inStorePaymentIds].sort()) await lockInStorePaymentRow(tx, paymentId);
  await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Expense" WHERE "accountingBatchId" = ${batchId} ORDER BY "id" FOR UPDATE
  `;
}

/** Locks and revalidates the included orders before a courier payment enters/is finalized in a batch. */
async function assertCourierBatchPaymentEligible(tx: Tx, paymentIds: string[]): Promise<void> {
  if (paymentIds.length === 0) return;
  const uniquePaymentIds = [...new Set(paymentIds)].sort();
  const observedAssociations = await tx.orderPaymentAssociation.findMany({
    where: { courierPaymentId: { in: uniquePaymentIds }, isActive: true, isIncluded: true },
    select: { orderId: true },
  });
  const lockedOrderIds = new Set(observedAssociations.map((association) => association.orderId));
  for (const orderId of [...lockedOrderIds].sort()) await lockOrderRow(tx, orderId);
  for (const paymentId of uniquePaymentIds) {
    if (!(await lockCourierPaymentRow(tx, paymentId))) throw new NotFoundError('Courier payment');
  }

  const payments = await tx.courierPayment.findMany({
    where: { id: { in: uniquePaymentIds } },
    select: {
      id: true,
      provider: true,
      paymentId: true,
      associations: {
        where: { isActive: true, isIncluded: true },
        select: { order: { select: { id: true, code: true, courierDeductionDelivery: true } } },
      },
    },
  });
  const currentOrderIds = new Set(payments.flatMap((payment) => payment.associations.map((association) => association.order.id)));
  if ([...currentOrderIds].some((orderId) => !lockedOrderIds.has(orderId))) {
    throw new ConflictError('The matched-order list changed while accounting eligibility was checked. Retry the batch action.');
  }
  const blockers = payments.flatMap((payment) => ordersMissingCourierDeliveryCharge(payment.associations.map((association) => association.order))
    .map((order) => `${payment.provider}/${payment.paymentId}: ${order.code}`));
  if (blockers.length > 0) {
    throw new ValidationError(`Courier payment inclusion is blocked until each included order has a recorded delivery charge (0 is valid): ${blockers.join(', ')}.`);
  }
}

function hasAnySource(sources: BatchSources): boolean {
  return sources.courierPaymentIds.length + sources.inStorePaymentIds.length + sources.expenseIds.length > 0;
}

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

  const eligibleCourierPayments: Array<{
    id: string;
    provider: string;
    paymentId: string;
    status: string;
    paidAt: string | null;
    amount: string;
    apiTotalCollected: string | null;
    apiTotalReceived: string | null;
    profitLossAmount: string;
    totalOrderCount: number | null;
    matchedOrderCount: number | null;
    unmatchedOrderCount: number | null;
    activeOrderCount: number;
  }> = [];
  const blockedCourierPayments: Array<{ id: string; provider: string; paymentId: string; orders: Array<{ id: string; code: string }> }> = [];
  for (const payment of courierPayments) {
    const missingOrders = ordersMissingCourierDeliveryCharge(payment.associations.map((association) => association.order));
    if (missingOrders.length > 0) {
      blockedCourierPayments.push({
        id: payment.id,
        provider: payment.provider,
        paymentId: payment.paymentId,
        orders: missingOrders.map(({ id, code }) => ({ id, code })),
      });
      continue;
    }
    eligibleCourierPayments.push({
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
    });
  }

  return {
    courierPayments: eligibleCourierPayments,
    blockedCourierPayments,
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

export async function createAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  requireBatchPermission(user, 'accounting_batches.create');
  const input = createAccountingBatchSchema.parse(raw);
  const sourceIds: BatchSources = {
    courierPaymentIds: input.courierPaymentIds,
    inStorePaymentIds: input.inStorePaymentIds,
    expenseIds: input.expenseIds,
  };
  const sourceCount = sourceIds.courierPaymentIds.length + sourceIds.inStorePaymentIds.length + sourceIds.expenseIds.length;
  if (sourceCount === 0) throw new ValidationError('Select at least one eligible record for the batch.');

  return prisma.$transaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'accounting-batch.create');
    await assertCourierBatchPaymentEligible(tx, sourceIds.courierPaymentIds);
    const reference = await nextDocumentNumber(tx, 'ACCOUNTING_BATCH');
    const batch = await tx.accountingBatch.create({
      data: {
        reference,
        accountingPeriod: input.accountingPeriod,
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, reference: true },
    });

    const courierResult = sourceIds.courierPaymentIds.length === 0 ? { count: 0 } : await tx.courierPayment.updateMany({
      where: { id: { in: sourceIds.courierPaymentIds }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      data: { accountingBatchId: batch.id },
    });
    const inStoreResult = sourceIds.inStorePaymentIds.length === 0 ? { count: 0 } : await tx.inStorePayment.updateMany({
      where: { id: { in: sourceIds.inStorePaymentIds }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      data: { accountingBatchId: batch.id },
    });
    const expenseResult = sourceIds.expenseIds.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: sourceIds.expenseIds }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
      data: { accountingBatchId: batch.id },
    });
    if (courierResult.count !== sourceIds.courierPaymentIds.length || inStoreResult.count !== sourceIds.inStorePaymentIds.length || expenseResult.count !== sourceIds.expenseIds.length) {
      throw new ConflictError('One or more selected records are no longer eligible or have been assigned to another batch. Nothing was changed.');
    }

    for (const paymentId of [...sourceIds.courierPaymentIds].sort()) await refreshCourierPaymentSummary(tx, paymentId);
    for (const paymentId of [...sourceIds.inStorePaymentIds].sort()) await refreshInStorePaymentSummary(tx, paymentId);
    await refreshAccountingBatchSummary(tx, batch.id);
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_CREATED',
      entityType: 'AccountingBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      afterData: { accountingPeriod: input.accountingPeriod, ...sourceCounts(sourceIds) },
    });
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_SOURCES_ASSOCIATED',
      entityType: 'AccountingBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      afterData: sourceIds,
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'accounting-batch.create' }, data: { resultRef: batch.id } });
    }
    return batch;
  });
}

export async function finalizeAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string; profitLossAmount: string }> {
  requireBatchPermission(user, 'accounting_batches.finalize');
  const input = accountingBatchIdSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({ where: { id: input.batchId }, select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true } });
    if (!before) throw new NotFoundError('Accounting batch');
    if (before.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('This batch has already been accounted.');
    const sourceIds = await loadBatchSources(tx, before.id);
    if (!hasAnySource(sourceIds)) throw new ConflictError('This batch has no associated records to finalize.');
    await assertCourierBatchPaymentEligible(tx, sourceIds.courierPaymentIds);
    await lockBatchSourceRows(tx, before.id, sourceIds);

    for (const paymentId of sourceIds.courierPaymentIds) await refreshCourierPaymentSummary(tx, paymentId, { refreshBatch: false });
    for (const paymentId of sourceIds.inStorePaymentIds) await refreshInStorePaymentSummary(tx, paymentId, { refreshBatch: false });

    const expensesLocked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Expense" WHERE "accountingBatchId" = ${before.id} ORDER BY "id" FOR UPDATE
    `;
    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingPeriod: true,
        accountingStatus: true,
        courierPayments: { select: { id: true, accountingStatus: true, accountingBatchId: true, profitLossAmount: true } },
        inStorePayments: { select: { id: true, accountingStatus: true, accountingBatchId: true, profitLossAmount: true } },
        expenses: { select: { id: true, accountingStatus: true, accountingBatchId: true, amount: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('This batch was changed while finalization was in progress.');
    if (current.courierPayments.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED' || record.accountingBatchId !== current.id)
      || current.inStorePayments.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED' || record.accountingBatchId !== current.id)
      || current.expenses.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED' || record.accountingBatchId !== current.id)) {
      throw new ConflictError('Every linked record must still be Not Accounted and assigned to this batch. Nothing was finalized.');
    }
    if (current.courierPayments.length + current.inStorePayments.length + current.expenses.length === 0) {
      throw new ConflictError('This batch has no associated records to finalize.');
    }
    if (expensesLocked.length !== current.expenses.length) throw new ConflictError('The expense list changed while finalization was in progress.');

    const summary = summarizeSources(current.courierPayments, current.inStorePayments, current.expenses);
    const courierResult = current.courierPayments.length === 0 ? { count: 0 } : await tx.courierPayment.updateMany({
      where: { id: { in: current.courierPayments.map((record) => record.id) }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'ACCOUNTED' },
    });
    const inStoreResult = current.inStorePayments.length === 0 ? { count: 0 } : await tx.inStorePayment.updateMany({
      where: { id: { in: current.inStorePayments.map((record) => record.id) }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'ACCOUNTED' },
    });
    const expenseResult = current.expenses.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: current.expenses.map((record) => record.id) }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'ACCOUNTED' },
    });
    if (courierResult.count !== current.courierPayments.length || inStoreResult.count !== current.inStorePayments.length || expenseResult.count !== current.expenses.length) {
      throw new ConflictError('One or more source records changed during finalization. Nothing was finalized.');
    }

    const finalizedAt = new Date();
    const batchResult = await tx.accountingBatch.updateMany({
      where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' },
      data: {
        accountingStatus: 'ACCOUNTED',
        totalInStoreProfitLoss: summary.totalInStoreProfitLoss,
        totalCourierPaymentProfitLoss: summary.totalCourierPaymentProfitLoss,
        totalExpenses: summary.totalExpenses,
        profitLossAmount: summary.profitLossAmount,
        finalizedAt,
        finalizedById: user.id,
        finalizedByName: user.name,
      },
    });
    if (batchResult.count !== 1) throw new ConflictError('The batch was changed before it could be finalized.');
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_FINALIZED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      afterData: {
        accountingPeriod: current.accountingPeriod,
        finalizedAt: finalizedAt.toISOString(),
        finalizedById: user.id,
        ...summary,
        sourceCounts: { courierPayments: current.courierPayments.length, inStorePayments: current.inStorePayments.length, expenses: current.expenses.length },
      },
    });
    return { id: current.id, reference: current.reference, profitLossAmount: summary.profitLossAmount.toString() };
  });
}

export async function reverseAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string; released: BatchSources }> {
  requireBatchPermission(user, 'accounting_batches.revert');
  const input = reverseAccountingBatchSchema.parse(raw);
  if (input.confirmed !== true) throw new ValidationError('Confirm the accounting batch reversal.');
  return prisma.$transaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({ where: { id: input.batchId }, select: { id: true, reference: true, accountingStatus: true } });
    if (!before) throw new NotFoundError('Accounting batch');
    if (before.accountingStatus !== 'ACCOUNTED') throw new ConflictError('Only an Accounted batch can be reversed.');
    const sourceIds = await loadBatchSources(tx, before.id);
    await lockBatchSourceRows(tx, before.id, sourceIds);
    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingStatus: true,
        courierPayments: { select: { id: true, accountingStatus: true, accountingBatchId: true } },
        inStorePayments: { select: { id: true, accountingStatus: true, accountingBatchId: true } },
        expenses: { select: { id: true, accountingStatus: true, accountingBatchId: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'ACCOUNTED') throw new ConflictError('This batch was changed while reversal was in progress.');
    if (current.courierPayments.some((record) => record.accountingStatus !== 'ACCOUNTED' || record.accountingBatchId !== current.id)
      || current.inStorePayments.some((record) => record.accountingStatus !== 'ACCOUNTED' || record.accountingBatchId !== current.id)
      || current.expenses.some((record) => record.accountingStatus !== 'ACCOUNTED' || record.accountingBatchId !== current.id)) {
      throw new ConflictError('All source records must still be Accounted and assigned to this batch before reversal.');
    }

    const released: BatchSources = {
      courierPaymentIds: current.courierPayments.map((record) => record.id),
      inStorePaymentIds: current.inStorePayments.map((record) => record.id),
      expenseIds: current.expenses.map((record) => record.id),
    };
    const courierResult = released.courierPaymentIds.length === 0 ? { count: 0 } : await tx.courierPayment.updateMany({
      where: { id: { in: released.courierPaymentIds }, accountingStatus: 'ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
    });
    const inStoreResult = released.inStorePaymentIds.length === 0 ? { count: 0 } : await tx.inStorePayment.updateMany({
      where: { id: { in: released.inStorePaymentIds }, accountingStatus: 'ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
    });
    const expenseResult = released.expenseIds.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: released.expenseIds }, accountingStatus: 'ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
    });
    if (courierResult.count !== released.courierPaymentIds.length || inStoreResult.count !== released.inStorePaymentIds.length || expenseResult.count !== released.expenseIds.length) {
      throw new ConflictError('One or more source records could not be unlocked. Nothing was reversed.');
    }

    const revertedAt = new Date();
    const batchResult = await tx.accountingBatch.updateMany({
      where: { id: current.id, accountingStatus: 'ACCOUNTED' },
      data: {
        accountingStatus: 'NOT_ACCOUNTED',
        lastRevertedAt: revertedAt,
        lastRevertedById: user.id,
        lastRevertedByName: user.name,
        lastReversalReason: input.reason,
      },
    });
    if (batchResult.count !== 1) throw new ConflictError('The batch was changed before reversal could finish.');
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_REVERSED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      reason: input.reason,
      beforeData: { accountingStatus: 'ACCOUNTED' },
      afterData: { accountingStatus: 'NOT_ACCOUNTED', revertedAt: revertedAt.toISOString(), released },
    });
    return { id: current.id, reference: current.reference, released };
  });
}

export async function deleteAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  requireBatchPermission(user, 'accounting_batches.delete');
  const input = deleteAccountingBatchSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({ where: { id: input.batchId }, select: { id: true, reference: true, accountingStatus: true } });
    if (!before) throw new NotFoundError('Accounting batch');
    if (before.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('Accounted batches cannot be deleted.');
    const sourceIds = await loadBatchSources(tx, before.id);
    await lockBatchSourceRows(tx, before.id, sourceIds);
    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingStatus: true,
        courierPayments: { select: { id: true, accountingStatus: true } },
        inStorePayments: { select: { id: true, accountingStatus: true } },
        expenses: { select: { id: true, accountingStatus: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('Accounted batches cannot be deleted.');
    if (current.courierPayments.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED')
      || current.inStorePayments.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED')
      || current.expenses.some((record) => record.accountingStatus !== 'NOT_ACCOUNTED')) {
      throw new ConflictError('A batch with Accounted source records cannot be deleted.');
    }

    const released: BatchSources = {
      courierPaymentIds: current.courierPayments.map((record) => record.id),
      inStorePaymentIds: current.inStorePayments.map((record) => record.id),
      expenseIds: current.expenses.map((record) => record.id),
    };
    if (released.courierPaymentIds.length) {
      await tx.courierPayment.updateMany({ where: { id: { in: released.courierPaymentIds }, accountingBatchId: current.id, accountingStatus: 'NOT_ACCOUNTED' }, data: { accountingBatchId: null } });
    }
    if (released.inStorePaymentIds.length) {
      await tx.inStorePayment.updateMany({ where: { id: { in: released.inStorePaymentIds }, accountingBatchId: current.id, accountingStatus: 'NOT_ACCOUNTED' }, data: { accountingBatchId: null } });
    }
    if (released.expenseIds.length) {
      await tx.expense.updateMany({ where: { id: { in: released.expenseIds }, accountingBatchId: current.id, accountingStatus: 'NOT_ACCOUNTED' }, data: { accountingBatchId: null } });
    }
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_DELETED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      beforeData: { accountingStatus: current.accountingStatus, released },
    });
    const deleted = await tx.accountingBatch.deleteMany({ where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' } });
    if (deleted.count !== 1) throw new ConflictError('The batch changed before it could be deleted.');
    return { id: current.id, reference: current.reference };
  });
}
