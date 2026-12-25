import 'server-only';

import { prisma } from '@/lib/db';
import { attributeImageMap, resolveStockItemImage, PRODUCT_ATTRIBUTE_IMAGE_ORDER, PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '../../domain/image-inheritance';
import { resolveEffectivePricing } from '../../domain/pricing';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import type { SessionUser } from '@/lib/auth/session';
import type { GalleryImage } from '../../ui/components/product-gallery';
import type { PickerAxis, PickerProduct, PickerVariant } from '../../ui/components/product-purchase-panel';

/**
 * Read model for the redesigned product Overview — an ecommerce single-product
 * page rather than an internal admin dashboard.
 *
 * Nothing is re-derived here. Prices come from the existing
 * `resolveEffectivePricing`, variant images from the existing image-inheritance
 * rules, and the availability figure folds the AVAILABLE balances through the
 * same store-scope resolution and bucket rule the Stock page uses
 * (`available.visible` in the Stock feature's `buildFigureIndex`: the sum of
 * the AVAILABLE bucket over the caller's visible stores). That is why the
 * "Available" number on the Overview, the Inventory tab and the Stock page
 * agree for the same stock item and the same permission scope — without
 * re-reading the whole product a second time just for that one figure.
 *
 * Only variants that actually exist in the database and are active are
 * returned, so the attribute picker can only ever resolve to a real variant.
 */

export type ProductOverviewData = {
  product: PickerProduct;
  axes: PickerAxis[];
  variants: PickerVariant[];
  galleryImages: GalleryImage[];
};

/** Percentage saved, or null when there is no discount or it is not a saving. */
function discountPercentOf(selling: number, effective: number): number | null {
  if (!Number.isFinite(selling) || !Number.isFinite(effective) || selling <= 0) return null;
  if (effective >= selling) return null;
  return Math.round(((selling - effective) / selling) * 100);
}

export async function getProductOverviewData(user: SessionUser, productId: string): Promise<ProductOverviewData | null> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      title: true,
      baseSku: true,
      status: true,
      archivedAt: true,
      productType: true,
      sellingPrice: true,
      discountPrice: true,
      primaryImage: true,
      images: { select: { id: true, url: true, alt: true, position: true }, orderBy: { position: 'asc' } },
      attributes: {
        orderBy: PRODUCT_ATTRIBUTE_IMAGE_ORDER,
        select: {
          ...PRODUCT_ATTRIBUTE_IMAGE_SELECT,
          attribute: {
            select: {
              name: true,
              supportsImages: true,
              values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } },
            },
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
          isActive: true,
          imageUrl: true,
          sellingPrice: true,
          discountPrice: true,
          discountDisabled: true,
          attributes: {
            orderBy: [
              { attributeValue: { attribute: { position: 'asc' } } },
              { attributeValue: { position: 'asc' } },
            ],
            select: { attributeId: true, attributeValueId: true },
          },
          stockItem: { select: { id: true, isActive: true, imageUrl: true, sku: true } },
        },
      },
      stockItems: {
        where: { variantId: null },
        select: { id: true, sku: true, isActive: true, imageUrl: true, sellingPrice: true, discountPrice: true },
      },
    },
  });
  if (!product) return null;

  const attributeImages = attributeImageMap(product.attributes);

  /*
   * Availability per stock item, folded directly: the AVAILABLE bucket summed
   * over the caller's visible stores — exactly the figure the Stock feature's
   * `buildFigureIndex` exposes as `available.visible` (same scope resolution,
   * same bucket, same membership rule), so the number shown next to a variant
   * here is the number shown on the Stock page. The product was already read
   * above, so only the balances are fetched — not the Stock feature's whole
   * product read model.
   */
  const scopes = await resolveStoreScopes(user);
  const availabilityItemIds = [
    ...new Set([
      ...product.variants.flatMap((variant) => (variant.stockItem ? [variant.stockItem.id] : [])),
      ...product.stockItems.map((item) => item.id),
    ]),
  ];
  const availableByStockItem = new Map<string, number>();
  if (availabilityItemIds.length > 0 && scopes.visibleStoreIds.length > 0) {
    const balances = await prisma.inventoryBalance.findMany({
      where: {
        stockItemId: { in: availabilityItemIds },
        storeId: { in: scopes.visibleStoreIds },
        bucket: 'AVAILABLE',
      },
      select: { stockItemId: true, quantity: true },
    });
    for (const balance of balances) {
      availableByStockItem.set(balance.stockItemId, (availableByStockItem.get(balance.stockItemId) ?? 0) + balance.quantity);
    }
  }

  const productPricing = resolveEffectivePricing(
    { sellingPrice: product.sellingPrice, discountPrice: product.discountPrice },
    null,
  );
  const productActive = product.status === 'ACTIVE' && product.archivedAt === null;

  /*
   * Axes: the attributes this product configures, limited to values that are
   * actually used by an active variant. A value no variant uses can never be
   * selected, which is what makes an invalid combination unreachable.
   */
  const usedValueIds = new Set(
    product.variants.flatMap((variant) => variant.attributes.map((attribute) => attribute.attributeValueId)),
  );
  const axes: PickerAxis[] = product.attributes
    .map((attribute) => {
      // Only values that are still active in the shared catalogue…
      const activeValueIds = new Set(attribute.attribute.values.map((value) => value.id));
      return {
        attributeId: attribute.attributeId,
        name: attribute.attribute.name,
        // …AND configured on this product (the ProductAttributeValue rows)…
        values: attribute.values
          .filter((row) => activeValueIds.has(row.attributeValueId) && usedValueIds.has(row.attributeValueId))
          // …AND actually used by an active variant. A value that fails any of
          // these can never be selected, so no invalid combination is reachable.
          .map((row) => ({
            id: row.attributeValueId,
            value: row.attributeValue.value,
            imageUrl: row.imageUrl,
          })),
      };
    })
    .filter((axis) => axis.values.length > 0);

  const configuredValueIds = new Set(axes.flatMap((axis) => axis.values.map((value) => value.id)));

  const variants: PickerVariant[] = product.variants.flatMap((variant) => {
    // A variant with no active stock item is not sellable and is not offered.
    const stockItem = variant.stockItem && variant.stockItem.isActive ? variant.stockItem : null;
    if (!stockItem) return [];
    const pricing = resolveEffectivePricing(product, variant);
    const attributeValueIds = variant.attributes
      .map((attribute) => attribute.attributeValueId)
      .filter((id) => configuredValueIds.has(id));
    const imageUrl = resolveStockItemImage({
      stockItemImage: stockItem.imageUrl,
      variant: { imageUrl: variant.imageUrl, attributeValueIds },
      attributeImages,
      productImage: product.primaryImage,
    });
    const selling = Number(pricing.sellingPrice);
    const effective = Number(pricing.effectivePrice);
    return [
      {
        stockItemId: stockItem.id,
        variantId: variant.id,
        sku: stockItem.sku || variant.sku,
        label: variant.label,
        attributeValueIds,
        imageUrl,
        effectivePrice: pricing.effectivePrice.toFixed(2),
        listPrice: pricing.discountPrice ? pricing.sellingPrice.toFixed(2) : null,
        discountPercent: pricing.discountPrice ? discountPercentOf(selling, effective) : null,
        available: availableByStockItem.get(stockItem.id) ?? 0,
        sellable: productActive && variant.isActive && stockItem.isActive,
      },
    ];
  });

  /*
   * A regular product has no variant rows: its single default stock item is the
   * sellable unit, presented as the one option.
   */
  if (product.productType === 'REGULAR' && variants.length === 0) {
    const stockItem = product.stockItems.find((item) => item.isActive) ?? product.stockItems[0] ?? null;
    if (stockItem) {
      const pricing = resolveEffectivePricing(
        { sellingPrice: stockItem.sellingPrice ?? product.sellingPrice, discountPrice: stockItem.discountPrice ?? product.discountPrice },
        null,
      );
      variants.push({
        stockItemId: stockItem.id,
        variantId: null,
        sku: stockItem.sku,
        label: null,
        attributeValueIds: [],
        imageUrl: stockItem.imageUrl ?? product.primaryImage,
        effectivePrice: pricing.effectivePrice.toFixed(2),
        listPrice: pricing.discountPrice ? pricing.sellingPrice.toFixed(2) : null,
        discountPercent: pricing.discountPrice
          ? discountPercentOf(Number(pricing.sellingPrice), Number(pricing.effectivePrice))
          : null,
        available: availableByStockItem.get(stockItem.id) ?? 0,
        sellable: productActive && stockItem.isActive,
      });
    }
  }

  // Primary image first, then the gallery, de-duplicated by URL.
  const galleryImages: GalleryImage[] = [];
  if (product.primaryImage) {
    galleryImages.push({ id: 'primary', url: product.primaryImage, alt: product.title });
  }
  for (const image of product.images) {
    if (!image.url || galleryImages.some((existing) => existing.url === image.url)) continue;
    galleryImages.push({ id: image.id, url: image.url, alt: image.alt });
  }

  return {
    product: {
      id: product.id,
      title: product.title,
      baseSku: product.baseSku,
      status: product.status,
      productType: product.productType,
      // The base image: what the selection preview shows before anything is
      // chosen, and what it falls back to when a chosen value has no image of
      // its own. The purchase panel resolves every preview from this through the
      // shared `selectionPreviewImage` rules.
      imageUrl: product.primaryImage,
      price: productPricing.effectivePrice.toFixed(2),
      listPrice: productPricing.discountPrice ? productPricing.sellingPrice.toFixed(2) : null,
    },
    axes,
    variants,
    galleryImages,
  };
}
