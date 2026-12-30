import { z } from 'zod';

import { getProductDetail, updateProductContent } from '@/features/catalogue/server';
import { MAX_TITLE_LENGTH } from '@/features/catalogue/domain/constants';
import { sizeGuideInputSchema } from '@/features/catalogue/domain/size-guide';
import { optionalText } from '@/lib/validation/primitives';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';
import { buildPreviewChanges } from './shared';

/**
 * `product.update_content` — proposes editable product catalogue content
 * and additional-details fields through the existing `updateProductContent`
 * command.
 *
 * The schema is strict: it mirrors the catalogue content schema exactly
 * (limits included) and rejects anything outside the permitted field set
 * (price, cost, SKU, barcode, attributes, category, stock quantities,
 * slug, product type, variant structure…). Rich-text document fields are
 * deliberately not proposable here (plain-text fields only); the catalogue
 * command's rich handling remains available to the normal editor flows.
 *
 * Previews store complete current/proposed values — never truncated
 * copies — with an added/changed/cleared/unchanged classification per
 * field. Execution re-verifies the version+fingerprint captured at
 * proposal time and constructs the command input explicitly from the
 * validated payload (allowlisted fields only, never a spread).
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
  'weightGrams',
  'productLengthMm',
  'productWidthMm',
  'productHeightMm',
  'capacityMl',
  'strapDropMm',
  'countryOfOrigin',
  'warrantyMonths',
  'warrantyDetails',
  'sizeGuideOverride',
] as const;

type ContentField = (typeof FIELDS)[number];

const FIELD_LABELS: Partial<Record<ContentField, string>> = {
  title: 'Title',
  shortDescription: 'Short description',
  description: 'Description',
  seoTitle: 'SEO title',
  seoDescription: 'SEO description',
  socialTitle: 'Social title',
  socialDescription: 'Social description',
  socialImage: 'Social image',
  specifications: 'Specifications',
  tags: 'Tags',
  weightGrams: 'Weight (g)',
  productLengthMm: 'Length (mm)',
  productWidthMm: 'Width (mm)',
  productHeightMm: 'Height (mm)',
  capacityMl: 'Capacity (ml)',
  strapDropMm: 'Strap drop (mm)',
  countryOfOrigin: 'Country of origin',
  warrantyMonths: 'Warranty (months)',
  warrantyDetails: 'Warranty details',
  sizeGuideOverride: 'Size guide override',
};

const intField = (max: number) => z.number().int().min(0).max(max).nullable().optional();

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
    weightGrams: intField(1_000_000),
    productLengthMm: intField(100_000),
    productWidthMm: intField(100_000),
    productHeightMm: intField(100_000),
    capacityMl: intField(1_000_000),
    strapDropMm: intField(100_000),
    countryOfOrigin: optionalText(80).optional(),
    warrantyMonths: intField(600),
    warrantyDetails: optionalText(500).optional(),
    sizeGuideOverride: sizeGuideInputSchema.nullable().optional(),
  })
  .strict();

type ProductDetail = Awaited<ReturnType<typeof getProductDetail>>;

function relevantValues(product: ProductDetail): Record<string, unknown> {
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
    weightGrams: product.weightGrams,
    productLengthMm: product.productLengthMm,
    productWidthMm: product.productWidthMm,
    productHeightMm: product.productHeightMm,
    capacityMl: product.capacityMl,
    strapDropMm: product.strapDropMm,
    countryOfOrigin: product.countryOfOrigin,
    warrantyMonths: product.warrantyMonths,
    warrantyDetails: product.warrantyDetails,
    sizeGuideOverride: product.sizeGuideOverride,
  };
}

function fingerprintOf(product: ProductDetail): string {
  return sha256Hex({ version: product.version, ...relevantValues(product) });
}

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid content proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid content proposal.',
    );
  }
  return parsed.data;
}

export const productContentHandler: ApprovalHandler = {
  actionType: 'product.update_content',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.content.edit'],

  async validate(actor, rawPayload) {
    const payload = parsePayload(rawPayload);
    const changedFields = FIELDS.filter((field) => payload[field] !== undefined);
    if (changedFields.length === 0) {
      throw new ValidationError('The content proposal does not change any field.');
    }

    const product = await getProductDetail(payload.productId, actor);
    const current = relevantValues(product);

    const snapshot: Record<string, unknown> = {};
    for (const field of changedFields) {
      snapshot[field] = current[field] ?? null;
    }

    // Preview/snapshot speak in stored shapes: tags are label strings.
    const proposedForPreview: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
    if (payload.tags !== undefined) proposedForPreview.tags = payload.tags.map((tag) => tag.label);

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
        changes: buildPreviewChanges(
          current,
          proposedForPreview,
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
      throw new ApprovalConflictError(
        `Product "${product.title}" changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
      );
    }
    // Explicit safe command input: only allowlisted fields actually present
    // in the validated payload are copied across — never a spread.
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

  async assertStillCurrent(actor, item) {
    const payload = parsePayload(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw new ApprovalConflictError(
        `Product "${product.title}" changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
      );
    }
  },
};
