import 'server-only';
import { prisma } from '@/lib/db';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';

export async function dispatchToday(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const todayStart = businessDayRange(businessDateKey(new Date()), businessDateKey(new Date()));
  void range;
  const storeFilter = filters.storeIds ? { storeId: { in: filters.storeIds } } : {};
  const [dispatchedToday, returnsToday, balances] = await Promise.all([
    prisma.orderLine.groupBy({
      by: ['stockItemId'],
      where: {
        order: { dispatchedAt: { gte: todayStart.start, lte: todayStart.end }, ...storeFilter },
        status: { in: ['DISPATCHED', 'DELIVERED', 'EXCHANGED'] },
      },
      _sum: { quantity: true },
    }),
    prisma.orderStatusHistory.findMany({
      where: {
        scope: 'LINE',
        toStatus: 'RETURNED',
        createdAt: { gte: todayStart.start, lte: todayStart.end },
        order: storeFilter,
      },
      select: { quantity: true, orderLineId: true },
    }),
    prisma.inventoryBalance.groupBy({
      by: ['stockItemId', 'bucket'],
      where: { ...storeFilter, bucket: { in: ['AVAILABLE', 'BOOKED'] } },
      _sum: { quantity: true },
    }),
  ]);
  const returnedByItem = new Map<string, number>();
  if (returnsToday.length > 0) {
    const lineIds = [...new Set(returnsToday.map((row) => row.orderLineId).filter((id): id is string => Boolean(id)))];
    const lines = await prisma.orderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, stockItemId: true } });
    const itemOfLine = new Map(lines.map((line) => [line.id, line.stockItemId]));
    for (const row of returnsToday) {
      const itemId = row.orderLineId ? itemOfLine.get(row.orderLineId) : undefined;
      if (!itemId) continue;
      returnedByItem.set(itemId, (returnedByItem.get(itemId) ?? 0) + (row.quantity ?? 0));
    }
  }
  const itemIds = new Set<string>([
    ...dispatchedToday.map((row) => row.stockItemId),
    ...balances.map((row) => row.stockItemId),
  ]);
  const items = await prisma.stockItem.findMany({
    where: { id: { in: [...itemIds] } },
    select: { id: true, sku: true, title: true, variantLabel: true, imageUrl: true },
  });
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const dispatchMap = new Map(dispatchedToday.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const bookedMap = new Map<string, number>();
  const balanceOnHandMap = new Map<string, number>();
  // InventoryBalance is the source of truth: newly Packaged units remain BOOKED,
  // while legacy packages already moved to OUTGOING_TRANSIT are not counted here.
  for (const row of balances) {
    const quantity = row._sum.quantity ?? 0;
    if (row.bucket === 'BOOKED') {
      bookedMap.set(row.stockItemId, (bookedMap.get(row.stockItemId) ?? 0) + quantity);
    }
    balanceOnHandMap.set(
      row.stockItemId,
      (balanceOnHandMap.get(row.stockItemId) ?? 0) + quantity,
    );
  }
  const rows = [...new Set([...dispatchMap.keys(), ...bookedMap.keys(), ...balanceOnHandMap.keys()])]
    .map((id) => {
      const item = itemMap.get(id);
      return {
        image: item?.imageUrl ?? '',
        sku: item?.sku ?? id,
        product: item?.title ?? '',
        variant: item?.variantLabel ?? '',
        dispatchedToday: dispatchMap.get(id) ?? 0,
        reserved: bookedMap.get(id) ?? 0,
        returnedToday: returnedByItem.get(id) ?? 0,
        onHand: balanceOnHandMap.get(id) ?? 0,
      };
    })
    .filter((row) => row.dispatchedToday > 0 || row.reserved > 0)
    .sort((a, b) => b.dispatchedToday - a.dispatchedToday);
  return {
    definition: reportBySlug('dispatch-today')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'dispatchedToday', label: 'Dispatched today', numeric: true },
        { key: 'reserved', label: 'Booked (ledger)', numeric: true },
        { key: 'returnedToday', label: 'Returned today', numeric: true },
        { key: 'onHand', label: 'On hand', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        dispatchedToday: rows.reduce((sum, row) => sum + row.dispatchedToday, 0),
        reserved: rows.reduce((sum, row) => sum + row.reserved, 0),
        returnedToday: rows.reduce((sum, row) => sum + row.returnedToday, 0),
        onHand: rows.reduce((sum, row) => sum + row.onHand, 0),
      },
      note: 'Dispatched today is always today, whatever the date range says — it is a handoff sheet, not a historical report. Booked units include Ready Parcel packages that are physically out of racks but remain in the ledger until dispatch. Export it as CSV or PDF for dispatch coordination.',
    },
    headline: [
      { label: 'Dispatched today', value: String(rows.reduce((sum, row) => sum + row.dispatchedToday, 0)) },
      { label: 'Still Booked', value: String(rows.reduce((sum, row) => sum + row.reserved, 0)) },
      { label: 'Returned today', value: String(rows.reduce((sum, row) => sum + row.returnedToday, 0)) },
      { label: 'Variants', value: String(rows.length) },
    ],
  };
}

export async function readyToDispatch(filters: ReportFilters): Promise<ReportResult> {
  // This is a rack pick list: Packaged orders have left the rack and must not be picked again. Their ledger stays Booked until courier handoff.
  const lines = await prisma.orderLine.findMany({
    where: {
      order: {
        status: { in: ['CONFIRMED', 'READY_TO_DISPATCH'] },
        ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      },
      status: { in: ['CONFIRMED', 'READY_TO_DISPATCH'] },
    },
    select: { stockItemId: true, quantity: true, productTitle: true, variantLabel: true, sku: true, imageUrl: true },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; image: string | null; count: number; orders: number }>();
  for (const line of lines) {
    const entry = map.get(line.stockItemId) ?? { sku: line.sku, product: line.productTitle, variant: line.variantLabel, image: line.imageUrl, count: 0, orders: 0 };
    entry.count += line.quantity;
    entry.orders += 1;
    map.set(line.stockItemId, entry);
  }
  const rows = [...map.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => ({ image: entry.image ?? '', sku: entry.sku, product: entry.product, variant: entry.variant, count: entry.count, orders: entry.orders }));
  return {
    definition: reportBySlug('ready-to-dispatch')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'count', label: 'Total count', numeric: true },
        { key: 'orders', label: 'Orders', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, count: rows.reduce((sum, row) => sum + row.count, 0), orders: rows.reduce((sum, row) => sum + row.orders, 0) },
      note: 'Confirmed or ready orders not yet packaged and waiting for the courier. The Total count column is what the packers pick.',
    },
    headline: [
      { label: 'Units to pack', value: String(rows.reduce((sum, row) => sum + row.count, 0)) },
      { label: 'Variants', value: String(rows.length) },
    ],
  };
}
