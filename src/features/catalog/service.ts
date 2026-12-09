import "server-only";

import { Prisma, type RecordStatus } from "@prisma/client";
import Decimal from "decimal.js";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import type { ProductInput, ProductVariantInput, VariantCostInput, VariantUpdateInput } from "@/features/catalog/schemas";
import { writeActivity } from "@/lib/activity/write";
import { money } from "@/lib/money";

type Tx = Prisma.TransactionClient;
type ExistingProduct = NonNullable<Awaited<ReturnType<typeof loadProductForEdit>>>;
type ExistingVariant = ExistingProduct["variants"][number];

function slugify(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180);
}

function combinationKey(valueIds: readonly string[]) {
  return [...valueIds].sort().join("|");
}

function normalizeVariants(input: ProductInput): ProductVariantInput[] {
  if (input.variants.length) return input.variants;
  if (input.attributeIds.length) throw new Error("Generate at least one variant for the selected attributes.");
  return [{
    sku: input.baseSku.toUpperCase(), label: "Default", attributeValueIds: [], sellingPrice: "", discountPrice: "",
    costMode: "INHERIT", currentCost: "", imageUrl: "", status: "ACTIVE",
  }];
}

async function loadProductForEdit(tx: Tx, productId: string) {
  return tx.product.findUnique({
    where: { id: productId },
    include: {
      attributes: { select: { attributeId: true } },
      variants: { include: { options: { select: { attributeValueId: true } } } },
    },
  });
}

async function assertCatalogReferences(tx: Tx, input: ProductInput, existing?: ExistingProduct) {
  const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, status: true } });
  if (!category || (category.status !== "ACTIVE" && category.id !== existing?.categoryId)) throw new Error("Choose an active category.");
  if (input.brandId) {
    const brand = await tx.brand.findUnique({ where: { id: input.brandId }, select: { id: true, status: true } });
    if (!brand || (brand.status !== "ACTIVE" && brand.id !== existing?.brandId)) throw new Error("Choose an active brand or clear the brand selection.");
  }

  const priorAttributeIds = new Set(existing?.attributes.map(({ attributeId }) => attributeId) ?? []);
  const attributeRows = input.attributeIds.length ? await tx.attribute.findMany({ where: { id: { in: input.attributeIds } }, select: { id: true, status: true } }) : [];
  const attributeMap = new Map(attributeRows.map((attribute) => [attribute.id, attribute]));
  for (const id of input.attributeIds) {
    const attribute = attributeMap.get(id);
    if (!attribute || (attribute.status !== "ACTIVE" && !priorAttributeIds.has(id))) throw new Error("Choose active product attributes.");
  }

  const allValueIds = [...new Set(input.variants.flatMap((variant) => variant.attributeValueIds))];
  const values = allValueIds.length ? await tx.attributeValue.findMany({
    where: { id: { in: allValueIds } },
    select: { id: true, attributeId: true, value: true, status: true },
  }) : [];
  const valueMap = new Map(values.map((value) => [value.id, value]));
  const existingValueIds = new Set(existing?.variants.flatMap((variant) => variant.options.map(({ attributeValueId }) => attributeValueId)) ?? []);
  const selectedAttributeIds = new Set(input.attributeIds);
  for (const variant of normalizeVariants(input)) {
    if (!input.attributeIds.length) {
      if (variant.attributeValueIds.length) throw new Error("A Default variant cannot contain attribute values.");
      continue;
    }
    if (variant.attributeValueIds.length !== input.attributeIds.length) throw new Error("Each variant needs one value for every selected attribute.");
    const foundAttributes = new Set<string>();
    for (const valueId of variant.attributeValueIds) {
      const value = valueMap.get(valueId);
      if (!value || !selectedAttributeIds.has(value.attributeId) || (value.status !== "ACTIVE" && !existingValueIds.has(valueId))) {
        throw new Error("Choose active attribute values that belong to each selected attribute.");
      }
      if (foundAttributes.has(value.attributeId)) throw new Error("A variant must have exactly one value for each selected attribute.");
      foundAttributes.add(value.attributeId);
    }
  }
  return valueMap;
}

async function assertUniqueSlug(tx: Tx, slug: string, exceptProductId?: string) {
  const duplicate = await tx.product.findFirst({ where: { slug, ...(exceptProductId ? { id: { not: exceptProductId } } : {}) }, select: { id: true } });
  if (duplicate) throw new Error("That product slug is already in use.");
}

async function assertCatalogSkuAvailability(tx: Tx, productId: string | undefined, baseSku: string, variants: ProductVariantInput[], attributeIds: string[]) {
  const normalizedBase = baseSku.toUpperCase();
  const normalizedVariantSkus = variants.map((variant) => variant.sku.toUpperCase());
  const inputSet = new Set(normalizedVariantSkus);
  if (inputSet.size !== normalizedVariantSkus.length) throw new Error("Variant SKUs must be unique.");
  if (attributeIds.length && inputSet.has(normalizedBase)) throw new Error("The base SKU must be different from every variant SKU.");
  if (!attributeIds.length && (normalizedVariantSkus.length !== 1 || normalizedVariantSkus[0] !== normalizedBase)) {
    throw new Error("A product without attributes uses its base SKU for the Default variant.");
  }

  const skuSet = new Set([normalizedBase, ...normalizedVariantSkus]);
  const skus = [...skuSet];
  const [catalogRows, products] = await Promise.all([
    tx.catalogSku.findMany({ where: { sku: { in: skus }, ...(productId ? { productId: { not: productId } } : {}) }, select: { sku: true } }),
    tx.product.findMany({
      where: {
        ...(productId ? { id: { not: productId } } : {}),
        OR: [{ baseSku: { in: skus } }, { variants: { some: { sku: { in: skus } } } }],
      },
      select: { baseSku: true, variants: { select: { sku: true } } },
    }),
  ]);
  const taken = new Set<string>();
  for (const row of catalogRows) taken.add(row.sku.toUpperCase());
  for (const product of products) {
    taken.add(product.baseSku.toUpperCase());
    for (const variant of product.variants) taken.add(variant.sku.toUpperCase());
  }
  const duplicate = skus.find((sku) => taken.has(sku));
  if (duplicate) throw new Error(`SKU ${duplicate} is already used by another product or variant.`);
}

async function transactionHistoryIds(tx: Tx, variantIds: string[]) {
  if (!variantIds.length) return new Set<string>();
  const [orders, purchases, receipts, movements, transfers, costs, balances] = await Promise.all([
    tx.orderLine.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.purchaseLine.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.purchaseReceiptLine.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.inventoryMovement.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.transferLine.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.variantCostHistory.findMany({ where: { variantId: { in: variantIds } }, distinct: ["variantId"], select: { variantId: true } }),
    tx.storeInventory.findMany({ where: { variantId: { in: variantIds }, OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }, { pendingInspection: { not: 0 } }, { damaged: { not: 0 } }] }, select: { variantId: true } }),
  ]);
  return new Set([...orders, ...purchases, ...receipts, ...movements, ...transfers, ...costs, ...balances].map(({ variantId }) => variantId));
}

function effectiveCost(productCost: Prisma.Decimal | null, mode: "INHERIT" | "OVERRIDE", variantCost: Prisma.Decimal | null) {
  return mode === "OVERRIDE" ? variantCost : productCost;
}

function inputEffectiveCost(productCost: string, variant: ProductVariantInput) {
  return variant.costMode === "OVERRIDE" ? (variant.currentCost ? money(variant.currentCost) : null) : productCost ? money(productCost) : null;
}

async function writeCatalogSkus(tx: Tx, productId: string, baseSku: string, variants: Array<{ id: string; sku: string }>) {
  const rows = new Map<string, { sku: string; productId: string; variantId?: string }>();
  const defaultVariant = variants.find((variant) => variant.sku.toUpperCase() === baseSku.toUpperCase());
  rows.set(baseSku.toUpperCase(), { sku: baseSku.toUpperCase(), productId, ...(defaultVariant ? { variantId: defaultVariant.id } : {}) });
  for (const variant of variants) {
    const sku = variant.sku.toUpperCase();
    if (!rows.has(sku)) rows.set(sku, { sku, productId, variantId: variant.id });
  }
  await tx.catalogSku.createMany({ data: [...rows.values()] });
}

async function writeProductImages(tx: Tx, productId: string, images: ProductInput["images"]) {
  await tx.catalogImage.deleteMany({ where: { productId } });
  if (images.length) {
    await tx.catalogImage.createMany({ data: images.map((image, sortOrder) => ({ productId, url: image.url, alt: image.alt || null, sortOrder, isPrimary: false })) });
  }
}

function variantLabel(variant: ProductVariantInput, valueMap: ReadonlyMap<string, { value: string }>) {
  return (variant.label.trim() || variant.attributeValueIds.map((id) => valueMap.get(id)?.value).filter(Boolean).join(" / ") || "Default").slice(0, 240);
}

function variantData(variant: ProductVariantInput, valueMap: ReadonlyMap<string, { value: string }>) {
  return {
    sku: variant.sku.toUpperCase(), label: variantLabel(variant, valueMap),
    sellingPrice: variant.sellingPrice ? money(variant.sellingPrice).toFixed(2) : null,
    discountPrice: variant.discountPrice ? money(variant.discountPrice).toFixed(2) : null,
    costMode: variant.costMode,
    currentCost: variant.costMode === "OVERRIDE" && variant.currentCost ? money(variant.currentCost).toFixed(2) : null,
    imageUrl: variant.imageUrl || null,
    status: variant.status as RecordStatus,
    archivedAt: null,
  };
}

export async function createProduct(actor: Actor, input: ProductInput) {
  const variants = normalizeVariants(input);
  const slug = slugify(input.slug || input.title) || slugify(input.baseSku);
  if (!slug) throw new Error("Add a product SKU that can be used to create a slug.");
  const id = await prisma.$transaction(async (tx) => {
    const valueMap = await assertCatalogReferences(tx, input);
    await assertUniqueSlug(tx, slug);
    await assertCatalogSkuAvailability(tx, undefined, input.baseSku, variants, input.attributeIds);
    const product = await tx.product.create({
      data: {
        title: input.title, slug, baseSku: input.baseSku.toUpperCase(), description: input.description.trim() || null,
        categoryId: input.categoryId, brandId: input.brandId || null,
        sellingPrice: money(input.sellingPrice).toFixed(2), discountPrice: input.discountPrice ? money(input.discountPrice).toFixed(2) : null,
        currentCost: input.currentCost ? money(input.currentCost).toFixed(2) : null,
        primaryImageUrl: input.primaryImageUrl || null, seoTitle: input.seoTitle || null, seoDescription: input.seoDescription || null, status: input.status,
      },
    });
    if (input.attributeIds.length) await tx.productAttribute.createMany({ data: input.attributeIds.map((attributeId) => ({ productId: product.id, attributeId })) });

    const createdVariants: Array<{ id: string; sku: string }> = [];
    for (const variantInput of variants) {
      const variant = await tx.variant.create({ data: { productId: product.id, ...variantData(variantInput, valueMap) } });
      createdVariants.push({ id: variant.id, sku: variant.sku });
      if (variantInput.attributeValueIds.length) await tx.variantAttributeValue.createMany({ data: variantInput.attributeValueIds.map((attributeValueId) => ({ variantId: variant.id, attributeValueId })) });
      const cost = inputEffectiveCost(input.currentCost, variantInput);
      if (cost) await tx.variantCostHistory.create({ data: { variantId: variant.id, previous: null, next: cost.toFixed(2), reason: input.costReason || "Initial product cost", actorId: actor.id } });
    }
    await writeCatalogSkus(tx, product.id, product.baseSku, createdVariants);
    await writeProductImages(tx, product.id, input.images);
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: product.id, action: "Product created",
      after: { title: product.title, baseSku: product.baseSku, status: product.status, sellingPrice: product.sellingPrice.toString(), variantCount: createdVariants.length },
    });
    return product.id;
  });
  return id;
}

export async function updateProduct(actor: Actor, productId: string, input: ProductInput) {
  if (!input.version) throw new Error("This product form is missing its version. Reload before saving.");
  const variants = normalizeVariants(input);
  const slug = slugify(input.slug || input.title) || slugify(input.baseSku);
  if (!slug) throw new Error("Add a product SKU that can be used to create a slug.");
  return prisma.$transaction(async (tx) => {
    const existing = await loadProductForEdit(tx, productId);
    if (!existing) throw new Error("Product not found.");
    if (existing.status === "ARCHIVED") throw new Error("Restore the product as Inactive before editing it.");
    if (existing.version !== input.version) throw new Error("This product changed after you opened it. Reload and reapply your changes.");
    const valueMap = await assertCatalogReferences(tx, input, existing);
    await assertUniqueSlug(tx, slug, productId);
    await assertCatalogSkuAvailability(tx, productId, input.baseSku, variants, input.attributeIds);

    const byCombination = new Map<string, ExistingVariant>();
    for (const variant of existing.variants) {
      const key = combinationKey(variant.options.map(({ attributeValueId }) => attributeValueId));
      const prior = byCombination.get(key);
      if (!prior || (prior.archivedAt && !variant.archivedAt)) byCombination.set(key, variant);
    }
    const matchedByInput = variants.map((variant) => byCombination.get(combinationKey(variant.attributeValueIds)) ?? null);
    const matchedIds = new Set(matchedByInput.flatMap((variant) => variant ? [variant.id] : []));
    const removedVariants = existing.variants.filter((variant) => !matchedIds.has(variant.id));
    const historyIds = await transactionHistoryIds(tx, removedVariants.map(({ id }) => id));
    const protectedVariants = removedVariants.filter((variant) => historyIds.has(variant.id) || variant.archivedAt);
    const targetSkus = new Set([input.baseSku.toUpperCase(), ...variants.map((variant) => variant.sku.toUpperCase())]);
    for (const variant of protectedVariants) {
      if (targetSkus.has(variant.sku.toUpperCase())) {
        throw new Error(`SKU ${variant.sku} is reserved by a retired variant with recorded history or stock. Change the new variant SKU before saving.`);
      }
    }

    const previousBaseCost = existing.currentCost;
    const nextBaseCost = input.currentCost ? money(input.currentCost) : null;
    const claimedProductVersion = await tx.product.updateMany({
      where: { id: productId, version: input.version },
      data: {
        title: input.title, slug, baseSku: input.baseSku.toUpperCase(), description: input.description.trim() || null,
        categoryId: input.categoryId, brandId: input.brandId || null,
        sellingPrice: money(input.sellingPrice).toFixed(2), discountPrice: input.discountPrice ? money(input.discountPrice).toFixed(2) : null,
        currentCost: nextBaseCost?.toFixed(2) ?? null, primaryImageUrl: input.primaryImageUrl || null,
        seoTitle: input.seoTitle || null, seoDescription: input.seoDescription || null,
        status: input.status, version: { increment: 1 },
      },
    });
    if (claimedProductVersion.count !== 1) throw new Error("This product changed in another session. Reload and reapply your changes.");

    // Free old variant SKU values before applying an edited set (including SKU swaps).
    await tx.catalogSku.deleteMany({ where: { productId } });
    for (const variant of existing.variants) {
      await tx.variant.update({ where: { id: variant.id }, data: { sku: `__TEMP__${variant.id}`.slice(0, 80) } });
    }

    await tx.productAttribute.deleteMany({ where: { productId } });
    if (input.attributeIds.length) await tx.productAttribute.createMany({ data: input.attributeIds.map((attributeId) => ({ productId, attributeId })) });

    const savedVariants: Array<{ id: string; sku: string }> = [];
    for (let index = 0; index < variants.length; index += 1) {
      const variantInput = variants[index];
      if (!variantInput) continue;
      const matched = matchedByInput[index];
      const data = variantData(variantInput, valueMap);
      let variantId: string;
      if (matched) {
        const previous = effectiveCost(existing.currentCost, matched.costMode, matched.currentCost);
        const next = inputEffectiveCost(input.currentCost, variantInput);
        const updated = await tx.variant.update({ where: { id: matched.id }, data: { ...data, version: { increment: 1 } } });
        variantId = updated.id;
        await tx.variantAttributeValue.deleteMany({ where: { variantId } });
        if (variantInput.attributeValueIds.length) await tx.variantAttributeValue.createMany({ data: variantInput.attributeValueIds.map((attributeValueId) => ({ variantId, attributeValueId })) });
        if ((previous?.toString() ?? null) !== (next?.toString() ?? null)) {
          await tx.variantCostHistory.create({ data: { variantId, previous, next, reason: input.costReason || "Product or variant purchase cost changed", actorId: actor.id } });
        }
      } else {
        const created = await tx.variant.create({ data: { productId, ...data } });
        variantId = created.id;
        if (variantInput.attributeValueIds.length) await tx.variantAttributeValue.createMany({ data: variantInput.attributeValueIds.map((attributeValueId) => ({ variantId, attributeValueId })) });
        const next = inputEffectiveCost(input.currentCost, variantInput);
        if (next) await tx.variantCostHistory.create({ data: { variantId, previous: null, next, reason: input.costReason || "Initial variant purchase cost", actorId: actor.id } });
      }
      const finalVariant = await tx.variant.findUniqueOrThrow({ where: { id: variantId }, select: { sku: true } });
      savedVariants.push({ id: variantId, sku: finalVariant.sku });
    }

    for (const variant of removedVariants) {
      if (historyIds.has(variant.id) || variant.archivedAt) {
        await tx.variant.update({ where: { id: variant.id }, data: { sku: variant.sku, status: "INACTIVE", archivedAt: variant.archivedAt ?? new Date(), version: { increment: 1 } } });
      } else {
        await tx.variantAttributeValue.deleteMany({ where: { variantId: variant.id } });
        await tx.variantCostHistory.deleteMany({ where: { variantId: variant.id } });
        await tx.storeInventory.deleteMany({ where: { variantId: variant.id } });
        await tx.variant.delete({ where: { id: variant.id } });
      }
    }

    const retiredVariants = protectedVariants.map(({ id, sku }) => ({ id, sku }));
    await writeCatalogSkus(tx, productId, input.baseSku, [...savedVariants, ...retiredVariants]);
    await writeProductImages(tx, productId, input.images);
    const costChanged = (previousBaseCost?.toString() ?? null) !== (nextBaseCost?.toString() ?? null);
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: productId, action: "Product updated",
      reason: costChanged ? input.costReason || "Product details and/or inherited purchase cost updated" : null,
      before: { title: existing.title, baseSku: existing.baseSku, status: existing.status, version: existing.version },
      after: { title: input.title, baseSku: input.baseSku.toUpperCase(), status: input.status, version: existing.version + 1, variantCount: savedVariants.length, costChanged },
    });
    return productId;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function updateVariantCurrentCost(actor: Actor, input: VariantCostInput) {
  return prisma.$transaction(async (tx) => {
    const variant = await tx.variant.findUnique({ where: { id: input.variantId }, include: { product: { select: { currentCost: true, status: true } } } });
    if (!variant) throw new Error("Variant not found.");
    if (variant.product.status === "ARCHIVED") throw new Error("Restore the product as Inactive before editing its variants.");
    if (variant.version !== input.version) throw new Error("This variant changed after you opened it. Reload and try again.");
    const previous = effectiveCost(variant.product.currentCost, variant.costMode, variant.currentCost);
    const next = input.mode === "OVERRIDE" && input.currentCost ? money(input.currentCost) : input.mode === "OVERRIDE" ? null : variant.product.currentCost;
    const updated = await tx.variant.updateMany({
      where: { id: variant.id, version: input.version },
      data: { costMode: input.mode, currentCost: input.mode === "OVERRIDE" && input.currentCost ? money(input.currentCost).toFixed(2) : null, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new Error("This variant changed in another session. Reload and try again.");
    await tx.product.update({ where: { id: variant.productId }, data: { version: { increment: 1 } } });
    if ((previous?.toString() ?? null) !== (next?.toString() ?? null)) {
      await tx.variantCostHistory.create({ data: { variantId: variant.id, previous, next, reason: input.reason, actorId: actor.id } });
    }
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Variant", recordId: variant.id,
      action: input.mode === "INHERIT" ? "Variant cost reset to inherited" : "Variant purchase cost changed", reason: input.reason,
      before: { mode: variant.costMode, version: variant.version }, after: { mode: input.mode, version: variant.version + 1, currentCostChanged: true },
    });
    return variant.id;
  });
}

export async function updateVariant(actor: Actor, input: VariantUpdateInput) {
  return prisma.$transaction(async (tx) => {
    const variant = await tx.variant.findUnique({ where: { id: input.variantId }, include: { product: true, options: { select: { attributeValueId: true } } } });
    if (!variant) throw new Error("Variant not found.");
    if (variant.product.status === "ARCHIVED") throw new Error("Restore the product as Inactive before editing its variants.");
    if (variant.version !== input.version) throw new Error("This variant changed after you opened it. Reload and try again.");
    const sku = input.sku.toUpperCase();
    const baseSku = variant.product.baseSku.toUpperCase();
    const productAttributeCount = await tx.productAttribute.count({ where: { productId: variant.productId } });
    const isDefault = productAttributeCount === 0 && variant.options.length === 0;
    if (isDefault && sku !== baseSku) throw new Error("The Default variant must use the product base SKU.");
    if (sku === baseSku && !isDefault) throw new Error("Only a Default variant can share the product base SKU.");
    const [catalogRows, productRows] = await Promise.all([
      tx.catalogSku.findMany({ where: { sku, productId: { not: variant.productId } }, select: { sku: true } }),
      tx.product.findMany({
        where: { id: { not: variant.productId }, OR: [{ baseSku: sku }, { variants: { some: { sku } } }] },
        select: { id: true },
      }),
    ]);
    const sameProductDuplicate = await tx.variant.findFirst({ where: { productId: variant.productId, sku, id: { not: variant.id } }, select: { id: true } });
    if (catalogRows.length || productRows.length || sameProductDuplicate) throw new Error(`SKU ${sku} is already in use.`);

    const selling = input.sellingPrice ? money(input.sellingPrice) : variant.product.sellingPrice;
    const discount = input.discountPrice ? money(input.discountPrice) : variant.product.discountPrice;
    if (selling.lte(0)) throw new Error("Selling price must be greater than zero.");
    if (discount && discount.gte(selling)) throw new Error("Discount price must be lower than the effective selling price.");

    if (input.status === "INACTIVE") {
      const otherActive = await tx.variant.count({ where: { productId: variant.productId, status: "ACTIVE", id: { not: variant.id } } });
      if (otherActive === 0) throw new Error("At least one variant must remain active.");
    }

    const nextMode = input.costMode ?? variant.costMode;
    const nextCost = input.currentCost === undefined ? variant.currentCost : input.currentCost ? money(input.currentCost) : null;
    const previousCost = effectiveCost(variant.product.currentCost, variant.costMode, variant.currentCost);
    const nextEffectiveCost = effectiveCost(variant.product.currentCost, nextMode, nextMode === "OVERRIDE" ? nextCost : null);
    const updated = await tx.variant.updateMany({
      where: { id: variant.id, version: input.version },
      data: {
        sku, ...(isDefault ? { label: "Default" } : {}), sellingPrice: input.sellingPrice ? money(input.sellingPrice).toFixed(2) : null,
        discountPrice: input.discountPrice ? money(input.discountPrice).toFixed(2) : null,
        imageUrl: input.imageUrl || null, status: input.status, archivedAt: null,
        costMode: nextMode, currentCost: nextMode === "OVERRIDE" && nextCost ? money(nextCost).toFixed(2) : null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new Error("This variant changed in another session. Reload and try again.");

    const currentSkuRecord = await tx.catalogSku.findFirst({ where: { variantId: variant.id }, select: { id: true, sku: true } });
    if (currentSkuRecord?.sku.toUpperCase() === variant.product.baseSku.toUpperCase() && sku !== variant.product.baseSku.toUpperCase()) {
      await tx.catalogSku.update({ where: { id: currentSkuRecord.id }, data: { variantId: null } });
    } else if (currentSkuRecord) {
      await tx.catalogSku.delete({ where: { id: currentSkuRecord.id } });
    }
    const baseSkuRecord = await tx.catalogSku.findFirst({ where: { productId: variant.productId, sku: variant.product.baseSku }, select: { id: true } });
    if (sku === variant.product.baseSku.toUpperCase()) {
      if (baseSkuRecord) await tx.catalogSku.update({ where: { id: baseSkuRecord.id }, data: { variantId: variant.id } });
      else await tx.catalogSku.create({ data: { productId: variant.productId, sku, variantId: variant.id } });
    } else {
      await tx.catalogSku.create({ data: { productId: variant.productId, sku, variantId: variant.id } });
    }
    await tx.product.update({ where: { id: variant.productId }, data: { version: { increment: 1 } } });
    if ((previousCost?.toString() ?? null) !== (nextEffectiveCost?.toString() ?? null)) {
      await tx.variantCostHistory.create({ data: { variantId: variant.id, previous: previousCost, next: nextEffectiveCost, reason: input.reason || "Variant details updated", actorId: actor.id } });
    }
    await writeActivity(tx, {
      actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Variant", recordId: variant.id, action: "Variant updated",
      reason: input.reason || null, before: { sku: variant.sku, status: variant.status, version: variant.version },
      after: { sku, status: input.status, version: variant.version + 1 },
    });
    return variant.id;
  });
}

export async function setProductStatus(actor: Actor, productId: string, status: "ACTIVE" | "INACTIVE" | "ARCHIVED") {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { status: true, version: true, title: true } });
    if (!product) throw new Error("Product not found.");
    const can = (permission: string) => actor.isAdministrator || actor.permissions.has(permission);
    if (status === "ARCHIVED" && !can("products.archive")) throw new Error("Archive permission is required.");
    if (status === "ACTIVE" && !can("products.edit")) throw new Error("Product edit permission is required.");
    if (status === "INACTIVE" && product.status === "ARCHIVED" && !can("products.restore")) throw new Error("Product restore permission is required.");
    if (status === "INACTIVE" && product.status !== "ARCHIVED" && !can("products.edit")) throw new Error("Product edit permission is required.");
    if (product.status === "ARCHIVED" && status !== "ARCHIVED" && status !== "INACTIVE") throw new Error("Restore returns an archived product to Inactive first.");
    if (product.status === status) return;
    const updated = await tx.product.updateMany({
      where: { id: productId, version: product.version },
      data: { status, archivedAt: status === "ARCHIVED" ? new Date() : null, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new Error("This product changed in another session. Reload before saving.");
    await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: productId, action: `Product ${status.toLowerCase()}`, before: { status: product.status }, after: { status } });
  });
}

export async function permanentlyDeleteProduct(actor: Actor, productId: string) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, include: { variants: { select: { id: true, sku: true } } } });
    if (!product) throw new Error("Product not found.");
    const historyIds = await transactionHistoryIds(tx, product.variants.map(({ id }) => id));
    if (historyIds.size) throw new Error("This product has recorded variant history or stock. Archive it instead; permanent deletion is unavailable.");
    await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "CATALOG", recordType: "Product", recordId: product.id, action: "Product permanently deleted", before: { title: product.title, baseSku: product.baseSku, status: product.status } });
    await tx.catalogSku.deleteMany({ where: { productId } });
    await tx.variantAttributeValue.deleteMany({ where: { variantId: { in: product.variants.map(({ id }) => id) } } });
    await tx.variantCostHistory.deleteMany({ where: { variantId: { in: product.variants.map(({ id }) => id) } } });
    await tx.storeInventory.deleteMany({ where: { variantId: { in: product.variants.map(({ id }) => id) } } });
    await tx.variant.deleteMany({ where: { productId } });
    await tx.productAttribute.deleteMany({ where: { productId } });
    await tx.catalogImage.deleteMany({ where: { productId } });
    await tx.product.delete({ where: { id: productId } });
  });
}

export function costDifference(previous: Prisma.Decimal | null, next: Decimal | null): boolean {
  return (previous?.toString() ?? null) !== (next?.toString() ?? null);
}
