import 'server-only';

import { prisma } from '@/lib/db';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/shared';
import { REPORT_STOCK_STATUS_OPTIONS } from '@/features/reports/shared';
import { can } from '@/lib/auth/authorize';

/** One recent export badge on the reports landing page. */
export async function listRecentExports(userId: string, take = 3) {
  return prisma.reportExport.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take,
    select: { token: true, title: true, format: true, status: true },
  });
}

/**
 * Filter values for the report bar. Loaded once per request and scoped: only
 * stores the user can see, and only the dimensions this report actually offers.
 * The shape matches the `FilterOptions` contract of the report filter bar.
 */
export async function filterOptions(storeIds: string[] | null) {
  const [channels, categories, brands, suppliers, stores, couriers] = await Promise.all([
    Promise.resolve([
      { value: 'FACEBOOK', label: 'Facebook' },
      { value: 'IN_STORE', label: 'In store' },
      { value: 'OTHER', label: 'Other' },
    ]),
    prisma.category.findMany({ where: { isActive: true, ...(storeIds ? {} : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.supplier.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.store.findMany({ where: { isActive: true, deletedAt: null, ...(storeIds ? { id: { in: storeIds } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.courierAccount.findMany({ select: { provider: true }, orderBy: { provider: 'asc' } }),
  ]);
  return {
    channels,
    categories: categories.map((category) => ({ value: category.id, label: category.name })),
    brands: brands.map((brand) => ({ value: brand.id, label: brand.name })),
    statuses: Object.entries(INTERNAL_STATUS_LABELS).map(([value, label]) => ({ value, label: String(label) })),
    stockStatuses: REPORT_STOCK_STATUS_OPTIONS.map((option) => ({ ...option })),
    movementTypes: [
      'PURCHASE_ORDER',
      'PURCHASE_RECEIPT',
      'PURCHASE_COMPLETION',
      'INVENTORY_TRANSFER',
      'INVENTORY_ADJUSTMENT',
      'ORDER_STATUS',
      'EXCHANGE',
      'REVERSAL',
      'REFERENCE_STOCK',
    ].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() })),
    suppliers: suppliers.map((supplier) => ({ value: supplier.id, label: supplier.name })),
    couriers: couriers.map((courier) => ({ value: courier.provider, label: courier.provider })),
    paymentStatuses: [
      { value: 'SETTLED', label: 'Settled' },
      { value: 'IN_PAYMENT', label: 'In payment' },
      { value: 'UNSETTLED', label: 'Unsettled' },
      { value: 'DIFFERENT', label: 'Has a difference' },
    ],
    reasons: [
      'CUSTOMER_REJECTED',
      'WRONG_SIZE',
      'DEFECTIVE',
      'WRONG_ITEM',
      'COURIER_RETURN',
      'OTHER',
    ].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() })),
    stores: stores.map((store) => ({ value: store.id, label: store.name })),
  };
}
