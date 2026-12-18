import 'server-only';

import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { getStoreContext, requireActiveStore, requireStoreAccess, type SessionUser } from '@/lib/auth/session';
import { canSeeProfit, runReport, type ReportFilters } from '@/features/reports/engine';
import { REPORTS, REPORT_CATEGORIES, REPORT_RANGE_PRESETS, REPORT_STOCK_STATUS_OPTIONS, reportBySlug } from '@/features/reports/catalogue';
import { parseFilters, listExports } from '@/features/reports/export-jobs';
import { LINE_STATUS_FILTERS, STATUS_ORDER } from '@/features/orders/status-rules';
import { PURCHASE_STATUS_FILTERS } from '@/features/purchases/status';
import { defaultReportRange } from '@/lib/dates';
import { getInventoryOverview } from '@/features/inventory/stock-list';
import { getAvailability } from '@/features/inventory/service';
import { getAdjustment, listAdjustments } from '@/features/inventory/adjustments';
import { recentMovements } from '@/features/inventory/movements';
import {
  getTransferDetail,
  listTransfers,
  transferAvailability,
  transferStoreOptions,
} from '@/features/inventory/transfers';
import { listProducts, getCatalogueOptions } from '@/features/catalogue/queries';
import { getProductDetail } from '@/features/catalogue/service';
import { orderProfitDetail } from '@/features/reports/order-profit';
import { listOrders, orderStatusCountsFor, getOrderDetail } from '@/features/orders/service';
import { getReturnContext, getExchangeDraft, listReturns } from '@/features/returns/service';
import { listPurchases, getPurchaseDetail } from '@/features/purchases/service';
import { purchasePickerFilters } from '@/features/purchases/picker';
import { listCustomers, getCustomer } from '@/features/customers/service';
import { listSuppliers, activeSupplierOptions, getSupplier } from '@/features/suppliers/service';
import {
  getCourierPayment,
  listCourierPayments,
  matchableOrders,
  paymentProviders,
  paymentQuickCounts,
  unsettledSummary,
} from '@/features/payments/service';
import { listUsers, listRoles, listStores, listEmployees } from '@/features/admin/service';
import { listCatalogueSettings } from '@/features/settings/service';
import { getCourierSettings, recentCourierEvents, demoParcelsAwaitingEvent } from '@/features/courier/service';
import { getSettings } from '@/lib/settings';
import { listNotifications } from '@/lib/notifications';
import { getOrderWarnings, getInventoryWarnings } from '@/lib/warnings';
import { needsCourierSetup } from '@/integrations/courier';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';
import { requireApiPermission, requireAnyApiPermission } from '@/lib/api/http';
import { ForbiddenError, NotFoundError } from '@/lib/errors';

const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function pageParams(url: URL, defaultSize = 25) {
  return pageSchema.parse({
    page: url.searchParams.get('page') ?? undefined,
    pageSize: url.searchParams.get('pageSize') ?? defaultSize,
  });
}

function text(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim();
  return value ? value : undefined;
}

function enumText<const Values extends readonly string[]>(
  url: URL,
  key: string,
  values: Values,
  options: { any?: boolean } = {},
): Values[number] | undefined {
  const value = text(url, key);
  if (!value || (options.any && value.toLowerCase() === 'any')) return undefined;
  if (!values.includes(value)) {
    throw new z.ZodError([{ code: 'custom', path: [key], message: `Unsupported ${key}: ${value}` }]);
  }
  return value as Values[number];
}

function dateText(url: URL, key: string): string | undefined {
  const value = text(url, key);
  if (!value) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new z.ZodError([{ code: 'custom', path: [key], message: `Use a valid YYYY-MM-DD date for ${key}.` }]);
  }
  return value;
}

const COURIER_STATUSES = ['NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN'] as const;
const SETTLEMENT_STATUSES = ['NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED'] as const;
const ORDER_CHANNELS = ['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE'] as const;
const ORDER_FLAGS = ['courier_sync', 'courier_conflict', 'exchange_not_received', 'return_pending', 'delivery_attention'] as const;
const TRANSFER_STATUSES = ['POSTED', 'REVERSED'] as const;
const CUSTOMER_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
const PAYMENT_STATUSES = ['UNPAID', 'UNVERIFIED', 'PAID', 'PARTIAL', 'CANCELLED_PAYMENT'] as const;

function requiredText(url: URL, key: string): string {
  const value = text(url, key);
  if (!value) throw new z.ZodError([{ code: 'custom', path: [key], message: `${key} is required` }]);
  return value;
}

function listParam(url: URL, key: string): string[] {
  return url.searchParams.getAll(key).flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
}

/**
 * Uses the existing store switcher for cookie clients; an explicit query
 * selector can only narrow that scope and is checked against the assigned
 * stores. Non-admin users can never widen their scope to "all".
 */
async function scopedStoreContext(user: SessionUser, url: URL, key: 'store' | 'storeId' = 'storeId') {
  const base = await getStoreContext();
  const requested = url.searchParams.get(key);
  if (requested === 'all') {
    if (!user.isAdministrator) throw new ForbiddenError('Only an administrator can view all stores.');
    return { ...base, activeStoreId: 'all', isAllStores: true };
  }
  if (requested) {
    const allowed = base.stores.some((store) => store.id === requested);
    if (!allowed) throw new ForbiddenError('You do not have access to that store.');
    return { ...base, activeStoreId: requested, isAllStores: false };
  }
  if (!base.isAllStores && !base.activeStoreId) throw new ForbiddenError('No active store is assigned to this account.');
  return base;
}

function canViewCosts(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('costs.view');
}

function canViewOrderHistory(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('orders.view');
}

function stripFields(value: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const result = { ...value };
  for (const field of fields) delete result[field];
  return result;
}

function redactPurchaseCosts(purchase: unknown): unknown {
  if (!purchase || typeof purchase !== 'object') return purchase;
  const record = purchase as Record<string, unknown>;
  const result = stripFields(record, ['declaredTotal', 'extraCharge']);
  if (Array.isArray(record.lines)) {
    result.lines = record.lines.map((line: unknown) => {
      if (!line || typeof line !== 'object') return line;
      const lineRecord = line as Record<string, unknown>;
      const cleanLine = stripFields(lineRecord, ['unitCost', 'plannedUnitCost']);
      const stockItem = lineRecord.stockItem;
      if (stockItem && typeof stockItem === 'object') {
        const stockRecord = stockItem as Record<string, unknown>;
        const cleanStock = { ...stockRecord };
        if (stockRecord.variant && typeof stockRecord.variant === 'object') {
          cleanStock.variant = stripFields(stockRecord.variant as Record<string, unknown>, ['cost', 'purchaseCost']);
        }
        if (stockRecord.product && typeof stockRecord.product === 'object') {
          cleanStock.product = stripFields(stockRecord.product as Record<string, unknown>, ['cost', 'purchaseCost']);
        }
        cleanLine.stockItem = cleanStock;
      }
      return cleanLine;
    });
  }
  if (Array.isArray(record.receipts)) {
    result.receipts = record.receipts.map((receipt: unknown) => {
      if (!receipt || typeof receipt !== 'object') return receipt;
      const receiptRecord = receipt as Record<string, unknown>;
      return {
        ...receiptRecord,
        ...(Array.isArray(receiptRecord.lines)
          ? {
              lines: receiptRecord.lines.map((line: unknown) =>
                line && typeof line === 'object'
                  ? stripFields(line as Record<string, unknown>, ['unitCost', 'actualUnitCost', 'lineTotal'])
                  : line,
              ),
            }
          : {}),
      };
    });
  }
  return result;
}

const COST_AUDIT_FIELDS = new Set([
  'cost',
  'purchasecost',
  'previouscost',
  'newcost',
  'plannedunitcost',
  'actualunitcost',
  'averagecost',
  'unitcost',
  'productcostsnapshot',
  'productcost',
  'stockvalue',
  'inventoryvalue',
  'declaredtotal',
  'extracharge',
]);

function redactAuditData(value: unknown, activityModule: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => redactAuditData(entry, activityModule));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => {
        const normalized = key.toLowerCase();
        return !COST_AUDIT_FIELDS.has(normalized) && !(activityModule === 'purchases' && normalized === 'linetotal');
      })
      .map(([key, entry]) => [key, redactAuditData(entry, activityModule)]),
  );
}

function redactAuditRow<T extends { module: string; beforeData: unknown; afterData: unknown }>(row: T): T {
  return {
    ...row,
    beforeData: redactAuditData(row.beforeData, row.module),
    afterData: redactAuditData(row.afterData, row.module),
  };
}

function orderStatuses(url: URL): string[] {
  const statuses = listParam(url, 'status');
  for (const status of statuses) {
    if (status !== 'ALL' && !STATUS_ORDER.includes(status as (typeof STATUS_ORDER)[number])) {
      throw new z.ZodError([{ code: 'custom', path: ['status'], message: `Unsupported order status: ${status}` }]);
    }
  }
  return statuses.filter((status) => status !== 'ALL');
}

async function ordersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'orders.view');
  const context = await scopedStoreContext(user, url);
  const { page, pageSize } = pageParams(url, 25);
  const statuses = orderStatuses(url);
  const isExchange = text(url, 'exchange');
  if (isExchange && isExchange !== 'yes' && isExchange !== 'no') {
    throw new z.ZodError([{ code: 'custom', path: ['exchange'], message: 'Use yes or no.' }]);
  }
  const rawCourierFilter = text(url, 'courier');
  const courierFilter = rawCourierFilter?.toLowerCase() === 'any' ? undefined : rawCourierFilter;
  const rawHoldEnd = text(url, 'holdEnd')?.toLowerCase();
  if (rawHoldEnd && !['1', '0', 'true', 'false'].includes(rawHoldEnd)) {
    throw new z.ZodError([{ code: 'custom', path: ['holdEnd'], message: 'Use true or false for holdEnd.' }]);
  }
  const explicitCourierStatus = enumText(url, 'courierStatus', COURIER_STATUSES, { any: true });
  const courierAliasIsStatus = Boolean(courierFilter && COURIER_STATUSES.includes(courierFilter as (typeof COURIER_STATUSES)[number]));
  const filters = {
    q: text(url, 'q'),
    statuses: statuses.length ? statuses as never[] : undefined,
    lineStatus: enumText(url, 'lineStatus', LINE_STATUS_FILTERS) as never,
    courierStatus: explicitCourierStatus ?? (courierAliasIsStatus ? courierFilter : undefined),
    settlement: enumText(url, 'settlement', SETTLEMENT_STATUSES, { any: true }),
    channel: enumText(url, 'channel', ORDER_CHANNELS, { any: true }),
    customerName: text(url, 'customerName'),
    phone: text(url, 'phone'),
    courierProvider: text(url, 'courierProvider') ?? (courierFilter && !courierAliasIsStatus ? courierFilter : undefined),
    paymentStatus: enumText(url, 'paymentStatus', ['PENDING', 'UNPAID', 'PAID'] as const, { any: true })
      ?? enumText(url, 'payment', ['PENDING', 'UNPAID', 'PAID'] as const, { any: true }),
    product: text(url, 'product'),
    isExchange: isExchange as 'yes' | 'no' | undefined,
    preorderAvailability: enumText(url, 'preorderAvailability', ['AVAILABLE', 'UNAVAILABLE'] as const, { any: true }),
    district: text(url, 'district'),
    from: dateText(url, 'from'),
    to: dateText(url, 'to'),
    holdByDate: dateText(url, 'holdByDate'),
    holdEnd: rawHoldEnd === '1' || rawHoldEnd === 'true',
    flag: enumText(url, 'flag', ORDER_FLAGS),
    storeId: context.isAllStores ? null : context.activeStoreId,
  };
  const id = text(url, 'id');
  if (id) {
    // Authorize against the live relational store assignment, never a cached
    // order-detail projection.
    const access = await prisma.order.findUnique({ where: { id }, select: { storeId: true } });
    if (!access) throw new NotFoundError('Order');
    await requireStoreAccess(access.storeId, user);
    const order = await getOrderDetail(id);
    if (canViewCosts(user)) return order;
    return {
      ...order,
      lines: order.lines.map((line) =>
        stripFields(line as unknown as Record<string, unknown>, ['productCostSnapshot']),
      ),
      activityLogs: order.activityLogs.map((entry) => redactAuditRow(entry)),
    };
  }
  const [{ rows, total }, counts] = await Promise.all([
    listOrders({ ...filters, page, pageSize }),
    orderStatusCountsFor(filters),
  ]);
  return { rows, total, page, pageSize, statusCounts: counts };
}

async function productsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'products.view');
  const id = text(url, 'id');
  if (id) {
    const [product, context] = await Promise.all([getProductDetail(id, user), scopedStoreContext(user, url, 'store')]);
    const scopedStores = context.isAllStores
      ? context.stores
      : context.stores.filter((store) => store.id === context.activeStoreId);
    const scopedStoreIds = scopedStores.map((store) => store.id);
    // Nine-bucket ledger read per store through the inventory service (policy §9).
    const stockItemIds = product.stockItems.map((item) => item.id);
    const availabilityByStore = await Promise.all(
      scopedStores.map(async (store) => ({ store, availability: await getAvailability(store.id, stockItemIds) })),
    );
    const balances = product.stockItems.flatMap((item) => {
      const storeRows = availabilityByStore.map(({ store, availability }) => {
        const balance = availability.get(item.id);
        return {
          stockItemId: item.id,
          storeId: store.id,
          storeName: store.name,
          onHand: balance?.onHand ?? 0,
          booked: balance?.booked ?? 0,
          available: balance?.available ?? 0,
          damaged: balance?.damaged ?? 0,
          incomingTransit: balance?.incomingTransit ?? 0,
          outgoingTransit: balance?.outgoingTransit ?? 0,
          complete: balance?.complete ?? 0,
          lost: balance?.lost ?? 0,
          isBusinessWideTotal: false,
          isAggregateTotal: false,
        };
      });
      const total = storeRows.reduce((sum, balance) => ({
        onHand: sum.onHand + balance.onHand,
        booked: sum.booked + balance.booked,
        available: sum.available + balance.available,
        damaged: sum.damaged + balance.damaged,
        incomingTransit: sum.incomingTransit + balance.incomingTransit,
        outgoingTransit: sum.outgoingTransit + balance.outgoingTransit,
        complete: sum.complete + balance.complete,
        lost: sum.lost + balance.lost,
      }), { onHand: 0, booked: 0, available: 0, damaged: 0, incomingTransit: 0, outgoingTransit: 0, complete: 0, lost: 0 });
      return [...storeRows, {
        stockItemId: item.id,
        storeId: `total:${item.id}`,
        storeName: context.isAllStores ? 'Business-wide total' : 'Selected-store total',
        ...total,
        isBusinessWideTotal: context.isAllStores,
        isAggregateTotal: true,
      }];
    });
    const scopedBalances = balances.filter((balance) => !balance.isAggregateTotal);
    const canViewMovements = user.isAdministrator || user.permissions.has('inventory.movements.view');
    const movements = canViewMovements
      ? await prisma.inventoryMovement.findMany({
          where: {
            stockItemId: { in: stockItemIds },
            OR: [{ sourceStoreId: { in: scopedStoreIds } }, { destinationStoreId: { in: scopedStoreIds } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 30,
          select: {
            id: true,
            movementType: true,
            quantity: true,
            sourceBucket: true,
            destinationBucket: true,
            reason: true,
            referenceNumber: true,
            createdAt: true,
            sourceStore: { select: { name: true } },
            destinationStore: { select: { name: true } },
            stockItem: { select: { sku: true } },
            actorName: true,
          },
        })
      : [];
    return {
      product,
      balances,
      scopedBalances,
      totalStock: scopedBalances.reduce((sum, balance) => sum + balance.onHand, 0),
      movements,
    };
  }
  const context = await scopedStoreContext(user, url);
  const paging = pageParams(url, 20);
  const status = text(url, 'status') ?? 'ALL';
  const type = text(url, 'type') ?? 'ALL';
  const stock = text(url, 'stock') ?? 'ALL';
  const params = z.object({
    status: z.enum(['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED']).default('ALL'),
    type: z.enum(['ALL', 'REGULAR', 'VARIANT']).default('ALL'),
    stock: z.enum(['ALL', 'IN_STOCK', 'LOW', 'OUT']).default('ALL'),
  }).parse({ status, type, stock });
  const result = await listProducts({
    q: text(url, 'q'),
    categoryId: text(url, 'categoryId'),
    brandId: text(url, 'brandId'),
    ...params,
    storeId: context.isAllStores ? null : context.activeStoreId,
    ...paging,
  });
  return {
    ...result,
    rows: result.rows.map((row) =>
      canViewCosts(user)
        ? row
        : stripFields(row as unknown as Record<string, unknown>, ['purchaseCost']),
    ),
    page: paging.page,
    pageSize: paging.pageSize,
  };
}

async function inventoryQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.view');
  const context = await scopedStoreContext(user, url, 'store');
  const paging = pageParams(url, 30);
  const storeId = context.isAllStores ? null : context.activeStoreId;
  const result = await getInventoryOverview({
    storeId,
    stores: context.stores.map(({ id, name }) => ({ id, name })),
    storeTotalLabel: user.isAdministrator ? 'Business-wide total' : 'Visible-store total',
    q: text(url, 'q'),
    categoryId: text(url, 'categoryId'),
    brandId: text(url, 'brandId'),
    stockStatus: enumText(url, 'stockStatus', ['ALL', 'NORMAL', 'LOW', 'OUT', 'NEGATIVE'] as const, { any: true }),
    ...paging,
    includeValue: canViewCosts(user),
  });
  return { ...result, page: paging.page, pageSize: paging.pageSize, activeStoreId: storeId ?? 'all' };
}

async function inventoryAdjustmentsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.view');
  const id = text(url, 'id');
  if (id) {
    const detail = await getAdjustment(id);
    await requireStoreAccess(detail.storeId, user);
    return detail;
  }
  const context = await scopedStoreContext(user, url, 'store');
  const paging = pageParams(url, 25);
  return {
    ...(await listAdjustments({
      storeId: context.isAllStores ? null : context.activeStoreId,
      q: text(url, 'q'),
      status: enumText(url, 'status', ['DRAFT', 'POSTED', 'REVERSED'] as const),
      ...paging,
    })),
    ...paging,
  };
}

async function inventoryMovementsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'inventory.movements.view');
  const storeId = requiredText(url, 'storeId');
  const stockItemId = requiredText(url, 'stockItemId');
  await requireActiveStore(storeId, user);
  const take = z.coerce.number().int().min(1).max(100).default(10).parse(url.searchParams.get('take') ?? undefined);
  return recentMovements(stockItemId, take, storeId);
}

/** Transfer counts per status across the stores the caller can see. */
async function transferStatusCounts(storeIds: string[]): Promise<Record<string, number>> {
  const groups = await prisma.transfer.groupBy({
    by: ['status'],
    where: { OR: [{ fromStoreId: { in: storeIds } }, { toStoreId: { in: storeIds } }] },
    _count: { _all: true },
  });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}

async function transfersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'transfers.view');
  const id = text(url, 'id');
  if (id) {
    const transfer = await getTransferDetail(id);
    if (!user.isAdministrator && !user.storeIds.includes(transfer.fromStoreId) && !user.storeIds.includes(transfer.toStoreId)) {
      throw new ForbiddenError('You do not have access to this transfer.');
    }
    return transfer;
  }
  const context = await scopedStoreContext(user, url);
  const storeIds = context.isAllStores ? context.stores.map((store) => store.id) : [context.activeStoreId];
  const paging = pageParams(url, 20);
  const status = enumText(url, 'status', ['ALL', ...TRANSFER_STATUSES] as const);
  const [list, statusCounts] = await Promise.all([
    listTransfers({ storeIds, q: text(url, 'q'), status: status === 'ALL' ? undefined : status, ...paging }),
    transferStatusCounts(storeIds),
  ]);
  return { ...list, ...paging, statusCounts };
}

async function transferAvailabilityQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'transfers.create');
  const storeId = requiredText(url, 'storeId');
  await requireActiveStore(storeId, user);
  const stockItemIds = listParam(url, 'stockItemId');
  if (stockItemIds.length > 200) throw new z.ZodError([{ code: 'custom', path: ['stockItemId'], message: 'At most 200 stockItemId values are allowed.' }]);
  return transferAvailability(storeId, stockItemIds);
}

async function purchasesQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'purchases.view');
  const id = text(url, 'id');
  if (id) {
    const purchase = await getPurchaseDetail(id, user);
    return canViewCosts(user) ? purchase : redactPurchaseCosts(purchase);
  }
  const context = await scopedStoreContext(user, url);
  const paging = pageParams(url, 20);
  const result = await listPurchases({
    q: text(url, 'q'),
    status: enumText(url, 'status', ['ALL', ...PURCHASE_STATUS_FILTERS] as const) as never,
    vendorId: text(url, 'vendorId'),
    storeId: context.isAllStores ? null : context.activeStoreId,
    ...paging,
  });
  return {
    ...result,
    rows: canViewCosts(user)
      ? result.rows
      : result.rows.map((row) => stripFields(row as unknown as Record<string, unknown>, ['declaredTotal', 'extraCharge'])),
    ...paging,
  };
}

async function customersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'customers.view');
  const id = text(url, 'id');
  if (id) {
    const customer = await getCustomer(id);
    if (!canViewOrderHistory(user)) {
      return { customer: { ...customer, orderCount: null, lastOrderAt: null }, orders: [] };
    }
    const context = await scopedStoreContext(user, url, 'store');
    const orderWhere: Prisma.OrderWhereInput = {
      customerId: id,
      ...(context.isAllStores ? {} : { storeId: context.activeStoreId }),
    };
    const [orders, orderCount, latestOrder] = await Promise.all([
      prisma.order.findMany({
        where: orderWhere,
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: { id: true, code: true, status: true, customerCollectable: true, createdAt: true, store: { select: { name: true } } },
      }),
      prisma.order.count({ where: orderWhere }),
      prisma.order.findFirst({ where: orderWhere, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ]);
    return {
      customer: { ...customer, orderCount, lastOrderAt: latestOrder?.createdAt ?? null },
      orders,
    };
  }
  const paging = pageParams(url, 25);
  const result = await listCustomers({
    q: text(url, 'q'),
    filterName: text(url, 'name'),
    filterPhone: text(url, 'phone'),
    status: enumText(url, 'status', ['ALL', ...CUSTOMER_STATUSES] as const) as never,
    activity: enumText(url, 'activity', ['ACTIVE_30', 'ACTIVE_90', 'STALE_90', 'NEVER'] as const),
    from: dateText(url, 'from'),
    to: dateText(url, 'to'),
    ...paging,
  });
  return { ...result, ...paging };
}

async function suppliersQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'suppliers.view');
  const id = text(url, 'id');
  if (id) {
    const supplier = await getSupplier(id);
    if (canViewCosts(user)) return supplier;
    return {
      ...supplier,
      purchases: supplier.purchases.map((purchase) =>
        stripFields(purchase as unknown as Record<string, unknown>, ['declaredTotal']),
      ),
    };
  }
  return listSuppliers({ q: text(url, 'q'), status: (enumText(url, 'status', ['ALL', 'ACTIVE', 'ARCHIVED'] as const) ?? 'ALL') as never });
}

async function paymentsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'payments.view');
  const id = text(url, 'id');
  if (id) return getCourierPayment(id);
  const paging = pageParams(url, 20);
  const [result, providers, quickCounts] = await Promise.all([
    listCourierPayments({
      q: text(url, 'q'),
      provider: text(url, 'provider'),
      status: enumText(url, 'status', PAYMENT_STATUSES),
      method: text(url, 'method'),
      matching: enumText(url, 'matching', ['unmatched', 'matched'] as const),
      discrepancy: enumText(url, 'discrepancy', ['any'] as const),
      quick: enumText(url, 'quick', ['UNVERIFIED', 'UNPAID', 'PAID', 'WARNINGS'] as const, { any: true }),
      createdFrom: dateText(url, 'createdFrom'),
      createdTo: dateText(url, 'createdTo'),
      paidFrom: dateText(url, 'paidFrom'),
      paidTo: dateText(url, 'paidTo'),
      ...paging,
    }),
    paymentProviders(),
    paymentQuickCounts(),
  ]);
  return { ...result, ...paging, providers, quickCounts };
}

function reportFilters(url: URL, storeIds: string[] | null): ReportFilters {
  return {
    ...parseFilters(url.searchParams.toString()),
    storeIds,
    channel: text(url, 'channel') ?? null,
    categoryId: text(url, 'categoryId') ?? text(url, 'category') ?? null,
    brandId: text(url, 'brandId') ?? text(url, 'brand') ?? null,
    status: text(url, 'status') ?? null,
    stockStatus: text(url, 'stockStatus') ?? null,
    movementType: text(url, 'movementType') ?? null,
    supplierId: text(url, 'supplierId') ?? text(url, 'supplier') ?? null,
    courier: text(url, 'courier') ?? null,
    paymentStatus: text(url, 'paymentStatus') ?? null,
    reason: text(url, 'reason') ?? null,
    groupBy: (text(url, 'groupBy') as ReportFilters['groupBy']) ?? null,
  };
}

async function reportQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'reports.view');
  const slug = text(url, 'slug') ?? 'sales-by-date';
  const definition = reportBySlug(slug);
  if (!definition) throw new NotFoundError('Report');
  if (definition.needsProfit && !canSeeProfit(user)) {
    throw new ForbiddenError('Profit and loss figures need the reports.profit permission.');
  }
  if (slug === 'purchase-costs' && !canViewCosts(user)) {
    throw new ForbiddenError('Purchase-cost detail needs the costs.view permission.');
  }
  const context = await scopedStoreContext(user, url, 'store');
  const requestedStore = text(url, 'store');
  const storeIds = requestedStore && requestedStore !== 'all'
    ? [context.activeStoreId]
    : context.isAllStores
      ? null
      : [context.activeStoreId];
  const defaults = defaultReportRange();
  const range = z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(defaults.from),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(defaults.to),
  }).parse({
    from: url.searchParams.get('from') ?? undefined,
    to: url.searchParams.get('to') ?? undefined,
  });
  const result = await runReport(user, slug, reportFilters(url, storeIds), range);
  if (!result) throw new ForbiddenError('That report is not available to this user.');
  return result;
}

async function reportOptionsQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'reports.view');
  const context = await scopedStoreContext(user, url, 'store');
  const storeIds = context.isAllStores ? null : [context.activeStoreId];
  const [categories, brands, suppliers, stores, couriers] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.supplier.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.store.findMany({ where: { isActive: true, ...(storeIds ? { id: { in: storeIds } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.courierAccount.findMany({ select: { provider: true }, orderBy: { provider: 'asc' } }),
  ]);
  return {
    categories,
    brands,
    suppliers,
    stores,
    couriers: couriers.map(({ provider }) => provider),
    reports: REPORTS,
    reportCategories: REPORT_CATEGORIES,
    rangePresets: REPORT_RANGE_PRESETS,
    orderStatuses: INTERNAL_STATUS_LABELS,
    stockStatuses: REPORT_STOCK_STATUS_OPTIONS.map(({ value }) => value),
    paymentStatuses: ['SETTLED', 'IN_PAYMENT', 'UNSETTLED', 'DIFFERENT'],
  };
}

async function overviewQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'orders.view');
  const context = await scopedStoreContext(user, url);
  const storeIds = context.isAllStores ? null : [context.activeStoreId];
  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  const [newOrders, toDispatch, awaitingSettlement, products, recentOrders, orderWarnings, inventoryWarnings, courierUnconfigured] = await Promise.all([
    prisma.order.count({ where: { ...scope, status: { in: ['PENDING', 'ON_HOLD', 'PRE_ORDER', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, status: { in: ['CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, courierStatus: { in: ['BOOKED', 'IN_TRANSIT', 'DELIVERED'] }, settlementStatus: { notIn: ['SETTLED', 'NOT_APPLICABLE'] } } }),
    prisma.product.count({ where: { archivedAt: null } }),
    prisma.order.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: {
        id: true,
        code: true,
        customerName: true,
        customerCollectable: true,
        status: true,
        courierStatus: true,
        settlementStatus: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
    getOrderWarnings(storeIds),
    getInventoryWarnings(storeIds),
    needsCourierSetup(),
  ]);
  return {
    store: {
      activeStoreId: context.activeStoreId,
      isAllStores: context.isAllStores,
      name: context.isAllStores ? 'All stores' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Your store',
    },
    counts: { activeOrders: newOrders, readyToDispatch: toDispatch, awaitingSettlement, activeProducts: products },
    recentOrders,
    warnings: [...orderWarnings, ...inventoryWarnings],
    courierUnconfigured,
  };
}

async function activityQuery(url: URL, user: SessionUser) {
  requireApiPermission(user, 'activity.view');
  const paging = pageParams(url, 50);
  const conditions: Prisma.ActivityLogWhereInput[] = [];
  const activityModule = text(url, 'module');
  if (activityModule) conditions.push({ module: activityModule });
  if (url.searchParams.get('overrides') === '1') conditions.push({ OR: [{ action: { contains: 'OVERRIDE', mode: 'insensitive' } }, { reason: { not: null } }] });
  const q = text(url, 'q');
  if (q) conditions.push({ OR: [{ actorName: { contains: q, mode: 'insensitive' } }, { entityRef: { contains: q, mode: 'insensitive' } }, { action: { contains: q, mode: 'insensitive' } }, { entityId: { contains: q, mode: 'insensitive' } }] });
  const where: Prisma.ActivityLogWhereInput = conditions.length ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.activityLog.findMany({
      where,
      skip: (paging.page - 1) * paging.pageSize,
      take: paging.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        actorName: true,
        isSystem: true,
        module: true,
        action: true,
        entityType: true,
        entityId: true,
        entityRef: true,
        reason: true,
        beforeData: true,
        afterData: true,
        createdAt: true,
      },
    }),
    prisma.activityLog.count({ where }),
  ]);
  return {
    rows: canViewCosts(user) ? rows : rows.map((row) => redactAuditRow(row)),
    total,
    ...paging,
  };
}

export async function runApiQuery(operation: string, request: Request, user: SessionUser): Promise<unknown> {
  const url = new URL(request.url);
  switch (operation) {
    case 'me':
      return {
        id: user.id,
        name: user.name,
        email: user.email,
        username: user.username,
        phone: user.phone,
        image: user.image,
        role: { id: user.roleId, name: user.roleName, isAdministrator: user.isAdministrator },
        permissions: [...user.permissions],
        storeIds: user.storeIds,
        primaryStoreId: user.primaryStoreId,
        mustChangePassword: user.mustChangePassword,
        themePreference: user.themePreference,
      };
    case 'stores': {
      const context = await scopedStoreContext(user, url);
      return { stores: context.stores, activeStoreId: context.activeStoreId, isAllStores: context.isAllStores };
    }
    case 'overview':
      return overviewQuery(url, user);
    case 'activity':
      return activityQuery(url, user);
    case 'products':
      return productsQuery(url, user);
    case 'catalogue/options':
      requireAnyApiPermission(user, ['products.view', 'products.create', 'products.edit', 'orders.edit', 'catalog_settings.manage']);
      return getCatalogueOptions();
    case 'inventory':
      return inventoryQuery(url, user);
    case 'inventory/adjustments':
      return inventoryAdjustmentsQuery(url, user);
    case 'inventory/movements':
      return inventoryMovementsQuery(url, user);
    case 'transfers':
      return transfersQuery(url, user);
    case 'transfers/options': {
      requireApiPermission(user, 'transfers.view');
      const context = await scopedStoreContext(user, url);
      const accessible = new Set(context.stores.map((store) => store.id));
      const options = await transferStoreOptions();
      const storeIds = context.isAllStores ? options.map((store) => store.id) : [context.activeStoreId];
      return {
        stores: options.filter((store) => accessible.has(store.id)),
        statusCounts: await transferStatusCounts(storeIds),
      };
    }
    case 'transfers/availability':
      return transferAvailabilityQuery(url, user);
    case 'purchases':
      return purchasesQuery(url, user);
    case 'purchases/options': {
      requireApiPermission(user, 'purchases.create');
      const [filters, suppliers] = await Promise.all([
        purchasePickerFilters(),
        user.isAdministrator || user.permissions.has('suppliers.view') ? activeSupplierOptions() : Promise.resolve([]),
      ]);
      const context = await scopedStoreContext(user, url);
      return { ...filters, suppliers, stores: context.stores, activeStoreId: context.activeStoreId };
    }
    case 'customers':
      return customersQuery(url, user);
    case 'suppliers':
      return suppliersQuery(url, user);
    case 'suppliers/options':
      requireApiPermission(user, 'suppliers.view');
      return activeSupplierOptions();
    case 'orders':
      return ordersQuery(url, user);
    case 'orders/returns-context': {
      requireApiPermission(user, 'orders.view');
      const context = await getReturnContext(requiredText(url, 'orderId'), user);
      return context;
    }
    case 'orders/exchange-draft': {
      requireApiPermission(user, 'orders.create', 'exchanges.manage');
      const originalOrderId = requiredText(url, 'originalOrderId');
      const rawSelections = requiredText(url, 'selections');
      let selections: Array<{ orderLineId: string; quantity: number }>;
      try {
        const parsed = JSON.parse(rawSelections) as unknown;
        selections = z.array(z.object({ orderLineId: z.string().min(1), quantity: z.number().int().positive() })).max(100).parse(parsed);
      } catch (error) {
        if (error instanceof SyntaxError) throw new z.ZodError([{ code: 'custom', path: ['selections'], message: 'Expected JSON array.' }]);
        throw error;
      }
      return getExchangeDraft(user, originalOrderId, selections);
    }
    case 'returns': {
      requireApiPermission(user, 'returns.manage');
      const status = enumText(url, 'status', [
        'ALL', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST', 'CANCELLED',
      ] as const);
      return listReturns(user, { status, q: text(url, 'q') });
    }
    case 'payments':
      return paymentsQuery(url, user);
    case 'payments/matchable-orders':
      requireApiPermission(user, 'payments.view', 'payments.match');
      return matchableOrders(text(url, 'q'), z.coerce.number().int().min(1).max(100).default(25).parse(url.searchParams.get('limit') ?? undefined));
    case 'payments/summary':
      requireApiPermission(user, 'payments.view');
      return unsettledSummary();
    case 'reports/catalogue':
      requireApiPermission(user, 'reports.view');
      return { reports: REPORTS, categories: REPORT_CATEGORIES, rangePresets: REPORT_RANGE_PRESETS };
    case 'reports/run':
      return reportQuery(url, user);
    case 'reports/order-profit': {
      requireApiPermission(user, 'reports.profit');
      const orderId = requiredText(url, 'id');
      const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
      if (!order) throw new NotFoundError('Order');
      await requireStoreAccess(order.storeId, user);
      return orderProfitDetail(orderId);
    }
    case 'reports/options':
      return reportOptionsQuery(url, user);
    case 'reports/exports':
      requireApiPermission(user, 'reports.view');
      return listExports(user);
    case 'admin/users':
      requireApiPermission(user, 'users.manage');
      return Promise.all([listUsers(), listRoles(), listStores()]).then(([users, roles, stores]) => ({ users, roles, stores }));
    case 'admin/roles':
      requireApiPermission(user, 'roles.manage');
      return listRoles();
    case 'admin/employees':
      requireApiPermission(user, 'employees.manage');
      return Promise.all([listEmployees(), listUsers()]).then(([employees, users]) => ({ employees, users }));
    case 'settings/general':
      requireApiPermission(user, 'settings.manage');
      return getSettings();
    case 'settings/catalogue':
      requireApiPermission(user, 'catalog_settings.manage');
      return listCatalogueSettings();
    case 'settings/courier':
      requireApiPermission(user, 'settings.manage');
      return Promise.all([getCourierSettings(user), recentCourierEvents(), demoParcelsAwaitingEvent()]).then(([settings, events, demoParcels]) => ({ settings, events, demoParcels }));
    case 'payments/providers':
      requireApiPermission(user, 'payments.view');
      return paymentProviders();
    case 'notifications': {
      const limit = z.coerce.number().int().min(1).max(100).default(20).parse(url.searchParams.get('limit') ?? undefined);
      return listNotifications(user, limit);
    }
    default:
      throw new NotFoundError('API query');
  }
}
