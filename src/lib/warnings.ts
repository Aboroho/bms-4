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
  const [syncRequired, conflicts, pendingInspection, exchangeLinks] = await Promise.all([
    prisma.order.count({ where: { ...storeFilter, courierSyncStatus: 'REQUIRED' } }),
    prisma.order.count({ where: { ...storeFilter, courierStatus: 'UNKNOWN' } }),
    prisma.inventoryStockBalance.count({ where: { ...(storeIds ? { storeId: { in: storeIds } } : {}), pendingInspection: { gt: 0 } } }),
    prisma.exchangeLink.findMany({
      where: {
        status: { not: 'CANCELLED' },
        exchangeOrderId: { not: null },
        ...(storeIds ? { originalOrder: { is: { storeId: { in: storeIds } } } } : {}),
      },
      select: { quantity: true, goodsReceivedQuantity: true, goodsReceivedAt: true },
    }),
  ]);
  const exchangeNotReceived = exchangeLinks.filter((link) => {
    // Pre-counter historical receipts used goodsReceivedAt as a full receipt.
    const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
    return received < link.quantity;
  }).length;
  const warnings: OperationalWarning[] = [];
  if (syncRequired > 0) warnings.push({ code: 'COURIER_SYNC', label: 'Courier sync required', count: syncRequired, href: '/orders?flag=courier_sync', severity: 'WARNING' });
  if (conflicts > 0) warnings.push({ code: 'COURIER_CONFLICT', label: 'Courier status conflicts', count: conflicts, href: '/orders?flag=courier_conflict', severity: 'WARNING' });
  if (pendingInspection > 0) warnings.push({ code: 'PENDING_INSPECTION', label: 'Returns awaiting inspection', count: pendingInspection, href: '/orders?flag=pending_inspection', severity: 'WARNING' });
  if (exchangeNotReceived > 0) warnings.push({ code: 'EXCHANGE_NOT_RECEIVED', label: 'Exchanged goods not received', count: exchangeNotReceived, href: '/orders?flag=exchange_not_received', severity: 'WARNING' });
  return warnings;
}

export async function getInventoryWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  // Any negative bucket means the ledger diverged from physical stock.
  const negative = await prisma.inventoryStockBalance.count({
    where: {
      ...(storeIds ? { storeId: { in: storeIds } } : {}),
      OR: [{ onHand: { lt: 0 } }, { reserved: { lt: 0 } }, { damaged: { lt: 0 } }, { pendingInspection: { lt: 0 } }],
    },
  });
  if (negative > 0) {
    return [{ code: 'NEGATIVE_STOCK', label: 'Negative stock balances', count: negative, href: '/inventory?status=negative', severity: 'CRITICAL' }];
  }
  return [];
}
