"use server";

import { revalidatePath } from "next/cache";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { productSchema, variantCostSchema, variantUpdateSchema } from "@/features/catalog/schemas";
import { createProduct, permanentlyDeleteProduct, setProductStatus, updateProduct, updateVariant, updateVariantCurrentCost } from "@/features/catalog/service";

function hasCostPermission(actor: Awaited<ReturnType<typeof requirePermission>>) {
  return actor.isAdministrator || actor.permissions.has("costs.view");
}

function uniqueError(error: unknown, fallback: string) {
  if (error instanceof Error && "code" in error && error.code === "P2002") return "That slug or SKU is already in use.";
  return error instanceof Error ? error.message : fallback;
}

export async function createProductAction(input: unknown) {
  const actor = await requirePermission("products.create");
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the product details." };
  if (!hasCostPermission(actor) && (parsed.data.currentCost || parsed.data.variants.some((variant) => variant.costMode === "OVERRIDE" || variant.currentCost))) {
    return { ok: false, message: "You do not have permission to set purchase costs." };
  }
  try {
    const id = await createProduct(actor, parsed.data);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Product created.", id };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not create product.") };
  }
}

export async function updateProductAction(productId: string, input: unknown) {
  const actor = await requirePermission("products.edit");
  if (typeof productId !== "string" || !productId.trim() || productId.length > 191) return { ok: false, message: "Product not found." };
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the product details." };
  let values = parsed.data;
  if (!hasCostPermission(actor)) {
    if (values.currentCost || values.variants.some((variant) => variant.costMode === "OVERRIDE" || variant.currentCost)) {
      return { ok: false, message: "You do not have permission to change purchase costs." };
    }
    const existing = await prisma.product.findUnique({ where: { id: productId }, select: { currentCost: true, variants: { select: { id: true, sku: true, costMode: true, currentCost: true } } } });
    if (!existing) return { ok: false, message: "Product not found." };
    const existingVariants = new Map(existing.variants.map((variant) => [variant.id, variant]));
    values = {
      ...values,
      currentCost: existing.currentCost?.toString() ?? "",
      variants: values.variants.map((variant) => {
        const prior = variant.id ? existingVariants.get(variant.id) : undefined;
        return prior ? { ...variant, costMode: prior.costMode, currentCost: prior.currentCost?.toString() ?? "" } : variant;
      }),
    };
  }
  try {
    await updateProduct(actor, productId, values);
    revalidatePath("/products");
    revalidatePath(`/products/${productId}`);
    revalidatePath("/inventory");
    return { ok: true, message: "Product updated." };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not update product.") };
  }
}

export async function updateVariantAction(input: unknown) {
  const actor = await requirePermission("products.edit");
  const parsed = variantUpdateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check variant details." };
  const canViewCosts = hasCostPermission(actor);
  if (!canViewCosts && (parsed.data.costMode || parsed.data.currentCost)) return { ok: false, message: "You do not have permission to change purchase costs." };
  try {
    await updateVariant(actor, parsed.data);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Variant updated." };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not update variant.") };
  }
}

export async function updateVariantCostAction(input: unknown) {
  const actor = await requirePermission("products.edit");
  if (!hasCostPermission(actor)) return { ok: false, message: "You do not have permission to view or change purchase costs." };
  const parsed = variantCostSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check purchase cost details." };
  try {
    await updateVariantCurrentCost(actor, parsed.data);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Variant purchase cost updated. Historical snapshots remain unchanged." };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not update variant purchase cost.") };
  }
}

export async function setProductStatusAction(productId: string, status: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
  if (typeof productId !== "string" || !productId.trim() || productId.length > 191) return { ok: false, message: "Product not found." };
  if (!["ACTIVE", "INACTIVE", "ARCHIVED"].includes(status)) return { ok: false, message: "Choose a valid product status." };
  if (status === "ARCHIVED") await requirePermission("products.archive");
  else if (status === "ACTIVE") await requirePermission("products.edit");
  else {
    const existing = await prisma.product.findUnique({ where: { id: productId }, select: { status: true } });
    if (!existing) return { ok: false, message: "Product not found." };
    await requirePermission(existing.status === "ARCHIVED" ? "products.restore" : "products.edit");
  }
  const actor = status === "ARCHIVED" ? await requirePermission("products.archive") : status === "ACTIVE" ? await requirePermission("products.edit") : await requireAnyPermission(["products.edit", "products.restore"]);
  try {
    await setProductStatus(actor, productId, status);
    revalidatePath("/products");
    revalidatePath(`/products/${productId}`);
    revalidatePath("/inventory");
    return { ok: true, message: status === "INACTIVE" ? "Product restored as Inactive." : `Product marked ${status.toLowerCase()}.` };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not update product status.") };
  }
}

export async function bulkSetProductStatusAction(productIds: string[], status: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
  if (!["ACTIVE", "INACTIVE", "ARCHIVED"].includes(status)) return { ok: false, message: "Choose a valid product status." };
  if (!Array.isArray(productIds) || productIds.length === 0) return { ok: false, message: "Select at least one product." };
  if (productIds.length > 100) return { ok: false, message: "Bulk actions are limited to 100 products at a time." };
  if (productIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 191)) return { ok: false, message: "One or more selected product identifiers are invalid." };
  const ids = [...new Set(productIds.map((id) => id.trim()))];
  if (status === "ARCHIVED") await requirePermission("products.archive");
  else if (status === "ACTIVE") await requirePermission("products.edit");
  else {
    const statuses = await prisma.product.findMany({ where: { id: { in: ids } }, select: { status: true } });
    if (statuses.some((product) => product.status === "ARCHIVED")) await requirePermission("products.restore");
    if (statuses.some((product) => product.status !== "ARCHIVED")) await requirePermission("products.edit");
  }
  const actor = status === "ARCHIVED" ? await requirePermission("products.archive") : status === "ACTIVE" ? await requirePermission("products.edit") : await requireAnyPermission(["products.edit", "products.restore"]);
  const outcomes = await Promise.all(ids.map(async (id) => {
    try { await setProductStatus(actor, id, status); return null; }
    catch (error) { return error instanceof Error ? error.message : `Could not update ${id}.`; }
  }));
  const errors = outcomes.filter((message): message is string => Boolean(message));
  revalidatePath("/products");
  revalidatePath("/inventory");
  return errors.length
    ? { ok: false, message: `${ids.length - errors.length} updated; ${errors.length} could not be changed. ${errors[0]}` }
    : { ok: true, message: `${ids.length} product${ids.length === 1 ? "" : "s"} updated.` };
}

export async function createCatalogBrandAction(rawName: unknown) {
  const actor = await requirePermission("catalog_settings.manage");
  if (typeof rawName !== "string") return { ok: false, message: "Brand name must be between 1 and 100 characters." };
  const name = rawName.trim();
  if (!name || name.length > 100) return { ok: false, message: "Brand name must be between 1 and 100 characters." };
  try {
    const brand = await prisma.$transaction(async (tx) => {
      const created = await tx.brand.create({ data: { name, status: "ACTIVE" }, select: { id: true, name: true } });
      await tx.activityLog.create({ data: { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Brand", recordId: created.id, action: "Brand created", after: { name: created.name, status: "ACTIVE" } } });
      return created;
    });
    revalidatePath("/settings/catalog");
    revalidatePath("/products");
    return { ok: true, message: "Brand added to the catalog.", id: brand.id, name: brand.name };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not create brand.") };
  }
}

export async function permanentlyDeleteProductAction(productId: string) {
  const actor = await requirePermission("products.delete");
  if (!actor.isAdministrator && !actor.permissions.has("inventory.view")) return { ok: false, message: "Inventory view permission is required before permanently deleting a product." };
  if (typeof productId !== "string" || !productId.trim() || productId.length > 191) return { ok: false, message: "Product not found." };
  try {
    await permanentlyDeleteProduct(actor, productId);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Product permanently deleted." };
  } catch (error) {
    return { ok: false, message: uniqueError(error, "Could not permanently delete product.") };
  }
}
