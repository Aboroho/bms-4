import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

export type ProductListOptions = {
  query?: string;
  status?: string;
  page?: number;
  pageSize?: number;
  categoryId?: string;
  brandId?: string;
  minPrice?: string;
  maxPrice?: string;
  discount?: "YES" | "NO" | "";
};

type CategoryRecord = { id: string; name: string; parentId: string | null; status?: string };

function categoryPath(categoryId: string | null | undefined, byId: Map<string, CategoryRecord>): string[] {
  const path: string[] = [];
  const visited = new Set<string>();
  let current = categoryId ? byId.get(categoryId) : undefined;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    path.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

function filterPrice(value: string | undefined) {
  const normalized = value?.trim();
  if (!normalized || !/^\d{1,10}(?:\.\d{1,2})?$/.test(normalized)) return undefined;
  try {
    const amount = new Prisma.Decimal(normalized);
    return amount.gte(0) ? amount : undefined;
  } catch {
    return undefined;
  }
}

async function getCategoryTree(includeInactive = false) {
  const rows = await prisma.category.findMany({
    where: includeInactive ? {} : { status: "ACTIVE" },
    select: { id: true, name: true, parentId: true, status: true },
    orderBy: [{ name: "asc" }],
  });
  const byId = new Map(rows.map((category) => [category.id, category]));
  return rows
    .map((category) => ({ ...category, path: categoryPath(category.id, byId) }))
    .sort((a, b) => a.path.join(" / ").localeCompare(b.path.join(" / ")));
}

export async function getProducts(actor: Actor, options: ProductListOptions) {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, options.pageSize ?? 25));
  const query = options.query?.trim().slice(0, 120) ?? "";
  const conditions: Prisma.ProductWhereInput[] = [];
  if (options.status === "ALL" || !options.status) conditions.push({ status: { not: "ARCHIVED" } });
  else conditions.push({ status: options.status as "ACTIVE" | "INACTIVE" | "ARCHIVED" });
  if (query) conditions.push({ OR: [
    { title: { contains: query } },
    { baseSku: { contains: query } },
    { variants: { some: { sku: { contains: query } } } },
  ] });
  if (options.brandId) conditions.push({ brandId: options.brandId });
  if (options.categoryId) {
    const categories = await prisma.category.findMany({ select: { id: true, parentId: true } });
    const descendants = new Set([options.categoryId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const category of categories) {
        if (category.parentId && descendants.has(category.parentId) && !descendants.has(category.id)) {
          descendants.add(category.id);
          changed = true;
        }
      }
    }
    conditions.push({ categoryId: { in: [...descendants] } });
  }
  const min = filterPrice(options.minPrice);
  const max = filterPrice(options.maxPrice);
  if (min || max) {
    const range: Prisma.DecimalFilter = { ...(min ? { gte: min } : {}), ...(max ? { lte: max } : {}) };
    conditions.push({ OR: [{ sellingPrice: range }, { variants: { some: { sellingPrice: range } } }] });
  }
  if (options.discount === "YES") conditions.push({ OR: [{ discountPrice: { not: null } }, { variants: { some: { discountPrice: { not: null } } } }] });
  if (options.discount === "NO") conditions.push({ discountPrice: null, variants: { none: { discountPrice: { not: null } } } });
  const where: Prisma.ProductWhereInput = conditions.length ? { AND: conditions } : {};
  const showCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const canViewInventory = actor.isAdministrator || actor.permissions.has("inventory.view");
  const balanceScope = canViewInventory ? (actor.isAdministrator ? undefined : { storeId: { in: actor.assignedStoreIds } }) : { storeId: { in: [] as string[] } };
  const [rows, count, categories] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ title: "asc" }, { createdAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, title: true, slug: true, baseSku: true, description: true, status: true,
        sellingPrice: true, discountPrice: true, currentCost: showCosts, primaryImageUrl: true,
        seoTitle: true, seoDescription: true, version: true, createdAt: true,
        category: { select: { id: true, name: true, parentId: true } },
        brand: { select: { id: true, name: true } },
        images: { orderBy: { sortOrder: "asc" }, select: { id: true, url: true, alt: true, sortOrder: true } },
        variants: {
          orderBy: { sku: "asc" },
          select: {
            id: true, sku: true, label: true, status: true, archivedAt: true, sellingPrice: true, discountPrice: true,
            currentCost: showCosts, costMode: true, imageUrl: true, version: true,
            options: { select: { attributeValue: { select: { id: true, value: true, attribute: { select: { name: true } } } } } },
            balances: { where: balanceScope, select: { onHand: true, reserved: true, pendingInspection: true, damaged: true } },
            _count: { select: { orderLines: true, purchaseLines: true, receiptLines: true, movements: true, transferLines: true, costHistory: true } },
          },
        },
      },
    }),
    prisma.product.count({ where }),
    getCategoryTree(true),
  ]);
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  return {
    page, pageSize, count, pageCount: Math.max(1, Math.ceil(count / pageSize)),
    rows: rows.map((product) => {
      const variants = product.variants.map((variant) => {
        const transactionHistory = variant._count.orderLines + variant._count.purchaseLines + variant._count.receiptLines + variant._count.movements + variant._count.transferLines + variant._count.costHistory > 0;
        const stock = variant.balances.some((balance) => balance.onHand !== 0 || balance.reserved !== 0 || balance.pendingInspection !== 0 || balance.damaged !== 0);
        const matchingVariant = Boolean(query && variant.sku.toLowerCase().includes(query.toLowerCase()));
        const effectiveCost = variant.costMode === "OVERRIDE" ? variant.currentCost : product.currentCost;
        return {
          id: variant.id, sku: variant.sku, label: variant.label, status: variant.status, retired: Boolean(variant.archivedAt),
          sellingPrice: variant.sellingPrice?.toString() ?? null, discountPrice: variant.discountPrice?.toString() ?? null,
          currentCost: showCosts ? effectiveCost?.toString() ?? null : null,
          imageUrl: variant.imageUrl, version: variant.version, matchingVariant,
          attributes: variant.options.map(({ attributeValue }) => `${attributeValue.attribute.name}: ${attributeValue.value}`),
          attributeValueIds: variant.options.map(({ attributeValue }) => attributeValue.id),
          hasTransactionHistory: transactionHistory || stock, hasStock: stock,
        };
      });
      const categoryPathText = product.category ? categoryPath(product.category.id, categoryById).join(" / ") : "Uncategorised";
      return {
        ...product,
        sellingPrice: product.sellingPrice.toString(), discountPrice: product.discountPrice?.toString() ?? null,
        currentCost: product.currentCost?.toString() ?? null, categoryPath: categoryPathText,
        variants, activeVariantCount: variants.filter((variant) => variant.status === "ACTIVE").length,
        hasTransactionHistory: variants.some((variant) => variant.hasTransactionHistory),
        hasStock: variants.some((variant) => variant.hasStock),
        matchingVariantId: variants.find((variant) => variant.matchingVariant)?.id ?? null,
      };
    }),
  };
}

export async function getProductFormOptions(includeInactive = false) {
  const [categories, brands, attributes] = await Promise.all([
    getCategoryTree(includeInactive),
    prisma.brand.findMany({ where: includeInactive ? {} : { status: "ACTIVE" }, select: { id: true, name: true, status: true }, orderBy: { name: "asc" } }),
    prisma.attribute.findMany({
      where: includeInactive ? {} : { status: "ACTIVE" }, orderBy: { name: "asc" },
      select: { id: true, name: true, code: true, status: true, values: { where: includeInactive ? {} : { status: "ACTIVE" }, orderBy: [{ sortOrder: "asc" }, { value: "asc" }], select: { id: true, value: true, code: true, status: true } } },
    }),
  ]);
  return {
    categories: categories.map(({ id, name, parentId, path, status }) => ({ id, name, parentId, path, status, label: path.join(" / ") })),
    brands, attributes,
  };
}

export async function getProductDetailData(productId: string, actor: Actor) {
  const canViewCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const canViewInventory = actor.isAdministrator || actor.permissions.has("inventory.view");
  const product = await prisma.product.findUnique({
      where: { id: productId },
      include: {
        attributes: { include: { attribute: { select: { id: true, name: true, status: true } } } },
        images: { orderBy: { sortOrder: "asc" } },
        variants: {
          orderBy: { sku: "asc" },
          include: {
            options: { include: { attributeValue: { include: { attribute: { select: { name: true } } } } } },
            balances: { where: canViewInventory ? (actor.isAdministrator ? undefined : { storeId: { in: actor.assignedStoreIds } }) : { storeId: { in: [] } }, include: { store: { select: { id: true, name: true, code: true } } } },
            costHistory: { orderBy: { changedAt: "desc" }, take: 30, include: { actor: { select: { name: true } } } },
            _count: { select: { orderLines: true, purchaseLines: true, receiptLines: true, movements: true, transferLines: true, costHistory: true } },
          },
        },
      },
    });
  if (!product) return { product: null, formOptions: await getProductFormOptions(true), canViewInventory };
  const [formOptions, activity, protectedStock] = await Promise.all([
    getProductFormOptions(true),
    prisma.activityLog.findMany({
      where: { recordType: "Product", recordId: productId }, orderBy: { occurredAt: "desc" }, take: 50,
      select: { id: true, action: true, reason: true, occurredAt: true, actorLabel: true },
    }),
    prisma.storeInventory.findMany({
      where: { variantId: { in: product.variants.map(({ id }) => id) }, OR: [{ onHand: { not: 0 } }, { reserved: { not: 0 } }, { pendingInspection: { not: 0 } }, { damaged: { not: 0 } }] },
      distinct: ["variantId"], select: { variantId: true },
    }),
  ]);
  const protectedStockIds = new Set(protectedStock.map(({ variantId }) => variantId));
  return {
    product: {
      ...product,
      sellingPrice: product.sellingPrice.toString(), discountPrice: product.discountPrice?.toString() ?? "",
      currentCost: canViewCosts ? product.currentCost?.toString() ?? "" : "",
      variants: product.variants.map(({ costHistory, _count, ...variant }) => ({
        ...variant,
        sellingPrice: variant.sellingPrice?.toString() ?? "", discountPrice: variant.discountPrice?.toString() ?? "",
        costMode: canViewCosts ? variant.costMode : "INHERIT",
        currentCost: canViewCosts ? variant.currentCost?.toString() ?? "" : "",
        effectiveCost: canViewCosts ? (variant.costMode === "OVERRIDE" ? variant.currentCost : product.currentCost)?.toString() ?? null : null,
        attributes: variant.options.map(({ attributeValue }) => `${attributeValue.attribute.name}: ${attributeValue.value}`),
        attributeValueIds: variant.options.map(({ attributeValue }) => attributeValue.id),
        hasTransactionHistory: _count.orderLines + _count.purchaseLines + _count.receiptLines + _count.movements + _count.transferLines + _count.costHistory > 0 || protectedStockIds.has(variant.id),
        retired: Boolean(variant.archivedAt),
        storeStock: variant.balances.map((balance) => ({ storeId: balance.store.id, storeName: balance.store.name, storeCode: balance.store.code, onHand: balance.onHand, reserved: balance.reserved, available: balance.onHand - balance.reserved, pendingInspection: balance.pendingInspection, damaged: balance.damaged })),
        costEvents: canViewCosts ? costHistory.map((event) => ({ id: event.id, previous: event.previous?.toString() ?? null, next: event.next?.toString() ?? null, reason: event.reason, actor: event.actor?.name ?? "System", changedAt: event.changedAt })) : [],
      })),
      attributeIds: product.attributes.map(({ attributeId }) => attributeId),
      images: product.images.map(({ id, url, alt, sortOrder }) => ({ id, url, alt: alt ?? "", sortOrder })),
    },
    formOptions, activity, canViewInventory,
  };
}

export async function getCatalogFilters() {
  const [categories, brands] = await Promise.all([
    getCategoryTree(true),
    prisma.brand.findMany({ select: { id: true, name: true, status: true }, orderBy: { name: "asc" } }),
  ]);
  return { categories: categories.map((category) => ({ ...category, label: category.path.join(" / ") })), brands };
}
