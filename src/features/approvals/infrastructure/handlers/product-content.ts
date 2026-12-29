import { z } from 'zod';

import { getProductDetail, updateProductContent } from '@/features/catalogue/server';
import { MAX_TITLE_LENGTH } from '@/features/catalogue/domain/constants';
import { optionalText } from '@/lib/validation/primitives';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';

/**
 * `product.update_content` — proposes catalogue content fields only.
 *
 * The schema is strict and mirrors the catalogue content schema's limits:
 * anything outside the allowlisted content fields (price, cost, SKU, stock,
 * status, variants…) is rejected outright. Rich-text document fields are
 * deliberately not proposable by an agent (plain-text fields only).
 * Execution delegates to the existing `updateProductContent` command after
 * re-verifying the version+fingerprint captured at proposal time.
 */

const FIELDS = [
  'title',
  'shortDescription',
  'description',
  'seoTitle',
  'seoDescription',
  'socialTitle',
  'socialDescription',
  'socialImage',
  'specifications',
  'tags',
] as const;

type ContentField = (typeof FIELDS)[number];

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(MAX_TITLE_LENGTH).optional(),
    shortDescription: optionalText(400).optional(),
    description: optionalText(10_000).optional(),
    seoTitle: optionalText(200).optional(),
    seoDescription: optionalText(400).optional(),
    socialTitle: optionalText(200).optional(),
    socialDescription: optionalText(400).optional(),
    socialImage: z.string().trim().max(1000).nullish().transform((v) => (v ? v : null)).optional(),
    specifications: z
      .array(z.object({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(400) }).strict())
      .max(30)
      .optional(),
    tags: z.array(z.object({ label: z.string().trim().min(1).max(60) }).strict()).max(20).optional(),
  })
  .strict();

function relevantValues(product: Awaited<ReturnType<typeof getProductDetail>>): Record<string, unknown> {
  return {
    title: product.title,
    shortDescription: product.shortDescription,
    description: product.description,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
    socialTitle: product.socialTitle,
    socialDescription: product.socialDescription,
    socialImage: product.socialImage,
    specifications: product.specifications.map((s) => ({ label: s.label, value: s.value })),
    tags: product.tags.map((t) => t.label),
  };
}

function fingerprintOf(product: Awaited<ReturnType<typeof getProductDetail>>): string {
  return sha256Hex({ version: product.version, ...relevantValues(product) });
}

function truncate(value: unknown): unknown {
  if (typeof value === 'string' && value.length > 500) {
    return { truncated: true, head: value.slice(0, 500), length: value.length };
  }
  return value;
}

export const productContentHandler: ApprovalHandler = {
  actionType: 'product.update_content',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.content.edit'],

  async validate(actor, rawPayload) {
    const parsed = payloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new ValidationError(
        first ? `Invalid content proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid content proposal.',
      );
    }
    const payload = parsed.data;
    const changedFields = FIELDS.filter((field) => payload[field] !== undefined);
    if (changedFields.length === 0) {
      throw new ValidationError('The content proposal does not change any field.');
    }

    const product = await getProductDetail(payload.productId, actor);
    const current = relevantValues(product);

    const snapshot: Record<string, unknown> = {};
    const changes: { field: ContentField; from: unknown; to: unknown }[] = [];
    for (const field of changedFields) {
      snapshot[field] = current[field] ?? null;
      changes.push({ field, from: truncate(current[field] ?? null), to: truncate(payload[field] ?? null) });
    }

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
        changes,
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
        `Product "${product.title}" changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
      );
    }
    const input: Parameters<typeof updateProductContent>[1] = {
      productId: payload.productId,
      reason: `Approved agent proposal ${item.reference}`,
    };
    for (const field of FIELDS) {
      if (payload[field] !== undefined) {
        (input as Record<string, unknown>)[field] = payload[field];
      }
    }
    return updateProductContent(actor, input);
  },
};
