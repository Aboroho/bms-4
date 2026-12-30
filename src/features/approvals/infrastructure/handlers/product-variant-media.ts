import { z } from 'zod';

import { prisma } from '@/lib/db';
import { updateVariantMedia } from '@/features/catalogue/server';
import { getMediaContext } from '@/features/media/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';
import { assertSafeMediaRef, classifyProductMediaUrl, resolveMediaImageForExecution } from './media-url';
import { buildPreviewChanges } from './shared';

/**
 * `product.update_variant_media` — one EXISTING variant's photo and active
 * state via the existing `updateVariantMedia` command.
 *
 * Variant identity fields are never proposable: the strict schema has no
 * SKU, barcode, price, cost, discount, attribute, or label field, and
 * execution constructs the command input explicitly WITHOUT `sku` (the
 * command would otherwise allow a history-free SKU change — the agent
 * must never use it). The command always writes `imageUrl` (absent clears
 * to inheritance), so execution passes the current/resolved URL explicitly
 * when the proposal only toggles `isActive`.
 *
 * The fingerprint covers this variant's own fields (not the product
 * version), so a batch containing several variants of one product can
 * apply item by item; a change to the SAME variant conflicts. External
 * variant images import at execution exactly like product-gallery images,
 * with the same crash-safe import recording.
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

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
    variantId: z.string().trim().min(1),
    imageUrl: z.string().trim().max(1000).nullish().transform((v) => (v ? v : null)).optional(),
    isActive: z.boolean().optional(),
    source: sourceSchema.optional(),
  })
  .strict()
  .refine((value) => value.imageUrl !== undefined || value.isActive !== undefined, {
    message: 'Propose a variant image and/or active state.',
  });

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid variant-media proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid variant-media proposal.',
    );
  }
  return parsed.data;
}

type VariantRow = {
  id: string;
  productId: string;
  sku: string;
  label: string;
  imageUrl: string | null;
  isActive: boolean;
  version: number;
};

async function loadVariant(productId: string, variantId: string): Promise<VariantRow> {
  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, productId },
    select: { id: true, productId: true, sku: true, label: true, imageUrl: true, isActive: true, version: true },
  });
  if (!variant) {
    throw new ValidationError('Variant not found on this product.');
  }
  return variant;
}

function relevantValues(variant: VariantRow): Record<string, unknown> {
  return { imageUrl: variant.imageUrl, isActive: variant.isActive };
}

function fingerprintOf(variant: VariantRow): string {
  return sha256Hex({ variantId: variant.id, ...relevantValues(variant) });
}

function conflictError(variant: VariantRow, item: { expectedVersion: number | null }): ApprovalConflictError {
  return new ApprovalConflictError(
    `Variant "${variant.sku}" changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${variant.version}).`,
  );
}

export const productVariantMediaHandler: ApprovalHandler = {
  actionType: 'product.update_variant_media',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.media.manage'],

  async validate(actor, rawPayload) {
    void actor;
    const payload = parsePayload(rawPayload);
    const context = await getMediaContext();
    if (payload.imageUrl) assertSafeMediaRef(payload.imageUrl, context.baseUrl);

    const variant = await loadVariant(payload.productId, payload.variantId);
    const product = await prisma.product.findUnique({
      where: { id: payload.productId },
      select: { id: true, title: true, baseSku: true, version: true },
    });
    if (!product) throw new ValidationError('Product not found.');

    const current = relevantValues(variant);
    const changedFields = [
      ...(payload.imageUrl !== undefined ? ['imageUrl'] : []),
      ...(payload.isActive !== undefined ? ['isActive'] : []),
    ];
    const snapshot: Record<string, unknown> = {};
    for (const field of changedFields) snapshot[field] = current[field] ?? null;

    const kindOf = (url: string | null) => (url ? classifyProductMediaUrl(url, context.baseUrl).kind : null);

    const proposal: ValidatedProposal = {
      targetEntityId: payload.productId,
      title: product.title,
      payload: payload as Record<string, unknown>,
      snapshot,
      preview: {
        productId: product.id,
        productTitle: product.title,
        baseSku: product.baseSku,
        productVersion: product.version,
        variant: { id: variant.id, sku: variant.sku, label: variant.label },
        currentImage: { url: variant.imageUrl, kind: kindOf(variant.imageUrl) },
        proposedImage:
          payload.imageUrl === undefined
            ? '(unchanged)'
            : {
                url: payload.imageUrl,
                kind: kindOf(payload.imageUrl),
                source: payload.source ?? null,
              },
        changes: buildPreviewChanges(current, payload as Record<string, unknown>, changedFields, {
          imageUrl: `Variant ${variant.sku} image`,
          isActive: `Variant ${variant.sku} active`,
        }),
      },
      expectedVersion: variant.version,
      fingerprint: fingerprintOf(variant),
    };
    return proposal;
  },

  async execute(actor, item) {
    const payload = parsePayload(item.payload);
    const variant = await loadVariant(payload.productId, payload.variantId);
    if (fingerprintOf(variant) !== item.fingerprint || variant.version !== item.expectedVersion) {
      throw conflictError(variant, item);
    }

    // The command always writes imageUrl (absent would clear it to
    // inheritance), so the current value is passed explicitly unless the
    // proposal changes the image. External images import first (recorded
    // on the item for crash-safe retries). `sku` is NEVER sent.
    let imageUrl = variant.imageUrl;
    if (payload.imageUrl !== undefined) {
      if (payload.imageUrl === null) {
        imageUrl = null;
      } else {
        const context = await getMediaContext();
        imageUrl = await resolveMediaImageForExecution({
          actor,
          context,
          url: payload.imageUrl,
          filename: payload.source?.filename,
          importedInAttempt: new Map<string, string>(),
          persistedImports: item.importedAssets,
          recordImportedAsset: item.recordImportedAsset,
        });
      }
    }

    return updateVariantMedia(actor, {
      productId: payload.productId,
      variantId: payload.variantId,
      imageUrl,
      ...(payload.isActive !== undefined ? { isActive: payload.isActive } : {}),
      reason: `Approved agent proposal ${item.reference}`,
    });
  },

  async assertStillCurrent(_actor, item) {
    const payload = parsePayload(item.payload);
    const variant = await loadVariant(payload.productId, payload.variantId);
    if (fingerprintOf(variant) !== item.fingerprint || variant.version !== item.expectedVersion) {
      throw conflictError(variant, item);
    }
  },
};
