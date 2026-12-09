import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { accessibleStoreWhere } from "@/lib/stores/scope";

export async function getOrders(actor: Actor, selectedStoreId: string | null, options: { query?: string; status?: string; page?: number }) {
  const page = Math.max(1, options.page ?? 1);
  const query = options.query?.trim();
  const storeWhere = accessibleStoreWhere(actor, selectedStoreId);
  const allowedStatuses = ["PENDING", "PRE_ORDER", "ON_HOLD", "CONFIRMED", "READY_TO_DISPATCH", "DISPATCHED", "DELIVERED", "PARTIALLY_DELIVERED", "RETURN_PROCESSING", "RETURNED", "DAMAGED", "EXCHANGE_PROCESSING", "PARTIALLY_EXCHANGED", "EXCHANGED", "CANCELLED"] as const;
  const validStatus = allowedStatuses.includes(options.status as (typeof allowedStatuses)[number]) ? options.status as (typeof allowedStatuses)[number] : undefined;
  const where = {
    ...storeWhere,
    ...(validStatus ? { status: validStatus } : {}),
    ...(query ? { OR: [
      { number: { contains: query } }, { customerNameSnapshot: { contains: query } }, { phoneSnapshot: { contains: query } },
      { consignmentId: { contains: query } }, { trackingCode: { contains: query } },
    ] } : {}),
  };
  const [rows, count, statuses] = await Promise.all([
    prisma.order.findMany({
      where, orderBy: { orderAt: "desc" }, skip: (page - 1) * 25, take: 25,
      select: { id: true, number: true, orderAt: true, channel: true, status: true, courierStatus: true, settlementStatus: true, customerNameSnapshot: true, phoneSnapshot: true, customerCollectable: true, courierSyncRequired: true, lineResolutionNeeded: true, exchangedGoodsReceived: true, store: { select: { name: true } }, _count: { select: { lines: true } } },
    }),
    prisma.order.count({ where }),
    prisma.order.groupBy({ by: ["status"], where: storeWhere, _count: { _all: true } }),
  ]);
  return {
    page, pageCount: Math.max(1, Math.ceil(count / 25)), count,
    statuses: Object.fromEntries(statuses.map((item) => [item.status, item._count._all])) as Record<string, number>,
    rows: rows.map((row) => ({ ...row, customerCollectable: row.customerCollectable.toString() })),
  };
}

export async function getOrderFormOptions(actor: Actor) {
  const stores = await prisma.store.findMany({
    where: actor.isAdministrator ? { status: "ACTIVE" } : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" },
    select: { id: true, name: true, code: true }, orderBy: { name: "asc" },
  });
  const storeIds = actor.isAdministrator ? null : actor.assignedStoreIds;
  const variants = await prisma.variant.findMany({
    where: { status: "ACTIVE", product: { status: "ACTIVE" } },
    take: 250,
    orderBy: [{ product: { title: "asc" } }, { sku: "asc" }],
    select: {
      id: true, sku: true, label: true, sellingPrice: true, discountPrice: true,
      product: { select: { title: true, baseSku: true, sellingPrice: true, discountPrice: true, primaryImageUrl: true } },
      balances: { where: storeIds ? { storeId: { in: storeIds } } : undefined, select: { storeId: true, onHand: true, reserved: true, store: { select: { name: true } } } },
    },
  });
  return {
    stores,
    variants: variants.map((variant) => ({
      id: variant.id, sku: variant.sku, label: variant.label,
      productTitle: variant.product.title, baseSku: variant.product.baseSku, imageUrl: variant.product.primaryImageUrl,
      sellingPrice: (variant.sellingPrice ?? variant.product.sellingPrice).toString(),
      discountPrice: (variant.discountPrice ?? variant.product.discountPrice)?.toString() ?? null,
      balances: variant.balances.map((balance) => ({ storeId: balance.storeId, storeName: balance.store.name, available: balance.onHand - balance.reserved })),
    })),
  };
}
