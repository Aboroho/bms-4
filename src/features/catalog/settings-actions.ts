"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { writeActivity } from "@/lib/activity/write";
import { categorySettingSchema, brandSettingSchema, attributeSettingSchema, attributeValueSettingSchema } from "@/features/catalog/settings-schemas";

function slugify(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

function messageFor(error: unknown, fallback: string) {
  if (error instanceof Error && "code" in error && error.code === "P2002") return "That name or code is already in use.";
  return error instanceof Error ? error.message : fallback;
}

function refreshCatalog() {
  revalidatePath("/settings/catalog");
  revalidatePath("/products");
}

function isCatalogId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 191;
}

export async function saveCatalogCategoryAction(raw: unknown) {
  const actor = await requirePermission("catalog_settings.manage");
  const parsed = categorySettingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check category details." };
  const input = parsed.data;
  const slug = slugify(input.name);
  if (!slug) return { ok: false, message: "Category name must contain letters or numbers." };
  try {
    const id = await prisma.$transaction(async (tx) => {
      const existing = input.id ? await tx.category.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !existing) throw new Error("Category not found.");
      const duplicateName = await tx.category.findFirst({ where: { name: input.name, ...(input.id ? { id: { not: input.id } } : {}) }, select: { id: true } });
      if (duplicateName) throw new Error("A category with that name already exists.");
      if (input.parentId) {
        const parent = await tx.category.findUnique({ where: { id: input.parentId }, select: { id: true, parentId: true, status: true } });
        if (!parent || (parent.status !== "ACTIVE" && parent.id !== existing?.parentId)) throw new Error("Choose an active parent category.");
        if (existing && parent.id === existing.id) throw new Error("A category cannot be its own parent.");
        const byId = new Map((await tx.category.findMany({ select: { id: true, parentId: true } })).map((category) => [category.id, category.parentId]));
        let current: string | null = parent.id;
        const visited = new Set<string>();
        while (current && !visited.has(current)) {
          if (existing && current === existing.id) throw new Error("A category cannot be moved under one of its descendants.");
          visited.add(current);
          current = byId.get(current) ?? null;
        }
      }
      const data = { name: input.name, slug, description: input.description || null, parentId: input.parentId || null, status: input.status };
      const category = existing
        ? await tx.category.update({ where: { id: existing.id }, data })
        : await tx.category.create({ data });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Category", recordId: category.id, action: existing ? "Category updated" : "Category created", before: existing ? { name: existing.name, parentId: existing.parentId, status: existing.status } : undefined, after: { name: category.name, parentId: category.parentId, status: category.status } });
      return category.id;
    });
    refreshCatalog();
    return { ok: true, message: input.id ? "Category updated." : "Category created.", id };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not save category.") }; }
}

export async function deleteCatalogCategoryAction(categoryId: string) {
  const actor = await requirePermission("catalog_settings.manage");
  if (!isCatalogId(categoryId)) return { ok: false, message: "Category not found." };
  const id = categoryId.trim();
  try {
    await prisma.$transaction(async (tx) => {
      const category = await tx.category.findUnique({ where: { id }, include: { _count: { select: { children: true, products: true } } } });
      if (!category) throw new Error("Category not found.");
      if (category._count.products || category._count.children) throw new Error("This category is used by products or has child categories. Deactivate it instead.");
      await tx.category.delete({ where: { id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Category", recordId: id, action: "Category deleted", before: { name: category.name } });
    });
    refreshCatalog();
    return { ok: true, message: "Category deleted." };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not delete category.") }; }
}

export async function saveCatalogBrandAction(raw: unknown) {
  const actor = await requirePermission("catalog_settings.manage");
  const parsed = brandSettingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check brand details." };
  try {
    const brand = await prisma.$transaction(async (tx) => {
      const existing = parsed.data.id ? await tx.brand.findUnique({ where: { id: parsed.data.id } }) : null;
      if (parsed.data.id && !existing) throw new Error("Brand not found.");
      const saved = existing
        ? await tx.brand.update({ where: { id: existing.id }, data: { name: parsed.data.name, status: parsed.data.status } })
        : await tx.brand.create({ data: { name: parsed.data.name, status: parsed.data.status } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Brand", recordId: saved.id, action: existing ? "Brand updated" : "Brand created", before: existing ? { name: existing.name, status: existing.status } : undefined, after: { name: saved.name, status: saved.status } });
      return saved;
    });
    refreshCatalog();
    return { ok: true, message: parsed.data.id ? "Brand updated." : "Brand created.", id: brand.id };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not save brand.") }; }
}

export async function deleteCatalogBrandAction(brandId: string) {
  const actor = await requirePermission("catalog_settings.manage");
  if (!isCatalogId(brandId)) return { ok: false, message: "Brand not found." };
  const id = brandId.trim();
  try {
    await prisma.$transaction(async (tx) => {
      const brand = await tx.brand.findUnique({ where: { id }, include: { _count: { select: { products: true } } } });
      if (!brand) throw new Error("Brand not found.");
      if (brand._count.products) throw new Error("This brand is assigned to products. Deactivate it instead.");
      await tx.brand.delete({ where: { id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Brand", recordId: id, action: "Brand deleted", before: { name: brand.name } });
    });
    refreshCatalog();
    return { ok: true, message: "Brand deleted." };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not delete brand.") }; }
}

export async function saveCatalogAttributeAction(raw: unknown) {
  const actor = await requirePermission("catalog_settings.manage");
  const parsed = attributeSettingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check attribute details." };
  const input = parsed.data;
  try {
    const attribute = await prisma.$transaction(async (tx) => {
      const existing = input.id ? await tx.attribute.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !existing) throw new Error("Attribute not found.");
      const saved = existing
        ? await tx.attribute.update({ where: { id: existing.id }, data: { name: input.name, code: input.code.toUpperCase(), status: input.status } })
        : await tx.attribute.create({ data: { name: input.name, code: input.code.toUpperCase(), status: input.status } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Attribute", recordId: saved.id, action: existing ? "Attribute updated" : "Attribute created", before: existing ? { name: existing.name, code: existing.code, status: existing.status } : undefined, after: { name: saved.name, code: saved.code, status: saved.status } });
      return saved;
    });
    refreshCatalog();
    return { ok: true, message: input.id ? "Attribute updated." : "Attribute created.", id: attribute.id };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not save attribute.") }; }
}

export async function deleteCatalogAttributeAction(attributeId: string) {
  const actor = await requirePermission("catalog_settings.manage");
  if (!isCatalogId(attributeId)) return { ok: false, message: "Attribute not found." };
  const id = attributeId.trim();
  try {
    await prisma.$transaction(async (tx) => {
      const attribute = await tx.attribute.findUnique({ where: { id }, include: { _count: { select: { products: true } }, values: { include: { _count: { select: { variants: true } } } } } });
      if (!attribute) throw new Error("Attribute not found.");
      if (attribute._count.products || attribute.values.some((value) => value._count.variants)) throw new Error("This attribute or its values are used by products or variants. Deactivate it instead.");
      await tx.attributeValue.deleteMany({ where: { attributeId: id } });
      await tx.attribute.delete({ where: { id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Attribute", recordId: id, action: "Attribute deleted", before: { name: attribute.name, code: attribute.code } });
    });
    refreshCatalog();
    return { ok: true, message: "Attribute deleted." };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not delete attribute.") }; }
}

export async function saveCatalogAttributeValueAction(raw: unknown) {
  const actor = await requirePermission("catalog_settings.manage");
  const parsed = attributeValueSettingSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Check attribute value details." };
  const input = parsed.data;
  try {
    const value = await prisma.$transaction(async (tx) => {
      const attribute = await tx.attribute.findUnique({ where: { id: input.attributeId }, select: { id: true, status: true } });
      if (!attribute || (attribute.status !== "ACTIVE" && input.status === "ACTIVE")) throw new Error("Choose an active attribute before adding active values.");
      const existing = input.id ? await tx.attributeValue.findUnique({ where: { id: input.id } }) : null;
      if (input.id && (!existing || existing.attributeId !== input.attributeId)) throw new Error("Attribute value not found.");
      const saved = existing
        ? await tx.attributeValue.update({ where: { id: existing.id }, data: { value: input.value, code: input.code.toUpperCase(), sortOrder: input.sortOrder, status: input.status } })
        : await tx.attributeValue.create({ data: { attributeId: input.attributeId, value: input.value, code: input.code.toUpperCase(), sortOrder: input.sortOrder, status: input.status } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "AttributeValue", recordId: saved.id, action: existing ? "Attribute value updated" : "Attribute value created", before: existing ? { value: existing.value, code: existing.code, status: existing.status } : undefined, after: { value: saved.value, code: saved.code, status: saved.status } });
      return saved;
    });
    refreshCatalog();
    return { ok: true, message: input.id ? "Attribute value updated." : "Attribute value created.", id: value.id };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not save attribute value.") }; }
}

export async function deleteCatalogAttributeValueAction(valueId: string) {
  const actor = await requirePermission("catalog_settings.manage");
  if (!isCatalogId(valueId)) return { ok: false, message: "Attribute value not found." };
  const id = valueId.trim();
  try {
    await prisma.$transaction(async (tx) => {
      const value = await tx.attributeValue.findUnique({ where: { id }, include: { _count: { select: { variants: true } } } });
      if (!value) throw new Error("Attribute value not found.");
      if (value._count.variants) throw new Error("This value is used by product variants. Deactivate it instead.");
      await tx.attributeValue.delete({ where: { id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "AttributeValue", recordId: id, action: "Attribute value deleted", before: { value: value.value, code: value.code } });
    });
    refreshCatalog();
    return { ok: true, message: "Attribute value deleted." };
  } catch (error) { return { ok: false, message: messageFor(error, "Could not delete attribute value.") }; }
}
