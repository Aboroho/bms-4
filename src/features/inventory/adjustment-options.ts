import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

export async function getAdjustmentOptions(actor: Actor) {
  const [stores, variants] = await Promise.all([
    prisma.store.findMany({ where: actor.isAdministrator ? { status: "ACTIVE" } : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
    prisma.variant.findMany({ where: { status: "ACTIVE", product: { status: { not: "ARCHIVED" } } }, take: 1000, orderBy: { sku: "asc" }, select: { id: true, sku: true, label: true, product: { select: { title: true } }, balances: { select: { storeId: true, onHand: true, reserved: true, damaged: true } } } }),
  ]);
  return { stores, variants: variants.map((variant) => ({ ...variant, productTitle: variant.product.title })) };
}
