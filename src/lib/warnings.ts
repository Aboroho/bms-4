import 'server-only';

import { prisma } from '@/lib/db';

/**
 * Condition-driven warnings for the dashboards.
 *
 * Every warning is derived from live data, so it clears itself the moment the
 * underlying condition is resolved — there is no acknowledged/cleared flag to
 * keep in sync. Each one maps to a bucket or a courier state that the policy
 * actually defines, not to a legacy status.
 */
export type OperationalWarning = {
  code: string;
  label: string;
  count: number;
  href: string;
  severity: 'WARNING' | 'CRITICAL';
};

export async function getOrderWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  const orderScope = storeIds ? { storeId: { in: storeIds } } : {};
  const lineStoreScope = storeIds ? { order: { storeId: { in: storeIds } } } : {};

  const [courierUnknown, lostInAir, returnsInFlight] = await Promise.all([
    // A booking exists but the courier never confirmed a status we understand.
    prisma.order.count({ where: { ...orderScope, courierStatus: 'UNKNOWN' } }),
    // Business-wide stock that went missing in transit.
    prisma.businessBalance.count({ where: { bucket: 'LOST_IN_AIR', quantity: { gt: 0 } } }),
    // Parcels physically on their way back and awaiting a decision.
    prisma.orderLine.count({
      where: { ...lineStoreScope, status: { in: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'] }, quantity: { gt: 0 } },
    }),
  ]);

  const warnings: OperationalWarning[] = [];
  if (returnsInFlight > 0) {
    warnings.push({
      code: 'RETURNS_IN_FLIGHT',
      label: 'Returns awaiting a decision',
      count: returnsInFlight,
      href: '/returns',
      severity: 'WARNING',
    });
  }
  if (courierUnknown > 0) {
    warnings.push({
      code: 'COURIER_CONFLICT',
      label: 'Courier status unknown',
      count: courierUnknown,
      href: '/orders?flag=courier_conflict',
      severity: 'WARNING',
    });
  }
  if (lostInAir > 0) {
    warnings.push({
      code: 'LOST_IN_AIR',
      label: 'Lost in air (purchases/transfers)',
      count: lostInAir,
      href: '/inventory?bucket=LOST_IN_AIR',
      severity: 'WARNING',
    });
  }
  return warnings;
}

export async function getInventoryWarnings(storeIds: string[] | null): Promise<OperationalWarning[]> {
  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  /*
   * A negative bucket means the ledger and physical stock disagree. The guard
   * columns stop illegal bucket/quantity combinations, but a store can still be
   * driven negative by an over-issue, so this stays a live check.
   */
  const [negativeStoreRows, negativeBusinessRows] = await Promise.all([
    prisma.storeBalance.count({ where: { ...scope, quantity: { lt: 0 } } }),
    prisma.businessBalance.count({ where: { quantity: { lt: 0 } } }),
  ]);
  const negative = negativeStoreRows + negativeBusinessRows;
  if (negative > 0) {
    return [{ code: 'NEGATIVE_STOCK', label: 'Negative stock balances', count: negative, href: '/inventory', severity: 'CRITICAL' }];
  }
  return [];
}
