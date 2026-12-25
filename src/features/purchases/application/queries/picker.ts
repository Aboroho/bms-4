import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';

/**
 * Base-product catalogue used by the purchase picker (spec 5, "Add Products").
 *
 * Purchasing happens at product level even when the product has variants: the
 * buyer picks "Speedline Running Shoe", then sets quantities per size inside
 * the form. Only finished, sellable units are bought, so products without a
 * stock item are left out — there is nothing to put on a purchase line.
 */

export const PRODUCT_PICKER_PAGE_SIZE = 12;

/**
 * One collapsed row of the purchase picker.
 *
 * The list used to return every product's full variant rows — attribute
 * chips, photos and, notably, each variant's `currentCost` — even though a
 * collapsed row renders only the title, SKU, category/brand, photo and a
 * variant-count badge. The rows now carry just those, and the variant detail
 * (with costs, for authorized users) is loaded by `purchasePickerProduct` /
 * `purchasePickerProducts` when a product is expanded or confirmed.
 */
export type PurchasePickerProductSummary = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Active stock items — the units a purchase line can be split across. */
  variantCount: number;
};

export type PurchasePickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Variant rows shown when the product is expanded, already cost-defaulted. */
  variants: Array<{
    stockItemId: string;
    sku: string;
    label: string;
    /** Attribute chips such as "Black", "39". */
    chips: string[];
    /** Variant photo, or the product photo when it has none. */
    imageUrl: string | null;
    /** The variant's current unit cost, used to prefill the purchase line. */
    defaultUnitCost: string | null;
  }>;
};

/** Purchases only ever hold sellable stock items, so a product needs at least one. */
const HAS_STOCK_ITEM: Prisma.ProductWhereInput = { stockItems: { some: { isActive: true } } };

type PurchaseStockItemImage = {
  imageUrl: string | null;
  variant: { imageUrl: string | null; attributes: Array<{ attributeValueId: string }> } | null;
};

function effectiveImageForStockItem(
  item: PurchaseStockItemImage,
  productImage: string | null,
  attributeImages: ReadonlyMap<string, string | null>,
): string | null {
  return resolveStockItemImage({
    stockItemImage: item.imageUrl,
    variant: item.variant
      ? {
          imageUrl: item.variant.imageUrl,
          attributeValueIds: item.variant.attributes.map((attribute) => attribute.attributeValueId),
        }
      : null,
    attributeImages,
    productImage,
  });
}

const PURCHASE_PICKER_SUMMARY_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  _count: { select: { stockItems: { where: { isActive: true } } } },
} satisfies Prisma.ProductSelect;

export async function listPurchasePickerProducts(params: {
  q?: string;
  categoryId?: string;
  brandId?: string;
  page: number;
  pageSize?: number;
}): Promise<{ rows: PurchasePickerProductSummary[]; total: number; page: number; pageCount: number }> {
  const pageSize = Math.min(Math.max(params.pageSize ?? PRODUCT_PICKER_PAGE_SIZE, 1), 50);
  const where: Prisma.ProductWhereInput = {
    status: 'ACTIVE',
    ...HAS_STOCK_ITEM,
    ...(params.q
      ? { OR: [{ title: { contains: params.q, mode: 'insensitive' } }, { baseSku: { contains: params.q, mode: 'insensitive' } }] }
      : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(params.brandId ? { brandId: params.brandId } : {}),
  };

  // Collapsed rows only (see PurchasePickerProductSummary): no variant rows,
  // no attribute values and — importantly — no current costs are read here.
  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      orderBy: { title: 'asc' },
      select: PURCHASE_PICKER_SUMMARY_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    total,
    rows: products.map((product) => ({
      id: product.id,
      title: product.title,
      baseSku: product.baseSku,
      imageUrl: product.primaryImage,
      categoryName: product.category.name,
      brandName: product.brand?.name ?? null,
      variantCount: product._count.stockItems,
    })),
  };
}

/*
 * Full variant detail for a picked product.
 *
 * `currentCost` is confidential purchase-cost data and is selected ONLY when
 * the caller may see costs (`includeCost`, decided by the server action from
 * `costs.view`). Previously the column was read for every picker user and
 * blanked afterwards for those without the permission — retrieving exactly
 * the values the permission exists to withhold. Without the permission the
 * column is never read and `defaultUnitCost` is null by construction.
 */
const PURCHASE_PICKER_DETAIL_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  attributes: {
    orderBy: { attribute: { position: 'asc' } },
    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  },
  category: { select: { name: true } },
  brand: { select: { name: true } },
  stockItems: {
    where: { isActive: true },
    orderBy: { variant: { position: 'asc' } },
    select: {
      id: true,
      sku: true,
      variantLabel: true,
      imageUrl: true,
      variant: {
        select: {
          label: true,
          imageUrl: true,
          attributes: {
            orderBy: { attributeValue: { attribute: { position: 'asc' } } },
            select: {
              attributeValueId: true,
              attributeValue: { select: { value: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

type PurchasePickerDetailRow = Prisma.ProductGetPayload<{ select: typeof PURCHASE_PICKER_DETAIL_SELECT }>;

function purchasePickerDetailSelect(includeCost: boolean): Prisma.ProductSelect {
  if (!includeCost) return PURCHASE_PICKER_DETAIL_SELECT;
  return {
    ...PURCHASE_PICKER_DETAIL_SELECT,
    stockItems: {
      ...PURCHASE_PICKER_DETAIL_SELECT.stockItems,
      select: { ...PURCHASE_PICKER_DETAIL_SELECT.stockItems.select, currentCost: true },
    },
  } as Prisma.ProductSelect;
}

function mapPurchasePickerProduct(product: PurchasePickerDetailRow, includeCost: boolean): PurchasePickerProduct {
  const attributeImages = attributeImageMap(product.attributes);
  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    variants: product.stockItems.map((item) => ({
      stockItemId: item.id,
      sku: item.sku,
      label: item.variant?.label ?? item.variantLabel ?? 'Default',
      chips: item.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
      imageUrl: effectiveImageForStockItem(item, product.primaryImage, attributeImages),
      defaultUnitCost: includeCost ? ((item as { currentCost?: Prisma.Decimal | null }).currentCost?.toString() ?? null) : null,
    })),
  };
}

async function loadPurchasePickerDetails(where: Prisma.ProductWhereInput, includeCost: boolean): Promise<PurchasePickerDetailRow[]> {
  const rows = await prisma.product.findMany({
    where,
    orderBy: { title: 'asc' },
    select: purchasePickerDetailSelect(includeCost),
  });
  return rows as unknown as PurchasePickerDetailRow[];
}

/**
 * One product with its variant rows, used when a picked product is expanded
 * inside the form. Returns null when the product is gone or no longer sellable.
 * Costs are read only when `includeCost` is set by an authorized caller.
 */
export async function purchasePickerProduct(
  productId: string,
  options: { includeCost?: boolean } = {},
): Promise<PurchasePickerProduct | null> {
  const includeCost = options.includeCost ?? false;
  const [product] = await loadPurchasePickerDetails({ id: productId, status: 'ACTIVE', ...HAS_STOCK_ITEM }, includeCost);
  return product ? mapPurchasePickerProduct(product, includeCost) : null;
}

/** Most products one batched hydration call will look at. */
export const PURCHASE_PICKER_HYDRATION_LIMIT = 50;

/**
 * Full variant detail for several picked products in ONE read — the bounded
 * batch hydration used when the picker confirms a selection, instead of one
 * request per product. Products come back in the order their ids were given;
 * ids that no longer resolve to a sellable product are omitted.
 */
export async function purchasePickerProducts(
  productIds: string[],
  options: { includeCost?: boolean } = {},
): Promise<PurchasePickerProduct[]> {
  const includeCost = options.includeCost ?? false;
  const ids = [...new Set(productIds.filter(Boolean))].slice(0, PURCHASE_PICKER_HYDRATION_LIMIT);
  if (ids.length === 0) return [];
  const rows = await loadPurchasePickerDetails({ id: { in: ids }, status: 'ACTIVE', ...HAS_STOCK_ITEM }, includeCost);
  const byId = new Map(rows.map((row) => [row.id, mapPurchasePickerProduct(row, includeCost)]));
  return ids.flatMap((id) => {
    const product = byId.get(id);
    return product ? [product] : [];
  });
}

/** Filter sources for the picker. Only active categories and brands are offered. */
export async function purchasePickerFilters(): Promise<{
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
}> {
  const [categories, brands] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { categories, brands };
}
