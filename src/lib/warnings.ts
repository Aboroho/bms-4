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
  const [syncRequired, conflicts, lineResolution, pendingInspection, exchangeNotReceived] = await Promise.all([
    prisma.order.count({ where: { ...storeFilter, courierSyncStatus: 'REQUIRED', internalStatus: { notIn: ['DELIVERED', 'CANCELLED'] } } }),
    prisma.order.count({ where: { ...storeFilter, courierStatus: 'UNKNOWN', internalStatus: { notIn: ['DELIVERED', 'CANCELLED'] } } }),
    prisma.order.count({ where: { ...storeFilter, lineResolutionNeeded: true } }),
    prisma.inventoryStockBalance.count({ where: { ...(storeIds ? { storeId: { in: storeIds } } : {}), pendingInspection: { gt: 0 } } }),
    prisma.exchangeLink.count({ where: { status: 'EXCHANGED', originalOrder: storeFilter } }),
  ]);
  const warnings: OperationalWarning[] = [];
  if (syncRequired > 0) warnings.push({ code: 'COURIER_SYNC', label: 'Courier sync required', count: syncRequired, href: '/orders?flag=courier_sync', severity: 'WARNING' });
  if (conflicts > 0) warnings.push({ code: 'COURIER_CONFLICT', label: 'Courier status conflicts', count: conflicts, href: '/orders?flag=courier_conflict', severity: 'WARNING' });
  if (lineResolution > 0) warnings.push({ code: 'LINE_RESOLUTION', label: 'Line resolution needed', count: lineResolution, href: '/orders?flag=line_resolution', severity: 'WARNING' });
  if (pendingInspection > 0) warnings.push({ code: 'PENDING_INSPECTION', label: 'Returns awaiting inspection', count: pendingInspection, href: '/inventory?status=pending_inspection', severity: 'WARNING' });
  if (exchangeNotReceived > 0) warnings.push({ code: 'EXCHANGE_NOT_RECEIVED', label: 'Exchanged goods not received', count: exchangeNotReceived, href: '/orders?flag=exchange_not_received', severity: 'WARNING' });
  return warnings;
}

export async function getInventoryWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  const storeFilter = storeIds ? { storeId: { in: storeIds } } : {};
  const negative = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT COUNT(*) n FROM InventoryStockBalance
    WHERE onHand - reserved < 0 ${storeIds ? prisma.$queryRaw`AND storeId IN (${storeIds.join(',')})` : prisma.$queryRaw``}
  `.catch(() => [{ n: BigInt(0) }]);
  if (Number(negative[0]?.n ?? 0) > 0) {
    return [{ code: 'NEGATIVE_STOCK', label: 'Negative stock balances', count: Number(negative[0].n), href: '/inventory?status=negative', severity: 'CRITICAL' }];
  }
  void storeFilter;
  return [];
}
