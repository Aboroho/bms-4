import 'server-only';

import { prisma } from '@/lib/db';

/**
 * Redisplays of unresolved, condition-driven warnings for list/detail screens.
 * Each warning is derived from live data, so it disappears automatically once
 * the underlying condition is resolved.
 */
export type OperationalWarning = {
  code: string;
  label: string;
  count: number;
  href: string;
  severity: 'WARNING' | 'CRITICAL';
};

export async function getOrderWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  const storeFilter = storeIds ? { storeId: { in: storeIds } } : {};
  const [syncRequired, conflicts, inReturnProcessing, exchangeLinks] = await Promise.all([
    prisma.order.count({ where: { ...storeFilter, courierSyncStatus: 'REQUIRED' } }),
    prisma.order.count({ where: { ...storeFilter, courierStatus: 'UNKNOWN' } }),
    // Returned units in transit are a line status, not a receipt sub-table.
    prisma.order.count({ where: { ...storeFilter, lines: { some: { status: 'RETURN_PROCESSING' } } } }),
    prisma.exchangeLink.findMany({
      where: {
        status: 'PROCESSING',
        exchangeOrderId: { not: null },
        ...(storeIds ? { originalOrder: { is: { storeId: { in: storeIds } } } } : {}),
      },
      select: { id: true },
    }),
  ]);
  const warnings: OperationalWarning[] = [];
  if (syncRequired > 0) warnings.push({ code: 'COURIER_SYNC', label: 'Courier sync required', count: syncRequired, href: '/orders?flag=courier_sync', severity: 'WARNING' });
  if (conflicts > 0) warnings.push({ code: 'COURIER_CONFLICT', label: 'Courier status conflicts', count: conflicts, href: '/orders?flag=courier_conflict', severity: 'WARNING' });
  if (inReturnProcessing > 0) warnings.push({ code: 'RETURN_IN_TRANSIT', label: 'Returns still in transit', count: inReturnProcessing, href: '/orders?flag=return_pending', severity: 'WARNING' });
  if (exchangeLinks.length > 0) warnings.push({ code: 'EXCHANGE_NOT_RECEIVED', label: 'Exchanged goods not received', count: exchangeLinks.length, href: '/orders?flag=exchange_not_received', severity: 'WARNING' });
  return warnings;
}

export async function getInventoryWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  // Any negative bucket means the ledger diverged from physical stock.
  const negative = await prisma.inventoryBalance.count({
    where: {
      ...(storeIds ? { storeId: { in: storeIds } } : {}),
      quantity: { lt: 0 },
    },
  });
  if (negative > 0) {
    return [{ code: 'NEGATIVE_STOCK', label: 'Negative stock balances', count: negative, href: '/inventory?status=negative', severity: 'CRITICAL' }];
  }
  return [];
}
