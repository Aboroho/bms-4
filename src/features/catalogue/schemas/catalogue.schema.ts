import { z } from 'zod';
import { MAX_SKU_LENGTH, MAX_TITLE_LENGTH, MAX_VARIANTS_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { optionalMoney, optionalText, requiredMoney } from '@/lib/validation/primitives';

const skuSchema = z
  .string()
  .trim()
  .min(2, 'SKU must be at least 2 characters')
  .max(MAX_SKU_LENGTH)
  .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dot, dash or underscore only')
  .transform((v) => v.toUpperCase());

export const variantInputSchema = z.object({
  /** Existing variant id when editing, so stock identity can be preserved. */
  id: z.string().nullish(),
  sku: skuSchema,
  /**
   * A cleared label arrives as null, which is accepted and normalised away. The
   * service derives the stored label from the attribute values.
   */
  label: z.string().trim().max(200).nullish(),
  /** attributeId -> attributeValueId */
  attributeValueIds: z.record(z.string(), z.string()).default({}),
  sellingPrice: optionalMoney,
  /** Current unit cost of this variant (policy §6). */
  cost: optionalMoney,
  /** Optional variant-specific photo; the product image is the fallback. */
  imageUrl: z.string().trim().max(1000).nullish(),
  isActive: z.boolean().default(true),
});

/**
 * A per-attribute-value photo (the picture of "Red"). Sent alongside the chosen
 * attribute ids so one form submission carries the axes and their images
 * together — there is no separate "save attributes" step to get out of step with.
 */
export const attributeImageInputSchema = z.object({
  attributeId: z.string().min(1),
  attributeValueId: z.string().min(1),
  /** null clears an attribute photo that was set before. */
  imageUrl: z.string().trim().max(1000).nullable().optional(),
});

export const productBaseSchema = z.object({
  title: z.string().trim().min(2, 'Enter a product title').max(MAX_TITLE_LENGTH),
  /** Optional: left blank, the title is used. Kept as typed when provided. */
  slug: z
    .string()
    .trim()
    .max(180)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single dashes')
    .optional()
    .nullable(),
  baseSku: skuSchema,
  productType: z.enum(['REGULAR', 'VARIANT']),
  categoryId: z.string().min(1, 'Choose a category'),
  brandId: z.string().optional().nullable(),
  description: optionalText(4000),
  sellingPrice: requiredMoney,
  discountPrice: optionalMoney,
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).optional().nullable(),
  isFeatured: z.boolean().default(false),
  primaryImage: z.string().trim().max(1000).optional().nullable(),
  images: z
    .array(
      z.object({
        url: z.string().trim().min(1).max(1000),
        alt: z.string().trim().max(200).nullish(),
      }),
    )
    .max(8)
    .default([]),
  seoTitle: optionalText(200),
  seoDescription: optionalText(400),
});

export const createProductSchema = productBaseSchema
  .extend({
    /** Attribute ids that form the variant axes (VARIANT products only). */
    attributeIds: z.array(z.string()).max(5).default([]),
    /**
     * Photos attached to individual attribute values. Optional so existing
     * callers that only deal in axes and variants keep working unchanged.
     */
    attributeImages: z.array(attributeImageInputSchema).max(500).optional(),
    variants: z.array(variantInputSchema).max(MAX_VARIANTS_PER_PRODUCT, `A product may not have more than ${MAX_VARIANTS_PER_PRODUCT} variants`).default([]),
    idempotencyKey: z.string().min(8).max(120).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.productType === 'VARIANT') {
      if (value.attributeIds.length === 0 && value.variants.length !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['variants'],
          message: 'A variant product without attributes must have exactly one Default variant.',
        });
      }
      if (value.attributeIds.length > 0 && value.variants.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Generate at least one variant.' });
      }
      const skus = value.variants.map((variant) => variant.sku);
      if (new Set(skus).size !== skus.length) {
        ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant SKUs must be unique.' });
      }
      if (skus.includes(value.baseSku)) {
        ctx.addIssue({ code: 'custom', path: ['baseSku'], message: 'Base SKU must differ from variant SKUs.' });
      }
    }
    if (value.productType === 'REGULAR' && value.variants.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Regular products cannot have variants.' });
    }
    if (value.discountPrice !== null && value.discountPrice !== undefined && Number(value.discountPrice) >= Number(value.sellingPrice)) {
      ctx.addIssue({ code: 'custom', path: ['discountPrice'], message: 'Discount price must be lower than the selling price.' });
    }
  });

export const updateProductSchema = productBaseSchema
  .extend({
    productId: z.string().min(1),
    expectedVersion: z.coerce.number().int().min(0),
    variants: z.array(variantInputSchema).max(MAX_VARIANTS_PER_PRODUCT).default([]),
    attributeIds: z.array(z.string()).max(5).default([]),
    attributeImages: z.array(attributeImageInputSchema).max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.discountPrice !== null && value.discountPrice !== undefined && Number(value.discountPrice) >= Number(value.sellingPrice)) {
      ctx.addIssue({ code: 'custom', path: ['discountPrice'], message: 'Discount price must be lower than the selling price.' });
    }
    if (value.productType === 'VARIANT' && value.attributeIds.length > 0 && value.variants.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'A variant product must keep at least one variant.' });
    }
  });

export const archiveProductSchema = z.object({
  productId: z.string().min(1),
  reason: z.string().trim().min(5, 'Provide a reason (5+ characters)').max(500),
});

export const setProductCostSchema = z.object({
  productId: z.string().min(1),
  /** The variant whose current unit cost changes. */
  variantId: z.string().min(1).optional(),
  stockItemId: z.string().optional(),
  cost: optionalMoney,
  reason: z.string().trim().min(5, 'Provide a reason (5+ characters)').max(500),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type VariantInput = z.infer<typeof variantInputSchema>;
