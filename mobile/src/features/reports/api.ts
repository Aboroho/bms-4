import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';

export type ReportDefinition = {
  slug: string;
  title: string;
  category: string;
  description: string;
  needsProfit?: boolean;
  drilldown?: 'orders' | 'purchases' | 'inventory';
  filters: string[];
  groups?: string[];
};

export type ReportColumn = {
  key: string;
  label: string;
  href?: { prefix: string; idKey: string } | null;
  numeric?: boolean;
  money?: boolean;
  percent?: boolean;
};

export type ReportResult = {
  definition: ReportDefinition;
  table: {
    columns: ReportColumn[];
    rows: Array<Record<string, string | number | null>>;
    totals?: Record<string, string | number | null>;
    showTotals?: boolean;
    note?: string | null;
  };
  headline: Array<{ label: string; value: string; hint?: string; tone?: 'default' | 'success' | 'warning' | 'destructive' }>;
  chart?: { label: string; points: Array<{ label: string; value: number }> } | null;
  drilldown?: string | null;
};

export type ReportOptions = {
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  stores: Array<{ id: string; name: string }>;
  couriers: string[];
  reports: ReportDefinition[];
  reportCategories: string[];
  rangePresets: Array<{ key: string; label: string }>;
  orderStatuses: Record<string, string>;
  stockStatuses: string[];
  paymentStatuses: string[];
};

export type ReportExportJob = {
  token: string;
  title: string;
  format: string;
  status: string;
  rangeFrom: string;
  rangeTo: string;
  rowCount?: number | null;
  byteSize?: number | null;
  error?: string | null;
  createdAt: string;
  completedAt?: string | null;
};

export const reportKeys = {
  all: ['reports'] as const,
  options: ['reports', 'options'] as const,
  run: (slug: string, from: string, to: string, filtersKey: string) => ['reports', 'run', slug, from, to, filtersKey] as const,
  exports: ['reports', 'exports'] as const,
};

export function useReportOptions() {
  return useQuery({
    queryKey: reportKeys.options,
    queryFn: () => apiQuery<ReportOptions>('reports/options'),
    staleTime: 5 * 60_000,
  });
}

/** Extra filters are passed exactly as the query-string style the API documents. */
export function useReportRun(slug: string | null, range: { from: string; to: string }, extra: Record<string, string | undefined>) {
  const extraKey = JSON.stringify(extra);
  return useQuery({
    queryKey: reportKeys.run(slug ?? '', range.from, range.to, extraKey),
    queryFn: () =>
      apiQuery<ReportResult>('reports/run', {
        slug: slug ?? '',
        from: range.from,
        to: range.to,
        ...Object.fromEntries(Object.entries(extra).filter(([, value]) => Boolean(value))),
      }),
    enabled: Boolean(slug),
  });
}

export function useExportsList() {
  return useQuery({
    queryKey: reportKeys.exports,
    queryFn: () => apiQuery<ReportExportJob[]>('reports/exports'),
    staleTime: 15_000,
  });
}

export function useQueueExport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { slug: string; format: 'csv' | 'xlsx' | 'pdf'; from?: string; to?: string; query?: string }) =>
      apiAction<{ token: string; queued: boolean }>('reports/queue-export', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: reportKeys.exports });
    },
  });
}

export function useProcessExportQueue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiAction<{ processed: number }>('reports/process-export-queue', {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: reportKeys.exports });
    },
  });
}
