import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';

import { canSeeProfit, runReport, type ReportFilters } from '@/features/reports/server';
import { REPORTS, REPORT_CATEGORIES, REPORT_RANGE_PRESETS, REPORT_STOCK_STATUS_OPTIONS, reportBySlug } from '@/features/reports/shared';
import { parseFilters } from '@/features/reports/server';
import { defaultReportRange } from '@/lib/dates';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/shared';
import { requireApiPermission, requireAnyApiPermission } from '@/lib/api/http';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { canViewCosts, scopedStoreContext, text } from './api-query-shared';
import { type SessionUser } from '@/lib/auth/session';
export function reportFilters(url: URL, storeIds: string[] | null): ReportFilters {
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

export async function reportQuery(url: URL, user: SessionUser) {
  requireAnyApiPermission(user, [...REPORT_FAMILY_KEYS, 'reports.export']);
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

export async function reportOptionsQuery(url: URL, user: SessionUser) {
  requireAnyApiPermission(user, [...REPORT_FAMILY_KEYS, 'reports.export']);
  const context = await scopedStoreContext(user, url, 'store');
  const storeIds = context.isAllStores ? null : [context.activeStoreId];
  const [categories, brands, suppliers, stores, couriers] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.supplier.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.store.findMany({ where: { isActive: true, deletedAt: null, ...(storeIds ? { id: { in: storeIds } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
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
