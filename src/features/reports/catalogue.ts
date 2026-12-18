/**
 * The report catalogue (spec 3).
 *
 * One entry per report: how it is labelled, what permissions it needs, which
 * extra filters appear in the bar, and how it groups. Pages read this to build
 * the sidebar and the filter bar, the service reads it to validate a request,
 * and the exporter reads it for the file name — so a report can never exist in
 * one place and be missing in another.
 */

export type ReportCategory = 'Sales' | 'Inventory' | 'Purchases' | 'Courier' | 'Returns and exchanges' | 'Profit and loss';

export type ReportFrequency = 'day' | 'month' | 'channel' | 'order';

export type ReportFilterKey =
  | 'channel'
  | 'category'
  | 'brand'
  | 'status'
  | 'stockStatus'
  | 'movementType'
  | 'supplier'
  | 'courier'
  | 'paymentStatus'
  | 'reason'
  | 'groupBy'
  /** the store scope: the global bar already carries it, reports list it to be explicit */
  | 'store';

export type ReportDefinition = {
  slug: string;
  title: string;
  category: ReportCategory;
  /** Short explanation shown above the table. */
  description: string;
  /** Profit figures are gated (spec 3: reports.profit). */
  needsProfit?: boolean;
  /** Receipt and purchase valuation figures are gated (costs.view). */
  needsCosts?: boolean;
  /** The detailed stock-movement report is gated (inventory.movements.view). */
  needsMovements?: boolean;
  /** Drill-down target for a row, when one exists. */
  drilldown?: 'orders' | 'purchases' | 'inventory';
  filters: ReportFilterKey[];
  /** Reports that group their period column need this. */
  groups?: ReportFrequency[];
};

export const REPORT_CATEGORIES: ReportCategory[] = ['Sales', 'Inventory', 'Purchases', 'Courier', 'Returns and exchanges', 'Profit and loss'];

/** Stock-status filter values and labels shared by the report page and API options. */
export const REPORT_STOCK_STATUS_OPTIONS = [
  { value: 'LOW', label: 'At or below threshold' },
  { value: 'OUT', label: 'No available units' },
  { value: 'BOOKED', label: 'Has booked units' },
  { value: 'IN_TRANSIT', label: 'In transit' },
  { value: 'DAMAGED', label: 'Has damaged units' },
] as const;

export const REPORTS: ReportDefinition[] = [
  {
    slug: 'sales-by-date',
    title: 'Sales by date',
    category: 'Sales',
    description: 'Realised sales per business day, next to what the order book said customers would pay.',
    drilldown: 'orders',
    filters: [],
    groups: ['day', 'month'],
  },
  {
    slug: 'sales-by-channel',
    title: 'Sales by channel',
    category: 'Sales',
    description: 'Which channels actually sell: orders, units and realised value, with the average order value.',
    filters: ['channel'],
  },
  {
    slug: 'sales-by-product',
    title: 'Sales by product',
    category: 'Sales',
    description: 'Units and net sales per product. Discounts show what it cost to move them.',
    filters: ['category', 'brand'],
  },
  {
    slug: 'sales-by-variant',
    title: 'Sales by variant',
    category: 'Sales',
    description: 'The same picture one level down: SKU, variant attributes, units and net sales.',
    filters: ['category', 'brand'],
  },
  {
    slug: 'discounts',
    title: 'Discounts',
    category: 'Sales',
    description: 'Manual discounts only — line discounts and order discounts — per order.',
    filters: ['channel'],
  },
  {
    slug: 'order-totals',
    title: 'Order totals',
    category: 'Sales',
    description: 'Every order with its status, what the customer pays and how much has actually been collected.',
    drilldown: 'orders',
    filters: ['status', 'channel'],
  },
  {
    slug: 'current-stock',
    title: 'Inventory position',
    category: 'Inventory',
    description: 'Stored Available and Booked balances, derived on-hand, all transit buckets, damaged, complete, lost and in-air stock for every variant.',
    drilldown: 'inventory',
    filters: ['category', 'stockStatus'],
  },
  {
    slug: 'stock-by-store',
    title: 'Stock by store',
    category: 'Inventory',
    description: 'One column set per store so stock can be compared without leaving the page.',
    filters: ['store'],
  },
  {
    slug: 'stock-movement',
    title: 'Stock movement',
    category: 'Inventory',
    description: 'Opening, in, out and closing per variant for the period, built from the movement ledger.',
    needsMovements: true,
    filters: ['movementType', 'store'],
  },
  {
    slug: 'low-stock',
    title: 'Low stock',
    category: 'Inventory',
    description: 'Variants at or below their low-stock threshold, so reordering is obvious.',
    drilldown: 'inventory',
    filters: ['store'],
  },
  {
    slug: 'inventory-valuation',
    title: 'Inventory valuation',
    category: 'Inventory',
    description: 'Average cost and value of held stock. In-transit goods are their own line; damaged stock is excluded.',
    filters: ['store', 'category'],
  },
  {
    slug: 'purchases-by-supplier',
    title: 'Purchases by supplier',
    category: 'Purchases',
    description: 'What was ordered from each supplier and how much has arrived.',
    needsCosts: true,
    drilldown: 'purchases',
    filters: ['supplier'],
  },
  {
    slug: 'purchase-quantities',
    title: 'Purchase quantities and received quantities',
    category: 'Purchases',
    description: 'Ordered against received per purchase, so short supplies surface before they become a stock problem.',
    drilldown: 'purchases',
    filters: ['status'],
  },
  {
    slug: 'purchase-costs',
    title: 'Purchase costs',
    category: 'Purchases',
    description: "Every receipt batch with the unit cost recorded on the receipt and its line value. Receipt costs never rewrite the variant's current cost.",
    needsCosts: true,
    filters: ['supplier'],
  },
  {
    slug: 'orders-by-courier',
    title: 'Orders by courier',
    category: 'Courier',
    description: 'How many orders each courier carries and where they end up.',
    filters: ['courier'],
  },
  {
    slug: 'delivery-performance',
    title: 'Delivery and return performance',
    category: 'Courier',
    description: 'Delivered, partially delivered and returned rates, plus the average days from dispatch to delivery.',
    filters: ['courier'],
  },
  {
    slug: 'courier-charges',
    title: 'Courier charges',
    category: 'Courier',
    description: 'Courier delivery, COD and other deductions taken from orders, by courier. These are separate from delivery charges billed to customers.',
    filters: ['courier'],
  },
  {
    slug: 'payment-reconciliation',
    title: 'Payment reconciliation',
    category: 'Courier',
    description: 'Matched payments against what each order expected, with the differences and unmatched references.',
    filters: ['paymentStatus'],
  },
  {
    slug: 'returned-quantities',
    title: 'Returned quantities',
    category: 'Returns and exchanges',
    description: 'What came back, what was restocked, what was written off, and what is still in Incoming transit waiting to be received.',
    filters: ['reason'],
  },
  {
    slug: 'exchanges',
    title: 'Exchanges',
    category: 'Returns and exchanges',
    description: 'Every exchange order against the order it replaces, with how far it has got.',
    filters: ['status'],
  },
  {
    slug: 'profit-and-loss',
    title: 'Profit and loss',
    category: 'Profit and loss',
    description:
      'Operational profit/loss projection: collected sales less carried product cost (including dispatched units and Ready Parcel packages physically off-rack while awaiting courier handoff), customer delivery charges, courier deductions and refunds. Restocked returns release cost; online orders count what the courier actually collected and in-store orders count the till.',
    needsProfit: true,
    filters: [],
  },
  {
    slug: 'dispatch-today',
    title: 'Dispatched today',
    category: 'Inventory',
    description: 'The dispatch sheet: units dispatched today, current Booked ledger reservations (including Ready Parcel packages awaiting handoff), returns today and on-hand quantity per variant. Print it as CSV or PDF.',
    filters: ['store'],
  },
  {
    slug: 'ready-to-dispatch',
    title: 'Ready to dispatch',
    category: 'Inventory',
    description: 'How many of each variant the packers need to pick for everything confirmed and waiting for the courier.',
    filters: ['store'],
  },
];

export function reportBySlug(slug: string | null | undefined): ReportDefinition | null {
  if (!slug) return null;
  return REPORTS.find((report) => report.slug === slug) ?? null;
}

export function reportsByCategory(): Array<{ category: ReportCategory; reports: ReportDefinition[] }> {
  return REPORT_CATEGORIES.map((category) => ({ category, reports: REPORTS.filter((report) => report.category === category) })).filter(
    (group) => group.reports.length > 0,
  );
}

export const REPORT_RANGE_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'last30', label: 'Last 30 days' },
  { key: 'this-month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'custom', label: 'Custom' },
] as const;

export type ReportRangePreset = (typeof REPORT_RANGE_PRESETS)[number]['key'];

export const REPORT_FILTER_LABELS: Record<ReportFilterKey, string> = {
  channel: 'Channel',
  category: 'Category',
  brand: 'Brand',
  status: 'Status',
  stockStatus: 'Stock status',
  movementType: 'Movement type',
  supplier: 'Supplier',
  courier: 'Courier',
  paymentStatus: 'Payment status',
  reason: 'Reason',
  groupBy: 'Group by',
  store: 'Store',
};
