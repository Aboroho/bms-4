import type { ReportFilters } from '@/features/reports/application/report-engine';
import { can } from '@/lib/auth/authorize';

/**
 * Serialises the active report filters back into the query string the export
 * route and the export jobs read. Kept in one place so the URL the page shows
 * and the filters the exporter applies can never drift apart (spec 3: exports
 * respect the current filters).
 */
export function reportExportQuery(input: {
  from: string;
  to: string;
  preset: string;
  store: string;
  filters: ReportFilters;
}): string {
  const params = new URLSearchParams();
  params.set('from', input.from);
  params.set('to', input.to);
  params.set('preset', input.preset);
  if (input.store) params.set('store', input.store);
  if (input.filters.channel) params.set('channel', input.filters.channel);
  if (input.filters.categoryId) params.set('category', input.filters.categoryId);
  if (input.filters.brandId) params.set('brand', input.filters.brandId);
  if (input.filters.status) params.set('status', input.filters.status);
  if (input.filters.stockStatus) params.set('stockStatus', input.filters.stockStatus);
  if (input.filters.movementType) params.set('movementType', input.filters.movementType);
  if (input.filters.supplierId) params.set('supplier', input.filters.supplierId);
  if (input.filters.courier) params.set('courier', input.filters.courier);
  if (input.filters.paymentStatus) params.set('paymentStatus', input.filters.paymentStatus);
  if (input.filters.reason) params.set('reason', input.filters.reason);
  if (input.filters.groupBy) params.set('groupBy', input.filters.groupBy);
  return params.toString();
}
