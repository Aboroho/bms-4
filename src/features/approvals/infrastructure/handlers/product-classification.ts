import { z } from 'zod';

import { prisma } from '@/lib/db';
import { getProductDetail, updateProductClassification } from '@/features/catalogue/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';
import { buildPreviewChanges } from './shared';

/**
 * `product.update_classification` — brand assignment and featured flag via
 * the existing `updateProductClassification` command.
 *
 * Category assignment is FORBIDDEN for agent proposals even though the
 * underlying command supports it: the payload schema is strict and has no
 * category field, and execution constructs the command input explicitly
 * with only `brandId` / `isFeatured` (never `categoryId`, never a spread).
 */

const FIELDS = ['brandId', 'isFeatured'] as const;

const FIELD_LABELS: Record<string, string> = {
  brandId: 'Brand',
  isFeatured: 'Featured',
};

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
    /** Brand id to assign; null clears the brand. */
    brandId: z.string().trim().min(1).max(191).nullish().optional(),
    isFeatured: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.brandId !== undefined || value.isFeatured !== undefined, {
    message: 'Propose a brand assignment and/or the featured flag.',
  });

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid classification proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid classification proposal.',
    );
  }
  return parsed.data;
}

type ProductDetail = Awaited<ReturnType<typeof getProductDetail>>;

function relevantValues(product: ProductDetail): Record<string, unknown> {
  return { brandId: product.brand?.id ?? null, isFeatured: product.isFeatured };
}

function fingerprintOf(product: ProductDetail): string {
  return sha256Hex({ version: product.version, ...relevantValues(product) });
}

function conflictError(product: ProductDetail, item: { expectedVersion: number | null }): ApprovalConflictError {
  return new ApprovalConflictError(
    `Product "${product.title}" classification changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
  );
}

export const productClassificationHandler: ApprovalHandler = {
  actionType: 'product.update_classification',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.content.edit'],

  async validate(actor, rawPayload) {
    const payload = parsePayload(rawPayload);
    let proposedBrandName: string | null | undefined;
    if (payload.brandId) {
      const brand = await prisma.brand.findUnique({ where: { id: payload.brandId }, select: { id: true, name: true } });
      if (!brand) throw new ValidationError('Brand not found.', { brandId: ['Brand not found'] });
      proposedBrandName = brand.name;
    } else if (payload.brandId === null) {
      proposedBrandName = null;
    }

    const product = await getProductDetail(payload.productId, actor);
    const current = relevantValues(product);
    const changedFields = FIELDS.filter((field) => payload[field] !== undefined);

    const snapshot: Record<string, unknown> = {};
    for (const field of changedFields) snapshot[field] = current[field] ?? null;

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
        // Brand shows NAMES in the preview (ids stay in snapshot/fingerprint).
        changes: buildPreviewChanges(
          { brandId: product.brand?.name ?? null, isFeatured: current.isFeatured },
          {
            brandId: proposedBrandName,
            isFeatured: payload.isFeatured,
          },
          changedFields,
          FIELD_LABELS,
        ),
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
    // Explicit safe input: brand/featured only — category is never sent.
    return updateProductClassification(actor, {
      productId: payload.productId,
      ...(payload.brandId !== undefined ? { brandId: payload.brandId } : {}),
      ...(payload.isFeatured !== undefined ? { isFeatured: payload.isFeatured } : {}),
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
