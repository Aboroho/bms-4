import "server-only";

import { Prisma } from "@prisma/client";
import Decimal from "decimal.js";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import type { ProductInput, VariantCostInput } from "@/features/catalog/schemas";
import { writeActivity } from "@/lib/activity/write";
import { money } from "@/lib/money";

function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
}

export async function createProduct(actor: Actor, input: ProductInput) {
  const slug = slugify(input.slug || input.title);
  if (!slug) throw new Error("Add a title that can be used to create a product slug.");
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.create({
      data: {
        title: input.title,
        slug,
        baseSku: input.baseSku.toUpperCase(),
        description: input.description.trim() || null,
        categoryId: input.categoryId || null,
        brandId: input.brandId || null,
        sellingPrice: money(input.sellingPrice).toFixed(2),
        discountPrice: input.discountPrice ? money(input.discountPrice).toFixed(2) : null,
        currentCost: input.currentCost ? money(input.currentCost).toFixed(2) : null,
        primaryImageUrl: input.primaryImageUrl || null,
        status: input.status,
      },
    });
    const variant = await tx.variant.create({
      data: { productId: product.id, sku: input.baseSku.toUpperCase(), label: "Default", costMode: "INHERIT", status: input.status },
    });
    if (input.currentCost) {
      await tx.variantCostHistory.create({ data: { variantId: variant.id, previous: null, next: money(input.currentCost).toFixed(2), reason: input.costReason || "Initial current cost", actorId: actor.id } });
    }
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: product.id, action: "Product created",
      after: { title: product.title, baseSku: product.baseSku, status: product.status, sellingPrice: product.sellingPrice.toString() },
    });
    return product.id;
  });
}

export async function updateProduct(actor: Actor, productId: string, input: ProductInput) {
  if (!input.version) throw new Error("This product form is missing its version. Reload before saving.");
  const slug = slugify(input.slug || input.title);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.product.findUnique({ where: { id: productId }, include: { variants: { select: { id: true, costMode: true } } } });
    if (!existing) throw new Error("Product not found.");
    if (existing.version !== input.version) throw new Error("This product changed after you opened it. Reload and reapply your changes.");
    const nextBaseCost = input.currentCost ? money(input.currentCost) : null;
    const previousBaseCost = existing.currentCost;
    await tx.product.update({
      where: { id: productId },
      data: {
        title: input.title, slug, baseSku: input.baseSku.toUpperCase(), description: input.description.trim() || null,
        categoryId: input.categoryId || null, brandId: input.brandId || null,
        sellingPrice: money(input.sellingPrice).toFixed(2),
        discountPrice: input.discountPrice ? money(input.discountPrice).toFixed(2) : null,
        currentCost: nextBaseCost?.toFixed(2) ?? null,
        primaryImageUrl: input.primaryImageUrl || null, status: input.status, version: { increment: 1 },
      },
    });
    const costChanged = (previousBaseCost?.toString() ?? null) !== (nextBaseCost?.toString() ?? null);
    if (costChanged) {
      for (const variant of existing.variants.filter(({ costMode }) => costMode === "INHERIT")) {
        await tx.variantCostHistory.create({ data: { variantId: variant.id, previous: previousBaseCost, next: nextBaseCost, reason: input.costReason || "Inherited current cost changed with product", actorId: actor.id } });
      }
    }
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: productId, action: "Product updated",
      reason: costChanged ? input.costReason || "Product details and/or inherited current cost updated" : null,
      before: { title: existing.title, baseSku: existing.baseSku, status: existing.status, version: existing.version },
      after: { title: input.title, baseSku: input.baseSku.toUpperCase(), status: input.status, version: existing.version + 1, currentCostChanged: costChanged },
    });
    return productId;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function updateVariantCurrentCost(actor: Actor, input: VariantCostInput) {
  return prisma.$transaction(async (tx) => {
    const variant = await tx.variant.findUnique({
      where: { id: input.variantId },
      include: { product: { select: { currentCost: true } } },
    });
    if (!variant) throw new Error("Variant not found.");
    if (variant.version !== input.version) throw new Error("This variant changed after you opened it. Reload and try again.");
    const previous = variant.costMode === "OVERRIDE" ? variant.currentCost : variant.product.currentCost;
    const next = input.mode === "OVERRIDE" && input.currentCost ? money(input.currentCost) : input.mode === "OVERRIDE" ? null : variant.product.currentCost;
    await tx.variant.update({
      where: { id: variant.id },
      data: {
        costMode: input.mode,
        currentCost: input.mode === "OVERRIDE" && input.currentCost ? money(input.currentCost).toFixed(2) : null,
        version: { increment: 1 },
      },
    });
    if ((previous?.toString() ?? null) !== (next?.toString() ?? null)) {
      await tx.variantCostHistory.create({ data: { variantId: variant.id, previous, next, reason: input.reason, actorId: actor.id } });
    }
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Variant", recordId: variant.id,
      action: input.mode === "INHERIT" ? "Variant cost reset to inherited" : "Variant current cost changed", reason: input.reason,
      before: { mode: variant.costMode, version: variant.version }, after: { mode: input.mode, version: variant.version + 1, currentCostChanged: true },
    });
    return variant.id;
  });
}

export async function setProductStatus(actor: Actor, productId: string, status: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { status: true, version: true } });
    if (!product) throw new Error("Product not found.");
    const updated = await tx.product.updateMany({
      where: { id: productId, version: product.version },
      data: { status, archivedAt: status === "ARCHIVED" ? new Date() : null, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new Error("This product changed in another session. Reload before saving.");
    await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: productId, action: `Product ${status.toLowerCase()}`, before: { status: product.status }, after: { status } });
  });
}

export function costDifference(previous: Prisma.Decimal | null, next: Decimal | null): boolean {
  return (previous?.toString() ?? null) !== (next?.toString() ?? null);
}
