import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import { businessDayRange } from '@/lib/dates';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import { effectiveLowStockThreshold } from '@/features/catalogue/domain/stock-policy';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { toStr } from './sales';

export async function currentStock(filters: ReportFilters): Promise<ReportResult> {
  // Availability is per bucket per store now (policy §9). A report row sums each
  // bucket across the stores the filter allows, so it reads like one ledger.
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
      stockItem: { isActive: true },
      bucket: { in: ['IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST'] },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: {
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          imageUrl: true,
          lowStockThreshold: true,
          currentCost: true,
          product: { select: { category: { select: { name: true } }, lowStockThreshold: true } },
        },
      },
    },
  });
  const map = new Map<string, { sku: string; title: string; variantLabel: string | null; category: string; available: number; booked: number; inAir: number; lostInAir: number; incoming: number; outgoing: number; damaged: number; complete: number; lost: number; threshold: number | null }>();
  for (const balance of balances) {
    const item = balance.stockItem;
    const entry =
      map.get(item.id) ??
      {
        sku: item.sku,
        title: item.title,
        variantLabel: item.variantLabel,
        category: item.product.category.name,
        available: 0,
        booked: 0,
        inAir: 0,
        lostInAir: 0,
        incoming: 0,
        outgoing: 0,
        damaged: 0,
        complete: 0,
        lost: 0,
        threshold: effectiveLowStockThreshold(item.product.lowStockThreshold, item.lowStockThreshold),
      };
    if (balance.bucket === 'AVAILABLE') entry.available += balance.quantity;
    if (balance.bucket === 'BOOKED') entry.booked += balance.quantity;
    if (balance.bucket === 'IN_AIR') entry.inAir += balance.quantity;
    if (balance.bucket === 'LOST_IN_AIR') entry.lostInAir += balance.quantity;
    if (balance.bucket === 'INCOMING_TRANSIT') entry.incoming += balance.quantity;
    if (balance.bucket === 'OUTGOING_TRANSIT') entry.outgoing += balance.quantity;
    if (balance.bucket === 'DAMAGED') entry.damaged += balance.quantity;
    if (balance.bucket === 'COMPLETE') entry.complete += balance.quantity;
    if (balance.bucket === 'LOST') entry.lost += balance.quantity;
    map.set(item.id, entry);
  }
  const all = [...map.values()].map((entry) => ({
    ...entry,
    onHand: entry.available + entry.booked,
  }));
  const filtered =
    filters.stockStatus === 'LOW'
      ? all.filter((entry) => entry.threshold !== null && entry.available <= entry.threshold)
      : filters.stockStatus === 'OUT'
        ? all.filter((entry) => entry.available <= 0)
        : filters.stockStatus === 'BOOKED'
          ? all.filter((entry) => entry.booked > 0)
          : filters.stockStatus === 'IN_TRANSIT'
            ? all.filter((entry) => entry.incoming > 0 || entry.outgoing > 0)
            : filters.stockStatus === 'DAMAGED'
              ? all.filter((entry) => entry.damaged > 0)
              : all;
  const rows = filtered
    .sort((a, b) => a.available - b.available)
    .map((entry) => ({
      sku: entry.sku,
      product: entry.title,
      variant: entry.variantLabel,
      category: entry.category,
      onHand: entry.onHand,
      booked: entry.booked,
      available: entry.available,
      inAir: entry.inAir,
      lostInAir: entry.lostInAir,
      incoming: entry.incoming,
      outgoing: entry.outgoing,
      damaged: entry.damaged,
      complete: entry.complete,
      lost: entry.lost,
    }));
  const totals = rows.reduce(
    (acc, row) => ({
      onHand: acc.onHand + Number(row.onHand),
      booked: acc.booked + Number(row.booked),
      available: acc.available + Number(row.available),
      inAir: acc.inAir + Number(row.inAir),
      lostInAir: acc.lostInAir + Number(row.lostInAir),
      incoming: acc.incoming + Number(row.incoming),
      outgoing: acc.outgoing + Number(row.outgoing),
      damaged: acc.damaged + Number(row.damaged),
      complete: acc.complete + Number(row.complete),
      lost: acc.lost + Number(row.lost),
    }),
    { onHand: 0, booked: 0, available: 0, inAir: 0, lostInAir: 0, incoming: 0, outgoing: 0, damaged: 0, complete: 0, lost: 0 },
  );
  return {
    definition: reportBySlug('current-stock')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'category', label: 'Category' },
        { key: 'onHand', label: 'On hand', numeric: true },
        { key: 'booked', label: 'Booked', numeric: true },
        { key: 'available', label: 'Available', numeric: true },
        { key: 'inAir', label: 'In air', numeric: true },
        { key: 'lostInAir', label: 'Lost in air', numeric: true },
        { key: 'incoming', label: 'Incoming transit', numeric: true },
        { key: 'outgoing', label: 'Outgoing transit', numeric: true },
        { key: 'damaged', label: 'Damaged', numeric: true },
        { key: 'complete', label: 'Complete', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, category: null, ...totals },
      note: 'Available is the stored sellable balance. On hand is derived as Available + Booked; booked units are promised to an order, while damaged and lost units are not sellable.',
    },
    headline: [
      { label: 'Variants', value: String(rows.length) },
      { label: 'On-hand units', value: String(totals.onHand) },
      { label: 'Available units', value: String(totals.available) },
      { label: 'Booked', value: String(totals.booked) },
      { label: 'Damaged', value: String(totals.damaged) },
    ],
    drilldown: '/inventory',
  };
}

export async function stockByStore(filters: ReportFilters): Promise<ReportResult> {
  const stores = await prisma.store.findMany({
    where: { ...(filters.storeIds ? { id: { in: filters.storeIds } } : {}), isActive: true, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const balances = await prisma.inventoryBalance.findMany({
    where: { storeId: { in: stores.map((store) => store.id) }, bucket: { in: ['AVAILABLE', 'BOOKED'] }, stockItem: { isActive: true } },
    select: {
      storeId: true,
      quantity: true,
      stockItem: { select: { id: true, sku: true, title: true, variantLabel: true } },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; byStore: Record<string, number> }>();
  for (const balance of balances) {
    const key = balance.stockItem.id;
    const entry = map.get(key) ?? { sku: balance.stockItem.sku, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, byStore: {} };
    if (balance.storeId) entry.byStore[balance.storeId] = (entry.byStore[balance.storeId] ?? 0) + balance.quantity;
    map.set(key, entry);
  }
  const rows = [...map.values()]
    .map((entry) => {
      const row: Record<string, string | number | null> = { sku: entry.sku, product: entry.product, variant: entry.variant };
      for (const store of stores) row[`store_${store.id}`] = entry.byStore[store.id] ?? 0;
      row.total = stores.reduce((sum, store) => sum + (entry.byStore[store.id] ?? 0), 0);
      return row;
    })
    .sort((a, b) => Number(b.total) - Number(a.total));
  return {
    definition: reportBySlug('stock-by-store')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        ...stores.map((store) => ({ key: `store_${store.id}`, label: store.name, numeric: true })),
        { key: 'total', label: 'Total on hand', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        ...Object.fromEntries(stores.map((store) => [`store_${store.id}`, rows.reduce((sum, row) => sum + Number(row[`store_${store.id}`] ?? 0), 0)])),
        total: rows.reduce((sum, row) => sum + Number(row.total), 0),
      },
    },
    headline: [
      { label: 'Stores', value: String(stores.length) },
      { label: 'Variants', value: String(rows.length) },
      { label: 'Units on hand', value: String(rows.reduce((sum, row) => sum + Number(row.total), 0)) },
    ],
    chart: {
      label: 'On hand',
      points: stores.map((store) => ({
        label: store.name,
        value: rows.reduce((sum, row) => sum + Number(row[`store_${store.id}`] ?? 0), 0),
      })),
    },
  };
}

export async function stockMovement(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const storeFilter = filters.storeIds
    ? { OR: [{ sourceStoreId: { in: filters.storeIds } }, { destinationStoreId: { in: filters.storeIds } }] }
    : {};
  const [inRows, outRows, openingIn, openingOut] = await Promise.all([
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId'],
      where: { createdAt: { gte: start, lte: end }, destinationBucket: 'AVAILABLE', ...storeFilter, ...(filters.movementType ? { movementType: filters.movementType as never } : {}) },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId'],
      where: { createdAt: { gte: start, lte: end }, sourceBucket: 'AVAILABLE', ...storeFilter, ...(filters.movementType ? { movementType: filters.movementType as never } : {}) },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({ by: ['stockItemId'], where: { createdAt: { lt: start }, destinationBucket: 'AVAILABLE', ...storeFilter }, _sum: { quantity: true } }),
    prisma.inventoryMovement.groupBy({ by: ['stockItemId'], where: { createdAt: { lt: start }, sourceBucket: 'AVAILABLE', ...storeFilter }, _sum: { quantity: true } }),
  ]);
  const openingMap = new Map<string, number>();
  for (const row of openingIn) openingMap.set(row.stockItemId, row._sum.quantity ?? 0);
  for (const row of openingOut) openingMap.set(row.stockItemId, (openingMap.get(row.stockItemId) ?? 0) - (row._sum.quantity ?? 0));
  const inMap = new Map(inRows.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const outMap = new Map(outRows.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const ids = new Set<string>([...inMap.keys(), ...outMap.keys()]);
  const items = await prisma.stockItem.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, sku: true, title: true, variantLabel: true },
  });
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const rows = [...ids]
    .map((id) => {
      const item = itemMap.get(id);
      const opening = openingMap.get(id) ?? 0;
      const unitsIn = inMap.get(id) ?? 0;
      const unitsOut = outMap.get(id) ?? 0;
      return {
        sku: item?.sku ?? id,
        product: item?.title ?? '',
        variant: item?.variantLabel ?? null,
        opening,
        in: unitsIn,
        out: unitsOut,
        closing: opening + unitsIn - unitsOut,
      };
    })
    .sort((a, b) => Math.abs(b.in - b.out) - Math.abs(a.in - a.out));
  return {
    definition: reportBySlug('stock-movement')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'opening', label: 'Opening', numeric: true },
        { key: 'in', label: 'In', numeric: true },
        { key: 'out', label: 'Out', numeric: true },
        { key: 'closing', label: 'Closing', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        opening: rows.reduce((sum, row) => sum + row.opening, 0),
        in: rows.reduce((sum, row) => sum + row.in, 0),
        out: rows.reduce((sum, row) => sum + row.out, 0),
        closing: rows.reduce((sum, row) => sum + row.closing, 0),
      },
      note: 'Available bucket only: In is every movement landing in Available, Out is every movement leaving it. Booked, transit and damaged quantities live in their own buckets; physical on-hand is Available + Booked.',
    },
    headline: [
      { label: 'Units in', value: String(rows.reduce((sum, row) => sum + row.in, 0)) },
      { label: 'Units out', value: String(rows.reduce((sum, row) => sum + row.out, 0)) },
      { label: 'Closing units', value: String(rows.reduce((sum, row) => sum + row.closing, 0)) },
    ],
  };
}

export async function lowStock(filters: ReportFilters): Promise<ReportResult> {
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      bucket: 'AVAILABLE',
      stockItem: { isActive: true, lowStockThreshold: { not: null } },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: { select: { id: true, sku: true, title: true, variantLabel: true, lowStockThreshold: true, imageUrl: true } },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; available: number; threshold: number }>();
  for (const balance of balances) {
    if (balance.stockItem.lowStockThreshold === null) continue;
    const entry =
      map.get(balance.stockItem.id) ??
      { sku: balance.stockItem.sku, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, available: 0, threshold: balance.stockItem.lowStockThreshold };
    entry.available += balance.quantity;
    map.set(balance.stockItem.id, entry);
  }
  const rows = [...map.values()]
    .map((entry) => ({
      sku: entry.sku,
      product: entry.product,
      variant: entry.variant,
      available: entry.available,
      threshold: entry.threshold,
      shortfall: Math.max(0, entry.threshold - entry.available),
    }))
    .filter((row) => row.available <= row.threshold)
    .sort((a, b) => b.shortfall - a.shortfall);
  return {
    definition: reportBySlug('low-stock')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'available', label: 'Available', numeric: true },
        { key: 'threshold', label: 'Threshold', numeric: true },
        { key: 'shortfall', label: 'Shortfall', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, available: rows.reduce((sum, row) => sum + row.available, 0), threshold: null, shortfall: rows.reduce((sum, row) => sum + row.shortfall, 0) },
      note: 'Only variants with a low-stock threshold set appear here. Available is the stored sellable balance; Booked is excluded.'
    },
    headline: [
      { label: 'Variants low', value: String(rows.length) },
      { label: 'Units needed', value: String(rows.reduce((sum, row) => sum + row.shortfall, 0)) },
    ],
    drilldown: '/inventory?stock=LOW',
  };
}

export async function inventoryValuation(filters: ReportFilters, showCosts: boolean): Promise<ReportResult> {
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
      bucket: { in: ['AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT'] },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: {
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          sellingPrice: true,
          currentCost: true,
        },
      },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; units: number; cost: Prisma.Decimal; retail: Prisma.Decimal }>();
  for (const balance of balances) {
    // Cost lives on the variant (§6); receipts keep their own historical cost and
    // there is no weighted-average column any more.
    const costPerUnit = dec(balance.stockItem.currentCost ?? 0);
    const key = balance.stockItem.sku;
    const entry = map.get(key) ?? { sku: key, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, units: 0, cost: dec(0), retail: dec(0) };
    // Available + Booked make up on hand; in-transit units are stock the business owns.
    const units = balance.quantity;
    entry.units += units;
    entry.cost = entry.cost.plus(costPerUnit.times(units));
    entry.retail = entry.retail.plus(dec(balance.stockItem.sellingPrice).times(units));
    map.set(key, entry);
  }
  const rows = [...map.values()]
    .sort((a, b) =>
      showCosts
        ? Number(b.cost) - Number(a.cost)
        : Number(b.retail) - Number(a.retail),
    )
    .map((entry) => ({
      sku: entry.sku,
      product: entry.product,
      variant: entry.variant,
      units: entry.units,
      unitCost: showCosts ? toStr(entry.units === 0 ? dec(0) : entry.cost.div(entry.units)) : null,
      value: showCosts ? toStr(entry.cost) : null,
      retail: toStr(entry.retail),
    }));
  const cost = [...map.values()].reduce((sum, entry) => sum.plus(entry.cost), dec(0));
  const retail = [...map.values()].reduce((sum, entry) => sum.plus(entry.retail), dec(0));
  return {
    definition: reportBySlug('inventory-valuation')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'units', label: 'Units', numeric: true },
        { key: 'unitCost', label: 'Unit cost', numeric: true, money: true },
        { key: 'value', label: 'Value', numeric: true, money: true },
        { key: 'retail', label: 'Retail value', numeric: true, money: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        units: rows.reduce((sum, row) => sum + Number(row.units), 0),
        unitCost: null,
        value: showCosts ? toStr(cost) : null,
        retail: toStr(retail),
      },
      note: 'Valued at each variant\'s current unit cost × units held (on hand and incoming transit). Damaged and lost units are excluded — they have no saleable value.',
    },
    headline: [
      { label: 'Retail value', value: retail.toFixed(2) },
      ...(showCosts ? [{ label: 'Cost value', value: cost.toFixed(2) }, { label: 'Potential margin', value: `${pct(retail.minus(cost), retail)}%` }] : []),
    ],
  };
}

export const pct = (part: Prisma.Decimal | number, whole: Prisma.Decimal | number) => {
  const w = dec(whole);
  return w.isZero() ? 0 : Number(dec(part).div(w).times(100).toFixed(1));
};
