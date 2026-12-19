import Link from 'next/link';
import { FilterField, ResponsiveFilters } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { REPORT_FILTER_LABELS, REPORT_RANGE_PRESETS, type ReportDefinition, type ReportFilterKey, type ReportRangePreset } from '@/features/reports/domain/report-catalogue';

export type FilterOption = { value: string; label: string };

export type FilterOptions = {
  channels: FilterOption[];
  categories: FilterOption[];
  brands: FilterOption[];
  statuses: FilterOption[];
  stockStatuses: FilterOption[];
  movementTypes: FilterOption[];
  suppliers: FilterOption[];
  couriers: FilterOption[];
  paymentStatuses: FilterOption[];
  reasons: FilterOption[];
  stores: FilterOption[];
};

export type ActiveFilters = {
  preset: ReportRangePreset;
  from: string;
  to: string;
  store: string;
  channel: string;
  category: string;
  brand: string;
  status: string;
  stockStatus: string;
  movementType: string;
  supplier: string;
  courier: string;
  paymentStatus: string;
  reason: string;
  groupBy: string;
};

const FILTER_TO_STATE: Record<ReportFilterKey, keyof ActiveFilters> = {
  channel: 'channel',
  category: 'category',
  brand: 'brand',
  status: 'status',
  stockStatus: 'stockStatus',
  movementType: 'movementType',
  supplier: 'supplier',
  courier: 'courier',
  paymentStatus: 'paymentStatus',
  reason: 'reason',
  groupBy: 'groupBy',
  store: 'store',
};

function optionsFor(key: ReportFilterKey, options: FilterOptions): FilterOption[] {
  switch (key) {
    case 'channel':
      return options.channels;
    case 'category':
      return options.categories;
    case 'brand':
      return options.brands;
    case 'status':
      return options.statuses;
    case 'stockStatus':
      return options.stockStatuses;
    case 'movementType':
      return options.movementTypes;
    case 'supplier':
      return options.suppliers;
    case 'courier':
      return options.couriers;
    case 'paymentStatus':
      return options.paymentStatuses;
    case 'reason':
      return options.reasons;
    case 'groupBy':
      return [
        { value: 'day', label: 'Day' },
        { value: 'month', label: 'Month' },
        { value: 'channel', label: 'Channel' },
        { value: 'order', label: 'Order' },
      ];
    case 'store':
      return options.stores;
    default:
      return [];
  }
}

/**
 * Report presets are quick GET links; the remaining dimensions and custom
 * dates share the same accessible filter surface used by the mobile lists.
 */
export function ReportFilters({
  report,
  filters,
  options,
  hideStore,
}: {
  report: ReportDefinition;
  filters: ActiveFilters;
  options: FilterOptions;
  hideStore: boolean;
}) {
  const filterKeys = report.filters.filter((key) => (key === 'store' ? !hideStore : true));
  const activeCount =
    (filters.preset === 'last30' ? 0 : 1) +
    filterKeys.reduce((count, key) => count + (filters[FILTER_TO_STATE[key]] ? 1 : 0), 0);
  const baseParams = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'preset' || key === 'from' || key === 'to' || !value) continue;
    baseParams.set(key, String(value));
  }
  const keep = (extra: Record<string, string>) => {
    const params = new URLSearchParams(baseParams);
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    return `/reports?report=${report.slug}&${params.toString()}`;
  };

  return (
    <ResponsiveFilters defaultHeight={0.65}
      action="/reports"
      activeCount={activeCount}
      clearHref={`/reports?report=${encodeURIComponent(report.slug)}`}
      title={`${report.title} filters`}
      description="Choose a reporting period and any available dimensions."
      triggerLabel="Filters"
      search={<span className="block truncate text-sm font-medium text-muted-foreground">Refine {report.title.toLowerCase()}</span>}
    >
      <input type="hidden" name="report" value={report.slug} />
      <input type="hidden" name="preset" value={filters.preset} />

      <div className="space-y-2" role="group" aria-label="Date range">
        <p className="text-xs font-medium text-muted-foreground">Date range</p>
        <div className="flex flex-wrap gap-1.5">
          {REPORT_RANGE_PRESETS.map((preset) => {
            const active = filters.preset === preset.key;
            // Clicking a preset keeps the report and its other active filters.
            const href = keep({ preset: preset.key, from: preset.key === 'custom' ? filters.from : '', to: preset.key === 'custom' ? filters.to : '' });
            return (
              <Link
                key={preset.key}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  active ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground hover:border-primary/60 hover:text-foreground'
                }`}
              >
                {preset.label}
              </Link>
            );
          })}
        </div>
        {filters.preset === 'custom' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <FilterField label="From">
              <input id="from" type="date" name="from" defaultValue={filters.from} className={filterInputClass()} />
            </FilterField>
            <FilterField label="To">
              <input id="to" type="date" name="to" defaultValue={filters.to} className={filterInputClass()} />
            </FilterField>
          </div>
        ) : null}
      </div>

      {!hideStore ? (
        <FilterField label="Store">
          <select id="store" name="store" defaultValue={filters.store} className={filterInputClass()}>
            <option value="">All my stores</option>
            {options.stores.map((store) => (
              <option key={store.value} value={store.value}>
                {store.label}
              </option>
            ))}
          </select>
        </FilterField>
      ) : null}

      {filterKeys
        .filter((key) => key !== 'store')
        .map((key) => {
          const stateKey = FILTER_TO_STATE[key];
          const values = optionsFor(key, options);
          return (
            <FilterField key={key} label={REPORT_FILTER_LABELS[key]}>
              <select id={stateKey} name={stateKey} defaultValue={String(filters[stateKey] ?? '')} className={filterInputClass()}>
                <option value="">All</option>
                {values.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </FilterField>
          );
        })}
    </ResponsiveFilters>
  );
}
