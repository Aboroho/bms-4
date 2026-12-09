"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { productSchema, variantCostSchema } from "@/features/catalog/schemas";
import { createProduct, setProductStatus, updateProduct, updateVariantCurrentCost } from "@/features/catalog/service";

export async function createProductAction(input: unknown) {
  const actor = await requirePermission("products.create");
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the product details." };
  if (parsed.data.currentCost && !(actor.isAdministrator || actor.permissions.has("costs.view"))) return { ok: false, message: "You do not have permission to set a product current cost." };
  try {
    const id = await createProduct(actor, parsed.data);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Product created with a default variant.", id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not create product." };
  }
}

export async function updateProductAction(productId: string, input: unknown) {
  const actor = await requirePermission("products.edit");
  const parsed = productSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the product details." };
  const canChangeCost = actor.isAdministrator || actor.permissions.has("costs.view");
  let values = parsed.data;
  if (!canChangeCost) {
    if (values.currentCost) return { ok: false, message: "You do not have permission to change current cost." };
    const existing = await prisma.product.findUnique({ where: { id: productId }, select: { currentCost: true } });
    if (!existing) return { ok: false, message: "Product not found." };
    values = { ...values, currentCost: existing.currentCost?.toString() ?? "" };
  }
  try {
    await updateProduct(actor, productId, values);
    revalidatePath("/products");
    revalidatePath(`/products/${productId}`);
    revalidatePath("/inventory");
    return { ok: true, message: "Product updated." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update product." };
  }
}

export async function updateVariantCostAction(input: unknown) {
  const actor = await requirePermission("products.edit");
  if (!(actor.isAdministrator || actor.permissions.has("costs.view"))) return { ok: false, message: "You do not have permission to view or change current cost." };
  const parsed = variantCostSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check current cost details." };
  try {
    await updateVariantCurrentCost(actor, parsed.data);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: "Variant current cost updated. Historical snapshots remain unchanged." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update variant cost." };
  }
}

export async function setProductStatusAction(productId: string, status: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
  const permission = status === "ARCHIVED" ? "products.archive" : status === "ACTIVE" ? "products.restore" : "products.edit";
  const actor = await requirePermission(permission);
  try {
    await setProductStatus(actor, productId, status);
    revalidatePath("/products");
    revalidatePath("/inventory");
    return { ok: true, message: `Product marked ${status.toLowerCase()}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Could not update product status." };
  }
}
