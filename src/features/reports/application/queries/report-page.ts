import 'server-only';

import { prisma } from '@/lib/db';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/shared';
import { REPORT_STOCK_STATUS_OPTIONS } from '@/features/reports/shared';
import type { ReportFilterKey } from '@/features/reports/shared';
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

/** In-code option lists: these cost nothing to build, so they are always supplied. */
const CHANNEL_OPTIONS = [
  { value: 'FACEBOOK', label: 'Facebook' },
  { value: 'IN_STORE', label: 'In store' },
  { value: 'OTHER', label: 'Other' },
];

const MOVEMENT_TYPE_OPTIONS = [
  'PURCHASE_ORDER',
  'PURCHASE_RECEIPT',
  'PURCHASE_COMPLETION',
  'INVENTORY_TRANSFER',
  'INVENTORY_ADJUSTMENT',
  'ORDER_STATUS',
  'EXCHANGE',
  'REVERSAL',
  'REFERENCE_STOCK',
].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() }));

const PAYMENT_STATUS_OPTIONS = [
  { value: 'SETTLED', label: 'Settled' },
  { value: 'IN_PAYMENT', label: 'In payment' },
  { value: 'UNSETTLED', label: 'Unsettled' },
  { value: 'DIFFERENT', label: 'Has a difference' },
];

const RETURN_REASON_OPTIONS = [
  'CUSTOMER_REJECTED',
  'WRONG_SIZE',
  'DEFECTIVE',
  'WRONG_ITEM',
  'COURIER_RETURN',
  'OTHER',
].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() }));

/**
 * Filter values for the report bar. Loaded once per request and scoped: only
 * stores the user can see, and only the dimensions this report actually offers.
 * The shape matches the `FilterOptions` contract of the report filter bar.
 *
 * `required` is the report's own declared filter list from the catalogue. Only
 * the tables that actually back one of those filters are read: a report with no
 * category or brand filter no longer queries `Category` and `Brand` merely to
 * build dropdowns it will never render, and the same goes for `Supplier` and
 * `CourierAccount`. Before this, every report page — including `sales-by-date`,
 * which declares NO filters at all — paid for five reference-table reads.
 *
 * The returned object keeps every key, with an empty list for anything not
 * requested, so the `FilterOptions` contract and the filter bar are unchanged
 * for callers that do supply the full set (pass `required: null` for that).
 */
export async function filterOptions(storeIds: string[] | null, required?: readonly ReportFilterKey[] | null) {
  // `null`/undefined keeps the old behaviour: build every option list.
  const wants = (key: ReportFilterKey) => (required ? required.includes(key) : true);

  const [categories, brands, suppliers, stores, couriers] = await Promise.all([
    wants('category')
      ? prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    wants('brand')
      ? prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    wants('supplier')
      ? prisma.supplier.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    // The store scope is carried by the global bar, so the store list is always
    // built from the stores this user may actually see.
    prisma.store.findMany({ where: { isActive: true, deletedAt: null, ...(storeIds ? { id: { in: storeIds } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    wants('courier')
      ? prisma.courierAccount.findMany({ select: { provider: true }, orderBy: { provider: 'asc' } })
      : Promise.resolve([] as Array<{ provider: string }>),
  ]);
  return {
    channels: CHANNEL_OPTIONS,
    categories: categories.map((category) => ({ value: category.id, label: category.name })),
    brands: brands.map((brand) => ({ value: brand.id, label: brand.name })),
    statuses: Object.entries(INTERNAL_STATUS_LABELS).map(([value, label]) => ({ value, label: String(label) })),
    stockStatuses: REPORT_STOCK_STATUS_OPTIONS.map((option) => ({ ...option })),
    movementTypes: MOVEMENT_TYPE_OPTIONS,
    suppliers: suppliers.map((supplier) => ({ value: supplier.id, label: supplier.name })),
    couriers: couriers.map((courier) => ({ value: courier.provider, label: courier.provider })),
    paymentStatuses: PAYMENT_STATUS_OPTIONS,
    reasons: RETURN_REASON_OPTIONS,
    stores: stores.map((store) => ({ value: store.id, label: store.name })),
  };
}
