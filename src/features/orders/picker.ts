import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

/**
 * Order product picker data (spec 7.4 C).
 *
 * Orders sell one variant at a time, so the picker works in two steps: base
 * products are listed first, then expanding one reveals its attribute axes
 * (Color, Size…) and the combination is resolved to exactly one variant. A
 * product with no attributes resolves straight to its single variant.
 */

export const ORDER_PICKER_PAGE_SIZE = 20;

export type PickerAxis = {
  attributeId: string;
  name: string;
  values: Array<{ id: string; value: string }>;
};

export type PickerVariant = {
  id: string;
  sku: string;
  label: string;
  sellingPrice: string;
  discountPrice: string | null;
  /** Unit price charged: the discount price when one exists. */
  unitPrice: string;
  imageUrl: string | null;
  isActive: boolean;
  /** Attribute value id per axis, used to resolve a chip combination. */
  attributeValueIds: string[];
};

export type PickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Cheapest–dearest unit price across variants, for the list row. */
  priceRange: { min: string; max: string } | null;
  axes: PickerAxis[];
  variants: PickerVariant[];
};

const PICKER_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  attributes: {
    orderBy: { attribute: { position: 'asc' } },
    select: {
      attributeId: true,
      // The values carry the attribute-level photos a variant inherits from.
      values: { select: { attributeValueId: true, imageUrl: true } },
      attribute: {
        select: { name: true, values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } } },
      },
    },
  },
  variants: {
    where: { isActive: true },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      sku: true,
      label: true,
      sellingPrice: true,
      discountPrice: true,
      imageUrl: true,
      isActive: true,
      attributes: {
        orderBy: { attributeValue: { attribute: { position: 'asc' } } },
        select: { attributeValueId: true },
      },
    },
  },
} satisfies Prisma.ProductSelect;

type PickerRow = Prisma.ProductGetPayload<{ select: typeof PICKER_SELECT }>;

function unitPriceOf(
  variant: { sellingPrice: Prisma.Decimal | null; discountPrice: Prisma.Decimal | null },
  productPrice: Prisma.Decimal,
): string {
  // A variant without its own price inherits the product's (spec 7.4 D).
  return (variant.discountPrice ?? variant.sellingPrice ?? productPrice).toString();
}

function mapProduct(product: PickerRow): PickerProduct {
  // Inheritance is applied here, once, so the picker, the order line and the
  // printed paperwork all show the same picture: variant -> attribute -> product.
  const attributeImages = attributeImageMap(product.attributes);
  const productImage = product.primaryImage;

  const variantRows: PickerVariant[] = product.variants.map((variant) => {
    return {
      // The variant is the stock-bearing identity, so it is also the line's.
      id: variant.id,
      sku: variant.sku,
      label: variant.label,
      sellingPrice: (variant.sellingPrice ?? product.sellingPrice).toString(),
      discountPrice: variant.discountPrice?.toString() ?? null,
      unitPrice: unitPriceOf(variant, product.sellingPrice),
      imageUrl:
        variant.imageUrl ??
        variant.attributes.map((attribute) => attributeImages.get(attribute.attributeValueId)).find(Boolean) ??
        productImage,
      isActive: variant.isActive,
      attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId),
    };
  });

  // Every product — regular or variant — owns at least one variant row now, so
  // there is no second kind of sellable unit to merge in.
  const variants: PickerVariant[] = variantRows;

  const prices = variants.map((variant) => Number(variant.unitPrice)).filter((value) => Number.isFinite(value));
  // Products always have at least one variant row (REGULAR products own a
  // Default variant), so the range is simply min..max of the unit prices.
  const priceRange =
    prices.length > 0
      ? { min: Math.min(...prices).toFixed(2), max: Math.max(...prices).toFixed(2) }
      : { min: product.sellingPrice.toString(), max: product.sellingPrice.toString() };

  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    priceRange,
    // Axes only make sense when variants actually vary by them.
    axes:
      product.attributes.length > 0 && variants.length > 1
        ? product.attributes.map((attribute) => ({
            attributeId: attribute.attributeId,
            name: attribute.attribute.name,
            values: attribute.attribute.values,
          }))
        : [],
    variants,
  };
}

export async function listOrderPickerProducts(params: {
  q?: string;
  categoryId?: string;
  brandId?: string;
  availability?: 'IN_STOCK' | 'OUT_OF_STOCK';
  storeId: string | null;
  page: number;
  pageSize?: number;
}): Promise<{ rows: PickerProduct[]; total: number; page: number; pageCount: number }> {
  const pageSize = Math.min(Math.max(params.pageSize ?? ORDER_PICKER_PAGE_SIZE, 1), 50);
  const where: Prisma.ProductWhereInput = {
    status: 'ACTIVE',
    // A product is offerable when it has at least one active variant.
    variants: { some: { isActive: true } },
    ...(params.q ? { OR: [{ title: { contains: params.q } }, { baseSku: { contains: params.q } }] } : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(params.brandId ? { brandId: params.brandId } : {}),
  };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      orderBy: { title: 'asc' },
      select: PICKER_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  /*
   * Availability is per store, so it cannot be a SQL predicate on the product.
   * It is resolved for the returned page only (20 rows at most), and it means
   * exactly what the policy means by sellable: On hand minus Booked.
   */
  let rows = products.map(mapProduct);
  if (params.availability) {
    const variantIds = rows.flatMap((product) => product.variants.map((variant) => variant.id));
    const balances = variantIds.length
      ? await prisma.storeBalance.findMany({
          where: {
            variantId: { in: variantIds },
            bucket: { in: ['ON_HAND', 'BOOKED'] as never },
            ...(params.storeId ? { storeId: params.storeId } : {}),
          },
          select: { variantId: true, bucket: true, quantity: true },
        })
      : [];
    const availableByVariant = new Map<string, number>();
    for (const balance of balances) {
      const delta = balance.bucket === 'ON_HAND' ? balance.quantity : -balance.quantity;
      availableByVariant.set(balance.variantId, (availableByVariant.get(balance.variantId) ?? 0) + delta);
    }
    rows = rows.filter((product) => {
      const hasStock = product.variants.some((variant) => (availableByVariant.get(variant.id) ?? 0) > 0);
      return params.availability === 'IN_STOCK' ? hasStock : !hasStock;
    });
  }

  return {
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    total,
    rows,
  };
}

/** One product with its axes and variants, used when a row is expanded. */
export async function orderPickerProduct(productId: string): Promise<PickerProduct | null> {
  const product = await prisma.product.findFirst({
    where: { id: productId, status: 'ACTIVE' },
    select: PICKER_SELECT,
  });
  return product ? mapProduct(product) : null;
}

/**
 * Availabilities used as stepper limits, keyed by variant.
 *
 * "Available" is On hand minus Booked — the same number the order service checks
 * before it reserves, so the picker can never promise stock the server will
 * refuse.
 */
export async function pickerAvailability(variantIds: string[], storeId: string | null): Promise<Record<string, number>> {
  if (variantIds.length === 0) return {};
  const balances = await prisma.storeBalance.findMany({
    where: { variantId: { in: variantIds }, bucket: { in: ['ON_HAND', 'BOOKED'] as never }, ...(storeId ? { storeId } : {}) },
    select: { variantId: true, bucket: true, quantity: true },
  });
  /*
   * Every requested id gets an entry, zero included. Returning only the ids that
   * happen to own a balance row would leave the rest absent, and absent is
   * indistinguishable from "not answered" — the picker then rendered
   * "Pre-order" for items it simply had not heard back about.
   */
  const result: Record<string, number> = {};
  for (const id of variantIds) result[id] = 0;
  for (const balance of balances) {
    const delta = balance.bucket === 'ON_HAND' ? balance.quantity : -balance.quantity;
    result[balance.variantId] = (result[balance.variantId] ?? 0) + delta;
  }
  return result;
}
