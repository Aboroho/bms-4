import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import type { CourierPaymentUnmatchedRow } from '@/integrations/courier/types';

/** Read the latest saved unmatched snapshot without refreshing provider data on page load. */
export async function getCourierPaymentReconciliationDetails(paymentId: string): Promise<{
  matchedCount: number;
  totalOrderCount: number | null;
  hasSavedSnapshot: boolean;
  unmatchedRows: UnmatchedPaymentReference[];
  error: string | null;
}> {
  const stored = await prisma.courierPayment.findUnique({
    where: { id: paymentId },
    select: {
      provider: true,
      matchedOrderCount: true,
      totalOrderCount: true,
      unmatchedOrderCount: true,
      unmatchedRows: true,
      accountingStatus: true,
    },
  });
  if (!stored) throw new NotFoundError('Courier payment');
  const unmatchedRows = parsePersistedUnmatchedRows(stored.unmatchedRows);
  let error: string | null = null;
  if (stored.accountingStatus === 'ACCOUNTED') {
    error = 'This payment is Accounted; only its saved unmatched details are shown and they cannot be refreshed.';
  } else if (stored.provider === 'manual') {
    error = 'This payment was entered manually and has no courier payment detail snapshot.';
  } else if ((stored.unmatchedOrderCount ?? 0) > 0 && unmatchedRows.length === 0) {
    error = 'Unmatched details were not saved for this older payment. Resync to fetch and save the current courier details.';
  } else if (stored.unmatchedRows === null && stored.totalOrderCount === null) {
    error = 'Courier detail has not been synchronized yet. Resync to fetch and save unmatched details.';
  }
  return {
    matchedCount: stored.matchedOrderCount ?? 0,
    totalOrderCount: stored.totalOrderCount,
    hasSavedSnapshot: stored.unmatchedRows !== null,
    unmatchedRows,
    error,
  };
}

export type UnmatchedPaymentReference = CourierPaymentUnmatchedRow;

function jsonString(value: Prisma.JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function parsePersistedUnmatchedRows(value: Prisma.JsonValue | null): UnmatchedPaymentReference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    return [{
      invoice: jsonString(entry.invoice),
      consignmentId: jsonString(entry.consignmentId),
      customerName: jsonString(entry.customerName),
      customerPhone: jsonString(entry.customerPhone),
      codAmount: jsonString(entry.codAmount),
      collectedAmount: jsonString(entry.collectedAmount),
      deliveryCharge: jsonString(entry.deliveryCharge),
      codCharge: jsonString(entry.codCharge),
      totalReceived: jsonString(entry.totalReceived),
      reason: jsonString(entry.reason) ?? 'No unmatched reason was saved.',
    }];
  });
}
