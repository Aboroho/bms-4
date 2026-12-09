import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { accessibleStoreWhere } from "@/lib/stores/scope";

export async function getPurchases(actor: Actor, selectedStoreId: string | null, query?: string) {
  const storeWhere = accessibleStoreWhere(actor, selectedStoreId);
  const where = {
    ...storeWhere,
    ...(query ? { OR: [{ number: { contains: query } }, { supplierNameSnapshot: { contains: query } }, { invoiceNumber: { contains: query } }] } : {}),
  };
  const [rows, count] = await Promise.all([
    prisma.purchase.findMany({
      where, orderBy: { purchasedAt: "desc" }, take: 50,
      select: { id: true, number: true, purchasedAt: true, supplierNameSnapshot: true, status: true, store: { select: { name: true } }, lines: { select: { quantityOrdered: true, quantityReceived: true, plannedUnitCost: true } } },
    }),
    prisma.purchase.count({ where }),
  ]);
  return {
    count,
    rows: rows.map((purchase) => ({
      id: purchase.id, number: purchase.number, purchasedAt: purchase.purchasedAt,
      supplierName: purchase.supplierNameSnapshot, status: purchase.status, storeName: purchase.store.name,
      quantityOrdered: purchase.lines.reduce((sum, line) => sum + line.quantityOrdered, 0),
      quantityReceived: purchase.lines.reduce((sum, line) => sum + line.quantityReceived, 0),
      plannedValue: purchase.lines.reduce((sum, line) => sum + (line.plannedUnitCost ? Number(line.plannedUnitCost.toString()) * line.quantityOrdered : 0), 0),
      hasMissingPlannedCost: purchase.lines.some((line) => line.plannedUnitCost === null),
    })),
  };
}

export async function getPurchaseFormOptions(actor: Actor) {
  const [suppliers, stores, variants] = await Promise.all([
    prisma.supplier.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.store.findMany({ where: actor.isAdministrator ? { status: "ACTIVE" } : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.variant.findMany({ where: { status: "ACTIVE", product: { status: "ACTIVE" } }, take: 250, select: { id: true, sku: true, label: true, product: { select: { title: true, baseSku: true } } }, orderBy: { sku: "asc" } }),
  ]);
  return { suppliers, stores, variants: variants.map((v) => ({ id: v.id, sku: v.sku, label: v.label, title: v.product.title, baseSku: v.product.baseSku })) };
}
