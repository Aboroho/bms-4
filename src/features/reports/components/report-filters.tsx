import Link from 'next/link';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { Button } from '@/components/ui/button';
import { REPORT_FILTER_LABELS, REPORT_RANGE_PRESETS, type ReportDefinition, type ReportFilterKey, type ReportRangePreset } from '@/features/reports/catalogue';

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
 * A plain GET form: presets are links, everything else is a select, and the URL
 * is the whole state. That keeps a report reproducible from its link and means
 * exports inherit exactly the filters on screen.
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
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {REPORT_RANGE_PRESETS.map((preset) => {
          const active = filters.preset === preset.key;
          // Clicking a preset keeps the report and its filters.
          const href = keep({ preset: preset.key, from: preset.key === 'custom' ? filters.from : '', to: preset.key === 'custom' ? filters.to : '' });
          return (
            <Link
              key={preset.key}
              href={href}
              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                active ? 'border-primary bg-primary text-primary-foreground' : 'border-input text-muted-foreground hover:border-primary/60 hover:text-foreground'
              }`}
            >
              {preset.label}
            </Link>
          );
        })}
        {filters.preset === 'custom' ? (
          <span className="rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground">
            {filters.from} → {filters.to}
          </span>
        ) : null}
      </div>

      <FiltersBar>
        <form method="get" action="/reports" className="flex flex-1 flex-wrap items-end gap-2">
          <input type="hidden" name="report" value={report.slug} />
          {filters.preset === 'custom' ? (
            <>
              <div className="space-y-1">
                <label htmlFor="from" className="text-xs font-medium text-muted-foreground">
                  From
                </label>
                <input id="from" type="date" name="from" defaultValue={filters.from} className={filterInputClass()} />
              </div>
              <div className="space-y-1">
                <label htmlFor="to" className="text-xs font-medium text-muted-foreground">
                  To
                </label>
                <input id="to" type="date" name="to" defaultValue={filters.to} className={filterInputClass()} />
              </div>
              <input type="hidden" name="preset" value="custom" />
            </>
          ) : null}

          {!hideStore ? (
            <div className="space-y-1">
              <label htmlFor="store" className="text-xs font-medium text-muted-foreground">
                Store
              </label>
              <select id="store" name="store" defaultValue={filters.store} className={filterInputClass()}>
                <option value="">All my stores</option>
                {options.stores.map((store) => (
                  <option key={store.value} value={store.value}>
                    {store.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {filterKeys
            .filter((key) => key !== 'store')
            .map((key) => {
              const stateKey = FILTER_TO_STATE[key];
              const values = optionsFor(key, options);
              return (
                <div key={key} className="space-y-1">
                  <label htmlFor={stateKey} className="text-xs font-medium text-muted-foreground">
                    {REPORT_FILTER_LABELS[key]}
                  </label>
                  <select id={stateKey} name={stateKey} defaultValue={String(filters[stateKey] ?? '')} className={filterInputClass()}>
                    <option value="">All</option>
                    {values.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}

          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>
    </div>
  );
}
