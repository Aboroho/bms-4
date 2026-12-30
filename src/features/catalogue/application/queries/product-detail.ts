import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { PRODUCT_ATTRIBUTE_IMAGE_ORDER, PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '@/features/catalogue/domain/image-inheritance';
import { NotFoundError } from '@/lib/errors';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';

import { redactCosts, requiresCostVisibility } from '../../domain/policies/cost-visibility.policy';
import type { PermissionSubject } from '@/lib/auth/authorize';

export type ProductDetail = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

/**
 * Whether a variant may be removed from the product form at all.
 *
 * A variant with ANY historical or inventory reference — order lines, purchase
 * lines, transfer lines, stock movements or a non-zero stock balance — can
 * never be physically deleted (the server enforces this too; see
 * variant-sync). A variant carrying an assigned barcode — on the variant OR
 * its linked stock item — is likewise protected: removing it HIDES it rather
 * than deleting it, because printed labels and physical stickers may still
 * reference the code. The UI uses this to adjust the remove action and explain
 * why, while deactivation stays available.
 */
export type VariantDeletionProtection = { protected: boolean; reasons: string[] };

export type ProductDetailWithProtection = ProductDetail & {
  /** Keyed by variant id; missing entries mean the variant has no protection. */
  variantProtection: Record<string, VariantDeletionProtection>;
};

function buildVariantProtection(product: ProductDetail): Record<string, VariantDeletionProtection> {
  const map: Record<string, VariantDeletionProtection> = {};
  for (const variant of product.variants) {
    const stock = variant.stockItem;
    const reasons: string[] = [];
    if (stock) {
      if (stock._count.orderLines > 0) reasons.push('order history');
      if (stock._count.purchaseLines > 0) reasons.push('purchase history');
      if (stock._count.transferLines > 0) reasons.push('stock transfers');
      if (stock._count.movements > 0) reasons.push('stock movements');
      if (stock.balances.some((balance) => balance.quantity !== 0)) reasons.push('stock on hand');
    }
    if (reasons.length > 0) map[variant.id] = { protected: true, reasons };
  }
  return map;
}

/** Lightweight title lookup for route metadata (avoids loading the full detail). */
export async function getProductTitle(id: string): Promise<string | null> {
  const product = await prisma.product.findUnique({ where: { id }, select: { title: true } });
  return product?.title ?? null;
}

export async function getProductDetail(id: string, user: Actor): Promise<ProductDetailWithProtection> {
  const product = await prisma.product.findUnique({ where: { id }, select: productSelect });
  if (!product) throw new NotFoundError('Product');
  return { ...redactCosts(product, requiresCostVisibility(user)), variantProtection: buildVariantProtection(product) };
}

export async function buildVariantLabel(
  tx: Tx | typeof prisma,
  attributeValueIds: string[],
): Promise<{ label: string; map: Record<string, string> }> {
  if (attributeValueIds.length === 0) return { label: DEFAULT_VARIANT_LABEL, map: {} };
  const values = await prisma.attributeValue.findMany({
    where: { id: { in: attributeValueIds } },
    select: { id: true, value: true, attributeId: true },
  });
  const map = Object.fromEntries(values.map((value) => [value.attributeId, value.id]));
  const label = values.map((value) => value.value).join(' / ') || DEFAULT_VARIANT_LABEL;
  return { label, map };
}

const productSelect = {
  id: true,
  title: true,
  slug: true,
  baseSku: true,
  productType: true,
  status: true,
  sellingPrice: true,
  discountPrice: true,
  primaryImage: true,
  lowStockThreshold: true,
  isFeatured: true,
  shortDescription: true,
  shortDescriptionContent: true,
  shortDescriptionHtml: true,
  description: true,
  descriptionContent: true,
  descriptionHtml: true,
  weightGrams: true,
  productLengthMm: true,
  productWidthMm: true,
  productHeightMm: true,
  capacityMl: true,
  strapDropMm: true,
  countryOfOrigin: true,
  warrantyMonths: true,
  warrantyDetails: true,
  sizeGuideOverride: true,
  categoryAttributes: {
    orderBy: { categoryAttribute: { position: 'asc' } },
    select: {
      categoryAttributeId: true,
      value: true,
      categoryAttribute: { select: { name: true, inputType: true, isFilterable: true } },
    },
  },
  seoTitle: true,
  seoDescription: true,
  socialTitle: true,
  socialDescription: true,
  socialImage: true,
  specifications: { select: { id: true, label: true, value: true, position: true }, orderBy: { position: 'asc' } },
  tags: { select: { id: true, label: true } },
  archivedAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, sizeGuide: { select: { title: true, notes: true, chart: true } } } },
  brand: { select: { id: true, name: true } },
  attributes: {
    orderBy: PRODUCT_ATTRIBUTE_IMAGE_ORDER,
    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  },
  images: { select: { id: true, url: true, alt: true, position: true }, orderBy: { position: 'asc' } },
  variants: {
    select: {
      id: true,
      sku: true,
      barcode: true,
      hiddenAt: true,
      label: true,
      sellingPrice: true,
      discountPrice: true,
      discountDisabled: true,
      lowStockThreshold: true,
      imageUrl: true,
      isActive: true,
      position: true,
      stockItem: {
        select: {
          id: true,
          sku: true,
          currentCost: true,
          // Deletion-protection evidence (see VariantDeletionProtection).
          _count: { select: { movements: true, orderLines: true, purchaseLines: true, transferLines: true } },
          balances: { select: { quantity: true } },
        },
      },
      attributes: {
        orderBy: { attributeValue: { attribute: { position: 'asc' } } },
        select: { attributeId: true, attributeValueId: true },
      },
    },
    orderBy: { position: 'asc' },
  },
  stockItems: {
    select: {
      id: true,
      sku: true,
      barcode: true,
      variantId: true,
      isActive: true,
      listPrice: true,
      sellingPrice: true,
      discountPrice: true,
      currentCost: true,
      lowStockThreshold: true,
      imageUrl: true,
    },
  },
} satisfies Prisma.ProductSelect;

export type Actor = PermissionSubject & { id: string; name: string };

/** Attribute assignments restored by the product edit form (per-value photos and the persisted selection included). */
export async function getProductAttributeAssignments(productId: string) {
  return prisma.productAttribute.findMany({
    where: { productId },
    orderBy: PRODUCT_ATTRIBUTE_IMAGE_ORDER,
    select: {
      attributeId: true,
      // The per-value photo is part of what the edit form restores.
      imagePriority: true,
      values: { select: { attributeValueId: true, imageUrl: true, selected: true } },
      attribute: {
        select: {
          id: true,
          name: true,
          supportsImages: true,
          values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: [{ position: 'asc' }, { value: 'asc' }] },
        },
      },
    },
  });
}
