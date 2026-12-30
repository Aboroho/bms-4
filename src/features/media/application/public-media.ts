import 'server-only';

import { prisma } from '@/lib/db';
import { isManagedMediaUrl, storageKeyFromUrl } from '../domain/keys';
import { publicMediaUrlForAsset, type MediaPublicUrlResolution } from '../domain/public-url';
import { getMediaContext, type MediaContext } from './context';

/**
 * Centralized resolver from stored (possibly legacy) image URLs to the
 * STABLE anonymous public media URL of their underlying MediaAsset.
 *
 * Used by every public ecommerce serializer: given a batch of stored URL
 * values, it classifies each one and returns the value the public API must
 * emit:
 *
 * - managed (canonical `/media/…`, legacy `/api/uploads/…`, or absolute on
 *   the configured media origin) → the asset's public URL when the asset
 *   exists, is not deleted, is explicitly PUBLIC and is an image; otherwise
 *   `null` — private and unresolved managed images NEVER leak their
 *   authenticated URLs, and an unresolved managed image is never silently
 *   reclassified as external;
 * - anything else (external https images the product-media policy allows)
 *   passes through unchanged.
 *
 * Lookups are batched (one assets query + one aliases query per call) so a
 * page of products with galleries, variants, social images and rich
 * descriptions costs two queries total — never N+1. Aliases make URLs
 * stable across Media Manager renames/moves even when the stored value is
 * the older URL.
 */

export type PublicMediaUrlDeps = {
  context?: MediaContext;
  /** Injected public-media resolution (tests); otherwise taken from the context. */
  publicUrl?: MediaPublicUrlResolution;
  prismaClient?: Pick<typeof prisma, 'mediaAsset' | 'mediaAlias'>;
};

type PublicAssetRow = {
  mimeType: string;
  visibility: string;
  deletedAt: Date | null;
};

function isPublishableAsset(asset: PublicAssetRow): boolean {
  return !asset.deletedAt && asset.visibility === 'PUBLIC' && asset.mimeType.toLowerCase().startsWith('image/');
}

/**
 * Resolves a batch of stored image URL values to their public API values.
 * Returns a map with one entry per DISTINCT input value.
 */
export async function resolvePublicMediaUrls(
  urls: Iterable<string>,
  deps: PublicMediaUrlDeps = {},
): Promise<Map<string, string | null>> {
  const context = deps.context ?? (await getMediaContext());
  const publicUrl = deps.publicUrl ?? context.publicUrl;
  const db = deps.prismaClient ?? prisma;
  const values = [...new Set([...urls].filter((url) => typeof url === 'string' && url.trim() !== ''))];

  const managed = new Map<string, string>(); // stored value → storage key (or alias key)
  for (const value of values) {
    if (isManagedMediaUrl(value, context.urlConfig)) {
      const key = storageKeyFromUrl(value, context.urlConfig);
      if (key) managed.set(value, key);
    }
  }

  const keys = [...new Set(managed.values())];
  const result = new Map<string, string | null>();
  for (const value of values) {
    // Default: unchanged (external images pass through untouched).
    result.set(value, value);
  }
  // Managed values resolve in batch: one assets query (keyed by the current
  // storage key) plus one aliases query (legacy keys after renames/moves).
  // Two queries per call, regardless of how many products/urls arrive.
  if (keys.length > 0) {
    const [assets, aliases] = await Promise.all([
      db.mediaAsset.findMany({
        where: { storageKey: { in: keys } },
        select: { id: true, storageKey: true, mimeType: true, visibility: true, deletedAt: true },
      }),
      db.mediaAlias.findMany({
        where: { legacyKey: { in: keys } },
        select: { legacyKey: true, asset: { select: { id: true, storageKey: true, mimeType: true, visibility: true, deletedAt: true } } },
      }),
    ]);
    const byKey = new Map(assets.map((asset) => [asset.storageKey, asset] as const));
    for (const alias of aliases) if (!byKey.has(alias.legacyKey)) byKey.set(alias.legacyKey, alias.asset);
    for (const [value, key] of managed) {
      const asset = byKey.get(key);
      if (!publicUrl.enabled || !asset || !isPublishableAsset(asset)) {
        // Managed but not publishable (private, deleted, non-image, unknown
        // key, or feature disabled): emit nothing — never the authenticated
        // URL, and never a reclassification to "external".
        result.set(value, null);
        continue;
      }
      result.set(value, publicMediaUrlForAsset(asset.id, publicUrl.config));
    }
  }

  return result;
}

/**
 * Rewrites managed image sources inside sanitized rich-description HTML to
 * their public URLs, using a resolution map from {@link resolvePublicMediaUrls}.
 * Only `<img src>` attributes whose exact value appears in the map are
 * touched; private/unresolved managed images render as no image (src=""),
 * and external images pass through. Accepts both quote styles; attribute
 * values are re-escaped.
 */
export function rewriteManagedImagesInHtml(html: string | null, resolution: Map<string, string | null>): string | null {
  if (!html) return html;
  const IMG_SRC = /(<img\b[^>]*?\bsrc=)("([^"]*)"|'([^']*)')/gi;
  return html.replace(IMG_SRC, (match, prefix: string, _quoted: string, double?: string, single?: string) => {
    const raw = double ?? single;
    if (raw === undefined) return match;
    const decoded = raw
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    if (!resolution.has(decoded)) return match;
    const next = resolution.get(decoded) ?? '';
    const escaped = next
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return `${prefix}"${escaped}"`;
  });
}

/** Collects every stored media URL value from one public-catalogue product row. */
export function collectCatalogueMediaUrls(product: {
  primaryImage: string | null;
  socialImage?: string | null;
  shortDescriptionHtml?: string | null;
  descriptionHtml?: string | null;
  images: Array<{ url: string }>;
  stockItems: Array<{ imageUrl: string | null }>;
}): string[] {
  const urls: string[] = [];
  if (product.primaryImage) urls.push(product.primaryImage);
  if (product.socialImage) urls.push(product.socialImage);
  for (const image of product.images) urls.push(image.url);
  for (const item of product.stockItems) if (item.imageUrl) urls.push(item.imageUrl);
  for (const html of [product.shortDescriptionHtml, product.descriptionHtml]) {
    if (!html) continue;
    for (const match of html.matchAll(/<img\b[^>]*?\bsrc=("[^"]*"|'[^']*')/gi)) {
      urls.push(match[1]!.slice(1, -1));
    }
  }
  return urls;
}
