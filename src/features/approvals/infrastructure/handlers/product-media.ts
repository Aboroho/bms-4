import { z } from 'zod';

import { getProductDetail, updateProductMedia } from '@/features/catalogue/server';
import { getMediaContext } from '@/features/media/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';
import { assertSafeMediaRef, classifyProductMediaUrl, resolveMediaImageForExecution } from './media-url';

/**
 * `product.update_media` — proposes a primary image and/or ordered gallery.
 *
 * Gallery entries are classified by parsed-URL rules (see `./media-url`):
 * BMS media-library URLs (managed root-relative paths, or absolute URLs on
 * the configured media origin under its base path) pass through unchanged;
 * every other well-formed http(s) URL is EXTERNAL and is imported at
 * execution through the media library's existing safe URL import
 * (SSRF/DNS/redirect/size/content-type checks intact). Protocol-relative,
 * non-http(s), credential-bearing, malformed, and non-library relative
 * URLs are rejected at proposal time. Source metadata (page URL, provider,
 * attribution, licence) proposed by the agent is preserved on the payload
 * and shown in the preview — a found image is never assumed to be licensed
 * for commercial use.
 *
 * Execution imports external images sequentially, recording each completed
 * import on the approval item (fenced by the execution attempt token), so
 * a retry after a crash reuses the imported asset instead of duplicating
 * it. It then delegates to the existing `updateProductMedia` command after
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

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid media proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid media proposal.',
    );
  }
  return parsed.data;
}

type ProductDetail = Awaited<ReturnType<typeof getProductDetail>>;

function currentGallery(product: ProductDetail) {
  return product.images.map((image) => ({ url: image.url, alt: image.alt }));
}

function fingerprintOf(product: ProductDetail): string {
  return sha256Hex({
    version: product.version,
    primaryImage: product.primaryImage,
    images: product.images.map((image) => ({ url: image.url, alt: image.alt, position: image.position })),
  });
}

function conflictError(product: ProductDetail, item: { expectedVersion: number | null }): ApprovalConflictError {
  return new ApprovalConflictError(
    `Product "${product.title}" media changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
  );
}

export const productMediaHandler: ApprovalHandler = {
  actionType: 'product.update_media',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.media.manage'],

  async validate(actor, rawPayload) {
    const payload = parsePayload(rawPayload);
    const context = await getMediaContext();
    if (payload.primaryImage) assertSafeMediaRef(payload.primaryImage, context.baseUrl);
    for (const image of payload.images ?? []) assertSafeMediaRef(image.url, context.baseUrl);

    const product = await getProductDetail(payload.productId, actor);
    const gallery = currentGallery(product);
    const kindOf = (url: string) => classifyProductMediaUrl(url, context.baseUrl).kind;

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
        currentPrimaryKind: product.primaryImage ? kindOf(product.primaryImage) : null,
        proposedPrimaryImage: payload.primaryImage ?? '(kept)',
        proposedPrimaryKind: payload.primaryImage ? kindOf(payload.primaryImage) : null,
        currentGallery: gallery.map((image) => ({ ...image, kind: kindOf(image.url), external: kindOf(image.url) === 'external' })),
        proposedGallery:
          payload.images?.map((image) => ({
            url: image.url,
            alt: image.alt ?? null,
            source: image.source ?? null,
            kind: kindOf(image.url),
            external: kindOf(image.url) === 'external',
          })) ?? '(unchanged)',
      },
      expectedVersion: product.version,
      fingerprint: fingerprintOf(product),
    };
    return proposal;
  },

  async execute(actor, item) {
    const payload = parsePayload(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw conflictError(product, item);
    }

    // Import external images into the media library now (post-approval),
    // through the existing safe URL import. Existing library URLs pass
    // through unchanged. Imports run sequentially and each completed
    // import is recorded on the item (token-fenced) BEFORE the catalogue
    // command runs, so a crash mid-execution can be retried without
    // creating duplicate library assets.
    const context = await getMediaContext();
    const importedInAttempt = new Map<string, string>();
    const resolveUrl = (url: string, filename?: string) =>
      resolveMediaImageForExecution({
        actor,
        context,
        url,
        filename,
        importedInAttempt,
        persistedImports: item.importedAssets,
        recordImportedAsset: item.recordImportedAsset,
      });

    const images: Array<{ url: string; alt: string | null }> = [];
    for (const image of payload.images ?? []) {
      images.push({ url: await resolveUrl(image.url, image.source?.filename), alt: image.alt ?? null });
    }
    const primaryImage =
      payload.primaryImage === undefined
        ? undefined
        : payload.primaryImage === null
          ? null
          : await resolveUrl(payload.primaryImage);

    return updateProductMedia(actor, {
      productId: payload.productId,
      ...(primaryImage !== undefined ? { primaryImage } : {}),
      // The command requires the full gallery list; when the proposal only
      // changed the primary image, re-apply the current gallery unchanged.
      images: payload.images === undefined ? currentGallery(product) : images,
      reason: `Approved agent proposal ${item.reference}`,
    });
  },

  async assertStillCurrent(actor, item) {
    const payload = parsePayload(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw conflictError(product, item);
    }
  },
};
