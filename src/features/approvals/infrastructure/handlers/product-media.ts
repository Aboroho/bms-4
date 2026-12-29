import { z } from 'zod';

import { getProductDetail, updateProductMedia } from '@/features/catalogue/server';
import { getMediaContext, importAssetFromUrl, toAssetDto } from '@/features/media/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';

/**
 * `product.update_media` — proposes a primary image and/or ordered gallery.
 *
 * Gallery entries are either existing media-library URLs (relative `/media…`
 * paths or URLs under the configured media base) or external http(s) URLs.
 * External images are NOT fetched at proposal time; at execution they are
 * imported through the media library's existing safe URL import (SSRF/DNS/
 * redirect/size/content-type checks intact) and the stored library URL is
 * what gets applied. Source metadata (page URL, provider, attribution,
 * licence) proposed by the agent is preserved on the item payload — a found
 * image is never assumed to be licensed for commercial use.
 *
 * Execution delegates to the existing `updateProductMedia` command after
 * re-verifying the version+fingerprint captured at proposal time.
 */

const sourceSchema = z
  .object({
    url: z.string().trim().url().max(2000).optional(),
    filename: z.string().trim().min(1).max(300).optional(),
    provider: z.string().trim().min(1).max(100).optional(),
    pageUrl: z.string().trim().url().max(2000).optional(),
    attribution: z.string().trim().max(500).optional(),
    license: z.string().trim().max(200).optional(),
  })
  .strict();

const imageSchema = z
  .object({
    url: z.string().trim().min(1).max(1000),
    alt: z.string().trim().max(200).nullish().transform((v) => (v ? v : null)).optional(),
    source: sourceSchema.optional(),
  })
  .strict();

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
    primaryImage: z.string().trim().max(1000).nullish().transform((v) => (v ? v : null)).optional(),
    images: z.array(imageSchema).max(12).optional(),
  })
  .strict()
  .refine((value) => value.primaryImage !== undefined || value.images !== undefined, {
    message: 'Propose a primary image and/or a gallery.',
  });

/** Reject non-http(s) schemes (data:, blob:, javascript:, protocol-relative). */
function assertSafeImageRef(url: string): void {
  // Protocol-relative URLs ("//host/path") inherit the page scheme and load
  // attacker-chosen hosts — never treat them as internal media paths.
  if (url.startsWith('//')) {
    throw new ValidationError('Protocol-relative image URLs are not allowed; use an absolute http(s) URL or a media-library path.');
  }
  if (url.startsWith('/')) return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ValidationError(`Image URL is not a valid media path or URL: ${url.slice(0, 120)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError(`Image URL must use http(s) or a media-library path: ${url.slice(0, 120)}`);
  }
}

function currentGallery(product: Awaited<ReturnType<typeof getProductDetail>>) {
  return product.images.map((image) => ({ url: image.url, alt: image.alt }));
}

function fingerprintOf(product: Awaited<ReturnType<typeof getProductDetail>>): string {
  return sha256Hex({
    version: product.version,
    primaryImage: product.primaryImage,
    images: product.images.map((image) => ({ url: image.url, alt: image.alt, position: image.position })),
  });
}

function isExternalUrl(url: string, mediaBaseUrl: string): boolean {
  if (url.startsWith('/')) return false;
  if (mediaBaseUrl && url.startsWith(mediaBaseUrl)) return false;
  return /^https?:\/\//i.test(url);
}

export const productMediaHandler: ApprovalHandler = {
  actionType: 'product.update_media',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.media.manage'],

  async validate(actor, rawPayload) {
    const parsed = payloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new ValidationError(
        first ? `Invalid media proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid media proposal.',
      );
    }
    const payload = parsed.data;
    if (payload.primaryImage) assertSafeImageRef(payload.primaryImage);
    for (const image of payload.images ?? []) assertSafeImageRef(image.url);

    const product = await getProductDetail(payload.productId, actor);
    const gallery = currentGallery(product);

    const proposal: ValidatedProposal = {
      targetEntityId: payload.productId,
      title: product.title,
      payload: payload as Record<string, unknown>,
      snapshot: { primaryImage: product.primaryImage, images: gallery },
      preview: {
        productId: product.id,
        productTitle: product.title,
        baseSku: product.baseSku,
        productVersion: product.version,
        currentPrimaryImage: product.primaryImage,
        proposedPrimaryImage: payload.primaryImage ?? '(kept)',
        currentGallery: gallery,
        proposedGallery:
          payload.images?.map((image) => ({
            url: image.url,
            alt: image.alt ?? null,
            source: image.source ?? null,
            external: !image.url.startsWith('/'),
          })) ?? '(unchanged)',
      },
      expectedVersion: product.version,
      fingerprint: fingerprintOf(product),
    };
    return proposal;
  },

  async execute(actor, item) {
    const payload = payloadSchema.parse(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw new ApprovalConflictError(
        `Product "${product.title}" media changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
      );
    }

    // Import external images into the media library now (post-approval),
    // through the existing safe URL import. Existing library URLs pass
    // through unchanged. No network I/O happens inside any transaction here:
    // imports complete before the catalogue command opens its own.
    const context = await getMediaContext();
    const imported = new Map<string, string>();
    const resolveUrl = async (url: string, filename?: string): Promise<string> => {
      assertSafeImageRef(url);
      if (!isExternalUrl(url, context.baseUrl)) return url;
      const cached = imported.get(url);
      if (cached) return cached;
      const asset = await importAssetFromUrl(actor, context, {
        url,
        folderId: null,
        ...(filename ? { filename } : {}),
      });
      const dto = toAssetDto(asset, 0, context);
      imported.set(url, dto.url);
      return dto.url;
    };

    const images = await Promise.all(
      (payload.images ?? []).map(async (image) => ({
        url: await resolveUrl(image.url, image.source?.filename),
        alt: image.alt ?? null,
      })),
    );
    const primaryImage =
      payload.primaryImage === undefined ? undefined : payload.primaryImage === null ? null : await resolveUrl(payload.primaryImage);

    return updateProductMedia(actor, {
      productId: payload.productId,
      ...(primaryImage !== undefined ? { primaryImage } : {}),
      // The command requires the full gallery list; when the proposal only
      // changed the primary image, re-apply the current gallery unchanged.
      images: payload.images === undefined ? galleryOf(product) : images,
      reason: `Approved agent proposal ${item.reference}`,
    });
  },
};

function galleryOf(product: Awaited<ReturnType<typeof getProductDetail>>) {
  return product.images.map((image) => ({ url: image.url, alt: image.alt }));
}
