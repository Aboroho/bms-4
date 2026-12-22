import 'server-only';
import { REPORT_FAMILY_KEYS } from '@/lib/permissions';

import { reportBySlug, type ReportDefinition, type ReportFrequency } from '@/features/reports/domain/report-catalogue';
import { discountsReport, orderTotals, salesByChannel, salesByDate, salesByProduct } from './queries/reports/sales';
import { currentStock, inventoryValuation, lowStock, stockByStore, stockMovement } from './queries/reports/inventory';
import { purchaseCosts, purchaseQuantities, purchasesBySupplier } from './queries/reports/purchases';
import { courierCharges, deliveryPerformance, ordersByCourier } from './queries/reports/courier';
import { paymentReconciliation } from './queries/reports/payments';
import { exchanges, returnedQuantities } from './queries/reports/returns';
import { profitAndLoss } from './queries/reports/financials';
import { dispatchToday, readyToDispatch } from './queries/reports/dispatch';
import { can , canAny } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import type { SessionUser } from '@/lib/auth/session';

export type ReportRange = { from: string; to: string };

/** Filters offered by the report bar; all are optional and combine with AND. */
export type ReportFilters = {
  storeIds?: string[] | null;
  channel?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  status?: string | null;
  stockStatus?: string | null;
  movementType?: string | null;
  supplierId?: string | null;
  courier?: string | null;
  paymentStatus?: string | null;
  reason?: string | null;
  groupBy?: ReportFrequency | null;
};

export type ReportColumn = {
  key: string;
  label: string;
  /** Rows link this column to `/reports/orders/<id>`, keyed by the row's `__id`. */
  href?: { prefix: string; idKey: string } | null;
  /** right-aligned and tabular — money or counts. */
  numeric?: boolean;
  /** money columns are formatted with the currency. */
  money?: boolean;
  /** percentage columns get a % suffix. */
  percent?: boolean;
};

export type ReportTable = {
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
  /** Rendered as a totals row; money values may repeat or differ per report. */
  totals?: Record<string, string | number | null>;
  /** Rows that cannot be meaningfully totalled omit the footer. */
  showTotals?: boolean;
  note?: string | null;
};

export type ReportResult = {
  definition: ReportDefinition;
  table: ReportTable;
  /** Totals shown as stat cards above the table. */
  headline: Array<{ label: string; value: string; hint?: string; tone?: 'default' | 'success' | 'warning' | 'destructive' }>;
  /** A simple bar series the page can render when set. */
  chart?: { label: string; points: Array<{ label: string; value: number }> } | null;
  /** Direct drill-down link for the whole report. */
  drilldown?: string | null;
};

export function canSeeProfit(user: SessionUser): boolean {
  return user.isSuperAdmin || can(user, 'reports.profit');
}

export function canSeeCosts(user: SessionUser): boolean {
  return user.isSuperAdmin || can(user, 'costs.view');
}

/** Central report gate: callers cannot accidentally bypass report-level data permissions. */
export function canRunReport(user: SessionUser, definition: ReportDefinition): boolean {
  return (
    user.isSuperAdmin ||
    (canAny(user, ...REPORT_FAMILY_KEYS, 'reports.export') &&
      (!definition.needsProfit || canSeeProfit(user)) &&
      (!definition.needsCosts || canSeeCosts(user)) &&
      (!definition.needsMovements || can(user, 'inventory.movements.view')))
  );
}

/** Pin report queries to stores the current user is allowed to see. */
export function scopeReportFilters(user: SessionUser, filters: ReportFilters): ReportFilters {
  if (user.isSuperAdmin) return filters;
  const allowed = new Set(assignedStoreIds(user));
  const requested = filters.storeIds ?? assignedStoreIds(user);
  return { ...filters, storeIds: requested.filter((storeId) => allowed.has(storeId)) };
}

export async function runReport(user: SessionUser, slug: string, filters: ReportFilters, range: ReportRange): Promise<ReportResult | null> {
  const definition = reportBySlug(slug);
  if (!definition || !canRunReport(user, definition)) return null;
  const runner = RUNNERS[slug];
  if (!runner) return null;
  return runner(user, scopeReportFilters(user, filters), range, canSeeCosts(user));
}

type ReportRunner = (user: SessionUser, filters: ReportFilters, range: ReportRange, showCosts: boolean) => Promise<ReportResult>;

const RUNNERS: Record<string, ReportRunner> = {
  'sales-by-date': (user, filters, range) => salesByDate(filters, range, filters.groupBy ?? 'day'),
  'sales-by-channel': (user, filters, range) => salesByChannel(filters, range),
  'sales-by-product': (user, filters, range) => salesByProduct(filters, range, false),
  'sales-by-variant': (user, filters, range) => salesByProduct(filters, range, true),
  discounts: (user, filters, range) => discountsReport(filters, range),
  'order-totals': (user, filters, range) => orderTotals(filters, range),
  'current-stock': (user, filters) => currentStock(filters),
  'stock-by-store': (user, filters) => stockByStore(filters),
  'stock-movement': (user, filters, range) => stockMovement(filters, range),
  'low-stock': (user, filters) => lowStock(filters),
  'inventory-valuation': (user, filters, range, showCosts) => inventoryValuation(filters, showCosts),
  'purchases-by-supplier': (user, filters, range) => purchasesBySupplier(filters, range),
  'purchase-quantities': (user, filters, range) => purchaseQuantities(filters, range),
  'purchase-costs': (user, filters, range) => purchaseCosts(filters, range),
  'orders-by-courier': (user, filters, range) => ordersByCourier(filters, range),
  'delivery-performance': (user, filters, range) => deliveryPerformance(filters, range),
  'courier-charges': (user, filters, range) => courierCharges(filters, range),
  'payment-reconciliation': (user, filters, range) => paymentReconciliation(filters, range),
  'returned-quantities': (user, filters, range) => returnedQuantities(filters, range),
  exchanges: (user, filters, range) => exchanges(filters, range),
  'profit-and-loss': (user, filters, range) => profitAndLoss(filters, range, user),
  'dispatch-today': (user, filters, range) => dispatchToday(filters, range),
  'ready-to-dispatch': (user, filters) => readyToDispatch(filters),
};
