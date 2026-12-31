import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import {
  collectCatalogueMediaUrls,
  resolvePublicMediaUrls,
} from '@/features/media/application/public-media';
import { inventoryStores, productWhereWithSearch, requireSiteConfig } from './public-catalogue';

export async function buildMetaCommerceFeed(context: EcommerceApiContext): Promise<{ body: string; fileName: string }> {
  const config = requireSiteConfig(context);
  if (!config.metaFeedEnabled || !context.site.publicBaseUrl) throw new NotFoundError('Enabled Meta product feed');
  const stores = inventoryStores(context);
  const storeIds = stores.map((entry) => entry.storeId);
  const products = await prisma.product.findMany({
    where: productWhereWithSearch(context),
    orderBy: { title: 'asc' },
    take: MAX_FEED_ITEMS,
    select: {
      id: true,
      title: true,
      slug: true,
      shortDescription: true,
      description: true,
      primaryImage: true,
      images: { orderBy: { position: 'asc' }, select: { url: true } },
      brand: { select: { name: true } },
      stockItems: {
        where: { isActive: true },
        orderBy: { sku: 'asc' },
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          sellingPrice: true,
          discountPrice: true,
          imageUrl: true,
          balances: { where: { bucket: 'AVAILABLE', ...(storeIds.length ? { storeId: { in: storeIds } } : { storeId: '__none__' }) }, select: { quantity: true } },
        },
      },
    },
  });
  // Public media resolution: managed images emitted as their stable public
  // URL (only when the asset is explicitly PUBLIC — otherwise dropped, never
  // a private authenticated URL in a public feed); external images pass
  // through. One batched assets+aliases lookup for the whole feed.
  const mediaMap = await resolvePublicMediaUrls(products.flatMap((product) => collectCatalogueMediaUrls(product)));
  const resolvedValue = (value: string | null | undefined): string | null => {
    if (value === null || value === undefined) return null;
    const resolved = mediaMap.get(value);
    return resolved === undefined ? value : resolved;
  };

  // `additional_image_link` carries the first gallery image beyond the primary;
  // Meta uses it for the carousel and it is part of the ordered gallery, not a
  // separate source of truth.
  const fields = ['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'additional_image_link', 'brand'];
  const rows = [fields.map(csvField).join(',')];
  for (const product of products) {
    for (const item of product.stockItems) {
      const available = item.balances.reduce((total, balance) => total + balance.quantity, 0);
      const price = String(item.discountPrice ?? item.sellingPrice);
      const link = new URL(`/products/${encodeURIComponent(product.slug)}?sku=${encodeURIComponent(item.sku)}`, `${context.site.publicBaseUrl.replace(/\/$/, '')}/`).toString();
      const primary = resolvedValue(item.imageUrl ?? product.primaryImage);
      const gallery = (product.images ?? [])
        .map((image) => resolvedValue(image.url))
        .filter((url): url is string => url !== null);
      const secondary = gallery.find((url) => url !== primary) ?? null;
      rows.push([
        item.sku,
        item.variantLabel ? `${product.title} - ${item.variantLabel}` : product.title,
        product.shortDescription ?? product.description ?? '',
        available > 0 ? 'in stock' : 'out of stock',
        'new',
        `${price} ${config.currency}`,
        link,
        absolutePublicUrl(context.site.publicBaseUrl, primary),
        absolutePublicUrl(context.site.publicBaseUrl, secondary),
        product.brand?.name ?? '',
      ].map(csvField).join(','));
    }
  }
  return { body: `${rows.join('\n')}\n`, fileName: `${context.site.slug}-meta-catalog.csv` };
}

const MAX_FEED_ITEMS = 5000;

function csvField(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function absolutePublicUrl(baseUrl: string, pathOrUrl: string | null): string {
  if (!pathOrUrl) return '';
  try {
    const url = new URL(pathOrUrl, `${baseUrl.replace(/\/$/, '')}/`);
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : '';
  } catch {
    return '';
  }
}
