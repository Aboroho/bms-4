import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { accessibleStoreIds } from "@/lib/stores/scope";

export type InventorySummary = {
  onHand: number; reserved: number; available: number; pendingInspection: number; damaged: number;
  lowStock: number; outOfStock: number; negativeStock: number; valuation: string | null; unvaluedUnits: number;
};

function asCount(value: bigint | number | null): number { return Number(value ?? 0); }

export async function getInventorySummary(actor: Actor, selectedStoreId: string | null): Promise<InventorySummary> {
  const ids = accessibleStoreIds(actor, selectedStoreId);
  const storeClause = ids === null ? Prisma.empty : ids.length ? Prisma.sql`AND b.storeId IN (${Prisma.join(ids)})` : Prisma.sql`AND 1=0`;
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const settings = await prisma.generalSettings.findUnique({ where: { id: 1 }, select: { lowStockThreshold: true } });
  const threshold = settings?.lowStockThreshold ?? 5;
  const cost = Prisma.sql`CASE WHEN v.costMode = 'OVERRIDE' THEN v.currentCost ELSE p.currentCost END`;
  const valuationSql = canViewCosts ? Prisma.sql`SUM(CASE WHEN ${cost} IS NULL THEN 0 ELSE b.onHand * ${cost} END)` : Prisma.sql`NULL`;
  const unvaluedSql = canViewCosts ? Prisma.sql`SUM(CASE WHEN ${cost} IS NULL AND b.onHand > 0 THEN b.onHand ELSE 0 END)` : Prisma.sql`0`;
  type Row = { onHand: bigint | number; reserved: bigint | number; pendingInspection: bigint | number; damaged: bigint | number; lowStock: bigint | number; outOfStock: bigint | number; negativeStock: bigint | number; valuation: Prisma.Decimal | string | number | null; unvalued: bigint | number };
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT COALESCE(SUM(b.onHand),0) onHand,
      COALESCE(SUM(b.reserved),0) reserved,
      COALESCE(SUM(b.pendingInspection),0) pendingInspection,
      COALESCE(SUM(b.damaged),0) damaged,
      COALESCE(SUM(CASE WHEN b.onHand-b.reserved > 0 AND b.onHand-b.reserved <= COALESCE(v.lowStockThreshold, ${threshold}) THEN 1 ELSE 0 END),0) lowStock,
      COALESCE(SUM(CASE WHEN b.onHand-b.reserved <= 0 THEN 1 ELSE 0 END),0) outOfStock,
      COALESCE(SUM(CASE WHEN b.onHand < 0 THEN 1 ELSE 0 END),0) negativeStock,
      ${valuationSql} valuation,
      COALESCE(${unvaluedSql},0) unvalued
    FROM StoreInventory b
    JOIN Variant v ON v.id=b.variantId JOIN Product p ON p.id=v.productId
    WHERE 1=1 ${storeClause}
  `);
  const row = rows[0];
  const onHand = asCount(row?.onHand ?? 0);
  const reserved = asCount(row?.reserved ?? 0);
  return {
    onHand, reserved, available: onHand - reserved,
    pendingInspection: asCount(row?.pendingInspection ?? 0), damaged: asCount(row?.damaged ?? 0),
    lowStock: asCount(row?.lowStock ?? 0), outOfStock: asCount(row?.outOfStock ?? 0), negativeStock: asCount(row?.negativeStock ?? 0),
    valuation: canViewCosts && row?.valuation !== null ? String(row?.valuation ?? "0") : null,
    unvaluedUnits: canViewCosts ? asCount(row?.unvalued ?? 0) : 0,
  };
}

export async function getInventoryRows(actor: Actor, selectedStoreId: string | null, query?: string) {
  const ids = accessibleStoreIds(actor, selectedStoreId);
  const storeWhere = ids === null ? undefined : { in: ids };
  const showCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const rows = await prisma.product.findMany({
    where: {
      ...(query ? { OR: [{ title: { contains: query } }, { baseSku: { contains: query } }, { variants: { some: { sku: { contains: query } } } }] } : {}),
      variants: { some: { balances: { some: { ...(storeWhere ? { storeId: storeWhere } : {}) } } } },
    },
    orderBy: { title: "asc" },
    take: 60,
    select: {
      id: true, title: true, baseSku: true, primaryImageUrl: true,
      category: { select: { name: true } }, brand: { select: { name: true } },
      variants: {
        orderBy: { sku: "asc" },
        select: {
          id: true, sku: true, label: true, status: true, costMode: true, currentCost: showCosts,
          lowStockThreshold: true,
          product: { select: { currentCost: showCosts } },
          balances: {
            where: storeWhere ? { storeId: storeWhere } : undefined,
            select: { storeId: true, onHand: true, reserved: true, pendingInspection: true, damaged: true, store: { select: { name: true, code: true } } },
          },
        },
      },
    },
  });
  const transferWhere = {
    status: "IN_TRANSIT" as const,
    ...(selectedStoreId ? { destinationStoreId: selectedStoreId } : actor.isAdministrator ? {} : { destinationStoreId: { in: actor.assignedStoreIds } }),
  };
  const transitRows = await prisma.transferLine.findMany({ where: { transfer: transferWhere }, select: { variantId: true, quantitySent: true } });
  const transit = new Map<string, number>();
  for (const line of transitRows) transit.set(line.variantId, (transit.get(line.variantId) ?? 0) + line.quantitySent);

  return rows.map((product) => ({
    ...product,
    variants: product.variants.map((variant) => {
      const onHand = variant.balances.reduce((sum, balance) => sum + balance.onHand, 0);
      const reserved = variant.balances.reduce((sum, balance) => sum + balance.reserved, 0);
      const effectiveCost = variant.costMode === "OVERRIDE" ? variant.currentCost : variant.product.currentCost;
      return {
        id: variant.id, sku: variant.sku, label: variant.label, status: variant.status,
        onHand, reserved, available: onHand - reserved,
        pendingInspection: variant.balances.reduce((sum, balance) => sum + balance.pendingInspection, 0),
        damaged: variant.balances.reduce((sum, balance) => sum + balance.damaged, 0),
        inTransit: transit.get(variant.id) ?? 0,
        currentCost: showCosts ? effectiveCost?.toString() ?? null : null,
        lowStockThreshold: variant.lowStockThreshold,
        byStore: variant.balances.map((balance) => ({ name: balance.store.name, code: balance.store.code, onHand: balance.onHand, reserved: balance.reserved, available: balance.onHand - balance.reserved })),
      };
    }),
  }));
}
