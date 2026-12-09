import "server-only";

import { Prisma } from "@prisma/client";
import Decimal from "decimal.js";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { getDhakaDayBounds, BUSINESS_TIME_ZONE } from "@/lib/dates";
import { accessibleStoreIds, accessibleStoreWhere } from "@/lib/stores/scope";
import { formatBDT, money } from "@/lib/money";

const REALIZED_LINE_STATUSES = ["DELIVERED", "RETURN_PROCESSING", "RETURNED", "DAMAGED", "EXCHANGE_PROCESSING", "EXCHANGED"] as const;
const OPEN_STATUSES = ["PENDING", "PRE_ORDER", "ON_HOLD", "CONFIRMED", "READY_TO_DISPATCH"] as const;

type InventorySummaryRow = {
  onHand: bigint | number | null;
  reserved: bigint | number | null;
  pendingInspection: bigint | number | null;
  damaged: bigint | number | null;
  lowStock: bigint | number | null;
  outOfStock: bigint | number | null;
  negativeStock: bigint | number | null;
  valuation: Prisma.Decimal | string | number | null;
  unvalued: bigint | number | null;
  inTransit: bigint | number | null;
};

function asNumber(value: bigint | number | null | undefined): number {
  return Number(value ?? 0);
}

export async function getOverviewData(actor: Actor, selectedStoreId: string | null) {
  const orderScope = accessibleStoreWhere(actor, selectedStoreId);
  const { start, end } = getDhakaDayBounds();
  const settings = await prisma.generalSettings.findUnique({ where: { id: 1 }, select: { lowStockThreshold: true } });
  const threshold = settings?.lowStockThreshold ?? 5;

  const purchaseStoreWhere = selectedStoreId ? { storeId: selectedStoreId } : actor.isAdministrator ? {} : { storeId: { in: actor.assignedStoreIds } };
  const [ordersToday, openOrders, recentOrders, realizedLines, unresolvedWarnings, pendingPurchases, transfersAwaitingReceipt, summaryRows] = await Promise.all([
    prisma.order.count({ where: { ...orderScope, orderAt: { gte: start, lt: end } } }),
    prisma.order.count({ where: { ...orderScope, status: { in: [...OPEN_STATUSES] } } }),
    prisma.order.findMany({
      where: orderScope,
      orderBy: { orderAt: "desc" },
      take: 6,
      select: { id: true, number: true, orderAt: true, customerNameSnapshot: true, status: true, channel: true, customerCollectable: true, store: { select: { name: true } } },
    }),
    prisma.orderLine.findMany({
      where: {
        deliveredAt: { gte: start, lt: end },
        status: { in: [...REALIZED_LINE_STATUSES] },
        order: orderScope,
      },
      select: { orderId: true, lineTotal: true, orderDiscountAllocation: true },
    }),
    prisma.orderWarning.count({ where: { isResolved: false, order: orderScope } }),
    prisma.purchase.count({ where: { ...purchaseStoreWhere, status: { in: ["PENDING", "PARTIALLY_RECEIVED"] } } }),
    prisma.storeTransfer.count({ where: { status: "IN_TRANSIT", ...(selectedStoreId ? { destinationStoreId: selectedStoreId } : actor.isAdministrator ? {} : { destinationStoreId: { in: actor.assignedStoreIds } }) } }),
    getInventorySummary(actor, selectedStoreId, threshold),
  ]);

  const realizedOrderIds = [...new Set(realizedLines.map(({ orderId }) => orderId))];
  let netSales = new Decimal(0);
  for (const line of realizedLines) netSales = netSales.plus(line.lineTotal.minus(line.orderDiscountAllocation).toString());
  if (realizedOrderIds.length) {
    const deliveryCharges = await prisma.order.findMany({
      where: { id: { in: realizedOrderIds } },
      select: { deliveryCharge: true },
    });
    for (const order of deliveryCharges) netSales = netSales.plus(order.deliveryCharge.toString());
  }

  const summary = summaryRows[0];
  const inventory = {
    onHand: asNumber(summary?.onHand),
    reserved: asNumber(summary?.reserved),
    available: asNumber(summary?.onHand) - asNumber(summary?.reserved),
    pendingInspection: asNumber(summary?.pendingInspection),
    damaged: asNumber(summary?.damaged),
    lowStock: asNumber(summary?.lowStock),
    outOfStock: asNumber(summary?.outOfStock),
    negativeStock: asNumber(summary?.negativeStock),
    inTransit: asNumber(summary?.inTransit),
    valuation: actor.isAdministrator || actor.permissions.has("costs.view") ? formatBDT(summary?.valuation?.toString?.() ?? String(summary?.valuation ?? 0)) : null,
    unvalued: actor.isAdministrator || actor.permissions.has("costs.view") ? asNumber(summary?.unvalued) : null,
  };

  const chartStart = new Date(start.getTime() - 6 * 24 * 60 * 60 * 1000);
  const dailyOrderRows = await prisma.order.findMany({
    where: { ...orderScope, orderAt: { gte: chartStart, lt: end } },
    select: { orderAt: true },
  });
  const dailyMap = new Map<string, number>();
  for (const order of dailyOrderRows) {
    const key = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(order.orderAt);
    dailyMap.set(key, (dailyMap.get(key) ?? 0) + 1);
  }
  const dailyOrders = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(start.getTime() - (6 - index) * 24 * 60 * 60 * 1000);
    const key = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    return { date: date.toLocaleDateString("en-GB", { timeZone: BUSINESS_TIME_ZONE, weekday: "short" }), value: dailyMap.get(key) ?? 0 };
  });

  return {
    ordersToday,
    openOrders,
    recentOrders: recentOrders.map((order) => ({ ...order, customerCollectable: formatBDT(order.customerCollectable.toString()) })),
    netSalesToday: formatBDT(money(netSales).toString()),
    inventory,
    unresolvedWarnings,
    pendingPurchases,
    transfersAwaitingReceipt,
    dailyOrders,
  };
}

async function getInventorySummary(actor: Actor, selectedStoreId: string | null, threshold: number) {
  const storeIds = accessibleStoreIds(actor, selectedStoreId);
  const storeClause = storeIds === null
    ? Prisma.empty
    : storeIds.length
      ? Prisma.sql`AND b.storeId IN (${Prisma.join(storeIds)})`
      : Prisma.sql`AND 1 = 0`;
  const includeCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const costExpr = Prisma.sql`CASE WHEN v.costMode = 'OVERRIDE' THEN v.currentCost ELSE p.currentCost END`;
  const valueExpr = includeCosts ? Prisma.sql`SUM(CASE WHEN ${costExpr} IS NOT NULL THEN b.onHand * ${costExpr} ELSE 0 END)` : Prisma.sql`0`;
  const unvaluedExpr = includeCosts ? Prisma.sql`SUM(CASE WHEN ${costExpr} IS NULL AND b.onHand > 0 THEN b.onHand ELSE 0 END)` : Prisma.sql`0`;
  const rows = await prisma.$queryRaw<InventorySummaryRow[]>(Prisma.sql`
    SELECT
      COALESCE(SUM(b.onHand), 0) AS onHand,
      COALESCE(SUM(b.reserved), 0) AS reserved,
      COALESCE(SUM(b.pendingInspection), 0) AS pendingInspection,
      COALESCE(SUM(b.damaged), 0) AS damaged,
      COALESCE(SUM(CASE WHEN b.onHand - b.reserved > 0 AND b.onHand - b.reserved <= COALESCE(v.lowStockThreshold, ${threshold}) THEN 1 ELSE 0 END), 0) AS lowStock,
      COALESCE(SUM(CASE WHEN b.onHand - b.reserved <= 0 THEN 1 ELSE 0 END), 0) AS outOfStock,
      COALESCE(SUM(CASE WHEN b.onHand < 0 THEN 1 ELSE 0 END), 0) AS negativeStock,
      ${valueExpr} AS valuation,
      COALESCE(${unvaluedExpr}, 0) AS unvalued,
      COALESCE((SELECT SUM(tl.quantitySent) FROM TransferLine tl JOIN StoreTransfer st ON st.id = tl.transferId WHERE st.status = 'IN_TRANSIT' AND (1=1 ${storeIds === null ? Prisma.empty : storeIds.length ? Prisma.sql`AND st.destinationStoreId IN (${Prisma.join(storeIds)})` : Prisma.sql`AND 1=0`})), 0) AS inTransit
    FROM StoreInventory b
    JOIN Variant v ON v.id = b.variantId
    JOIN Product p ON p.id = v.productId
    WHERE 1 = 1 ${storeClause}
  `);
  return rows;
}
