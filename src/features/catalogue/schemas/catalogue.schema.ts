import { z } from 'zod';
import { MAX_IMAGES_PER_PRODUCT, MAX_SKU_LENGTH, MAX_TITLE_LENGTH, MAX_VARIANTS_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { sizeGuideChartSchema, sizeGuideInputSchema } from '@/features/catalogue/domain/size-guide';
import { idSchema, optionalMoney, optionalText, requiredMoney } from '@/lib/validation/primitives';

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
   * Optional pre-existing EAN-13 barcode. Only the import workflow supplies
   * one; the normal create form and browser duplication leave it absent and the
   * server generates a fresh barcode. Validated server-side (13 digits, valid
   * check digit, unused) before it is accepted — see create-product.ts.
   */
  barcode: z
    .string()
    .trim()
    .regex(/^\d{13}$/, 'A barcode must be exactly 13 digits')
    .nullish(),
  /**
   * A cleared label arrives as null, which is accepted and normalised away. The
   * service derives the stored label from the attribute values.
   */
  label: z.string().trim().max(200).nullish(),
  /** attributeId -> attributeValueId */
  attributeValueIds: z.record(z.string(), z.string()).default({}),
  /** Variant selling-price override. Null inherits the product base price. */
  sellingPrice: optionalMoney,
  /** Variant discount override. Null inherits unless `discountDisabled`. */
  discountPrice: optionalMoney.optional(),
  /** Deliberately drop an inherited product discount for this variant. */
  discountDisabled: z.boolean().default(false).optional(),
  /** Variant low-stock override. Null inherits the product threshold. */
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).optional().nullable(),
  /**
   * Initial current unit cost of this sellable item. The full create/edit form
   * may set it; later changes go through the focused cost command. Requires
   * `costs.edit`.
   */
  cost: optionalMoney,
  /** Optional variant-specific photo; the attribute/product image is the fallback. */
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

/** Product-specific ordering of image-capable attributes (lower wins). */
export const attributePriorityInputSchema = z.object({
  attributeId: z.string().min(1),
  imagePriority: z.coerce.number().int().min(0).max(50),
});

export const productSpecificationInputSchema = z.object({
  label: z.string().trim().min(1, 'Give the specification a name').max(80),
  value: z.string().trim().min(1, 'Give the specification a value').max(400),
});

export const productTagInputSchema = z.object({
  label: z.string().trim().min(1).max(60),
});

/**
 * Additional customer-facing product details. Everything is optional so the
 * existing API contract keeps working unchanged; none of these duplicate the
 * inventory, cost, supplier, delivery or variant fields.
 */
const productDetailsShape = {
  /**
   * Structured rich-text document (TipTap JSON) for the long description.
   * Validated and normalized by the rich-content domain module server-side;
   * HTML is never accepted from clients. `null` clears it, `undefined`
   * (absent) leaves the stored value untouched on update.
   */
  descriptionContent: z.unknown().optional(),
  /**
   * Structured rich-text document (TipTap JSON) for the SHORT description.
   * Same validation and sanitization rules as `descriptionContent`, with the
   * existing 400-character plain-text limit. HTML is never accepted from
   * clients. `null` clears it, absent leaves the stored value untouched.
   */
  shortDescriptionContent: z.unknown().optional(),
  /** Actual weight of the product itself, in grams (not a shipping/parcel weight). */
  weightGrams: z.coerce.number().int().min(0).max(1_000_000).optional().nullable(),
  /** Customer-facing dimensions. */
  productLengthMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  productWidthMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  productHeightMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  /** e.g. bag capacity in ml. */
  capacityMl: z.coerce.number().int().min(0).max(1_000_000).optional().nullable(),
  /** e.g. bag strap drop / handle height in mm. */
  strapDropMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  /** Made-in country — distinct from the brand's country and the supplier. */
  countryOfOrigin: optionalText(80).optional(),
  /** Optional warranty duration (months) and details. No tax/policy is implied. */
  warrantyMonths: z.coerce.number().int().min(0).max(600).optional().nullable(),
  warrantyDetails: optionalText(500).optional(),
  /**
   * Product-level size-guide override. `null` removes the override (category
   * guide applies again); absent leaves the stored value untouched.
   */
  sizeGuideOverride: sizeGuideInputSchema.nullable().optional(),
  /**
   * Values for the category's reusable product attributes (e.g. Material,
   * Closure). Validated against the category's definitions server-side;
   * `null` clears a value. Absent leaves stored values untouched on update.
   */
  categoryAttributes: z
    .array(z.object({ categoryAttributeId: z.string().min(1), value: z.string().trim().max(200).nullable() }))
    .max(50)
    .optional(),
};

/**
 * The product's persisted attribute-value selection — the exact generation
 * subset per attribute axis, restored by the edit form and used by variant
 * regeneration. Optional: callers that do not send it keep the previous
 * behaviour (the subset is derived from the submitted variants on create, and
 * stored flags are left untouched on update).
 */
export const attributeSelectionInputSchema = z.object({
  attributeId: z.string().min(1),
  valueIds: z.array(z.string().min(1)).max(100),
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
  /**
   * Short summary for cards and search results (plain text, max 400 chars).
   * When `shortDescriptionContent` is sent, the server derives this plain-text
   * projection from the rich document (an explicitly sent value still wins),
   * so existing API consumers keep receiving plain text.
   */
  shortDescription: optionalText(400).optional(),
  /** Full product description. */
  description: optionalText(10_000),
  sellingPrice: requiredMoney,
  discountPrice: optionalMoney,
  /**
   * Current unit cost of a regular product (its implicit single stock item).
   * Variant products carry the cost per variant instead. Requires `costs.edit`;
   * a caller without it sends null and the stored cost is left untouched.
   */
  baseCost: optionalMoney.optional(),
  /**
   * Optional pre-existing EAN-13 barcode for the product-level stock item
   * (products without variants). Import-only; validated server-side. Absent
   * for ordinary creation and for browser duplication, which always generate a
   * fresh barcode.
   */
  barcode: z
    .string()
    .trim()
    .regex(/^\d{13}$/, 'A barcode must be exactly 13 digits')
    .nullish(),
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).optional().nullable(),
  isFeatured: z.boolean().default(false),
  /**
   * Explicit primary image. `undefined`/absent on update = caller did not
   * touch the primary (the stored one is kept while it remains in the
   * gallery); `null` = explicit removal. The primary is never auto-picked
   * from the gallery. See domain/media.ts.
   */
  primaryImage: z.string().trim().max(1000).optional().nullable(),
  images: z
    .array(
      z.object({
        url: z.string().trim().min(1).max(1000),
        alt: z.string().trim().max(200).nullish(),
      }),
    )
    .max(MAX_IMAGES_PER_PRODUCT, `A product may have at most ${MAX_IMAGES_PER_PRODUCT} gallery images`)
    .default([]),
  seoTitle: optionalText(200).optional(),
  seoDescription: optionalText(400).optional(),
  socialTitle: optionalText(200).optional(),
  socialDescription: optionalText(400).optional(),
  socialImage: z.string().trim().max(1000).optional().nullable(),
  specifications: z.array(productSpecificationInputSchema).max(30).default([]).optional(),
  tags: z.array(productTagInputSchema).max(20).default([]).optional(),
  ...productDetailsShape,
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
    /** Product-specific image priority for image-capable attributes. */
    attributePriorities: z.array(attributePriorityInputSchema).max(10).optional(),
    /** The persisted per-attribute value selection (variant generation subset). */
    attributeSelections: z.array(attributeSelectionInputSchema).max(5).optional(),
    variants: z.array(variantInputSchema).max(MAX_VARIANTS_PER_PRODUCT, `A product may not have more than ${MAX_VARIANTS_PER_PRODUCT} variants`).default([]),
    idempotencyKey: z.string().min(8).max(120).optional(),
    /**
     * Create-time status. Omitted means ACTIVE, exactly as before. Browser
     * duplication and product import pass INACTIVE so the new record starts in
     * the existing inactive state — visible on the Product List only — until
     * someone activates it. Nothing else may set this.
     */
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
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
    attributePriorities: z.array(attributePriorityInputSchema).max(10).optional(),
    attributeSelections: z.array(attributeSelectionInputSchema).max(5).optional(),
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

/**
 * Read an existing product as the source for a browser-side duplication draft.
 *
 * This only names the product to read. It creates nothing: duplication is a
 * browser draft that is written through the ordinary create command when the
 * user submits the form.
 */
export const productDuplicationSourceSchema = z.object({
  productId: idSchema,
});

/**
 * Activate/deactivate a product. Inactive products stay visible ONLY on the
 * Product List; they are excluded from every picker, workflow and the public
 * catalogue. This flips the existing RecordStatus (ACTIVE <-> INACTIVE).
 */
export const setProductActiveSchema = z.object({
  productId: idSchema,
  reason: z.string().trim().max(500).optional(),
});

/**
 * Permanently delete a product. Distinct from archiving, which is reversible.
 *
 * `confirmation` must equal the product's own base SKU, typed by the person in
 * the dialog — a deliberate speed bump on an irreversible action, enforced on
 * the server rather than only in the browser.
 */
export const deleteProductSchema = z.object({
  productId: idSchema,
  confirmation: z.string().trim().min(1, 'Type the product SKU to confirm').max(80),
  reason: z.string().trim().max(500).optional(),
});

/** Read-only: may this product be permanently deleted right now, and why not. */
export const productDeletionCheckSchema = z.object({
  productId: idSchema,
});

/* -------------------------------------------------------------------------- */
/* Focused editors                                                            */
/*                                                                            */
/* A price change, a category change or a threshold change is a different     */
/* operation from "save the whole product". Each has its own schema so the    */
/* server validates only what it is about to change and nothing else can be   */
/* clobbered by an old form payload.                                          */
/* -------------------------------------------------------------------------- */

/** Base (product-level) selling price and discount. */
export const updateProductPricingSchema = z
  .object({
    productId: idSchema,
    expectedVersion: z.coerce.number().int().min(0).optional(),
    sellingPrice: requiredMoney,
    discountPrice: optionalMoney,
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.discountPrice !== null && Number(value.discountPrice) >= Number(value.sellingPrice)) {
      ctx.addIssue({ code: 'custom', path: ['discountPrice'], message: 'Discount price must be lower than the selling price.' });
    }
  });

/** One variant's price override, or the decision to inherit again. */
export const updateVariantPricingSchema = z
  .object({
    productId: idSchema,
    variantId: idSchema,
    /** `null` restores inheritance from the product base price. */
    sellingPrice: optionalMoney,
    discountPrice: optionalMoney,
    /** True removes an inherited discount on purpose. */
    discountDisabled: z.boolean().default(false),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.discountDisabled && value.discountPrice !== null && value.sellingPrice !== null && Number(value.discountPrice) >= Number(value.sellingPrice)) {
      ctx.addIssue({ code: 'custom', path: ['discountPrice'], message: 'Discount price must be lower than the variant selling price.' });
    }
  });

/** Apply the same price/discount/cost to several variants at once. */
export const bulkVariantUpdateSchema = z
  .object({
    productId: idSchema,
    variantIds: z.array(idSchema).min(1, 'Select at least one variant').max(MAX_VARIANTS_PER_PRODUCT),
    /** Omitted keys leave that field untouched; `null` clears an override. */
    sellingPrice: optionalMoney.optional(),
    discountPrice: optionalMoney.optional(),
    discountDisabled: z.boolean().optional(),
    /** Current unit cost for the selected variants (requires `costs.edit`). */
    cost: optionalMoney.optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine(
    (value) =>
      value.sellingPrice !== undefined ||
      value.discountPrice !== undefined ||
      value.discountDisabled !== undefined ||
      value.cost !== undefined,
    { message: 'Choose at least one field to update.', path: ['variantIds'] },
  );

/** Category, brand, featured flag and status-free classification. */
export const updateProductClassificationSchema = z.object({
  productId: idSchema,
  categoryId: z.string().min(1, 'Choose a category').optional(),
  brandId: z.string().nullish(),
  isFeatured: z.boolean().optional(),
  tags: z.array(productTagInputSchema).max(20).optional(),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Stock alert: the product's default low-stock threshold plus per-variant
 * overrides. (Replenishment/shipping facts were removed from the product.)
 */
export const updateProductStockPolicySchema = z.object({
  productId: idSchema,
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).optional().nullable(),
  /** Per-variant overrides keyed by variant id; null restores inheritance. */
  variantThresholds: z
    .array(z.object({ variantId: idSchema, lowStockThreshold: z.coerce.number().int().min(0).max(100000).nullable() }))
    .max(MAX_VARIANTS_PER_PRODUCT)
    .optional(),
  reason: z.string().trim().max(500).optional(),
});

/** Descriptions, SEO/social and specifications. */
export const updateProductContentSchema = z.object({
  productId: idSchema,
  title: z.string().trim().min(2).max(MAX_TITLE_LENGTH).optional(),
  shortDescription: optionalText(400).optional(),
  description: optionalText(10_000).optional(),
  /** Rich editor document; null clears it. HTML is never accepted. */
  descriptionContent: z.unknown().optional(),
  /** Rich editor document for the short description; null clears it. HTML is never accepted. */
  shortDescriptionContent: z.unknown().optional(),
  seoTitle: optionalText(200).optional(),
  seoDescription: optionalText(400).optional(),
  socialTitle: optionalText(200).optional(),
  socialDescription: optionalText(400).optional(),
  socialImage: z.string().trim().max(1000).nullish(),
  /**
   * Additional product details (weight, dimensions, warranty, size-guide
   * override). Same shapes and absent-vs-null semantics as the full product
   * form's details block; applied through the shared details builder so the
   * focused content editor and the full form can never drift apart.
   * Category-scoped attribute values are deliberately NOT part of this
   * schema — they stay on the full-form/category flows only.
   */
  weightGrams: z.coerce.number().int().min(0).max(1_000_000).optional().nullable(),
  productLengthMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  productWidthMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  productHeightMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  capacityMl: z.coerce.number().int().min(0).max(1_000_000).optional().nullable(),
  strapDropMm: z.coerce.number().int().min(0).max(100_000).optional().nullable(),
  countryOfOrigin: optionalText(80).optional(),
  warrantyMonths: z.coerce.number().int().min(0).max(600).optional().nullable(),
  warrantyDetails: optionalText(500).optional(),
  sizeGuideOverride: sizeGuideInputSchema.nullable().optional(),
  specifications: z.array(productSpecificationInputSchema).max(30).optional(),
  tags: z.array(productTagInputSchema).max(20).optional(),
  reason: z.string().trim().max(500).optional(),
});

/** Primary image plus the ordered gallery. */
export const updateProductMediaSchema = z.object({
  productId: idSchema,
  primaryImage: z.string().trim().max(1000).optional().nullable(),
  images: z
    .array(
      z.object({
        url: z.string().trim().min(1).max(1000),
        alt: z.string().trim().max(200).nullish(),
      }),
    )
    .max(12),
  reason: z.string().trim().max(500).optional(),
});

/** Variant-level image and active state. */
export const updateVariantMediaSchema = z.object({
  productId: idSchema,
  variantId: idSchema,
  imageUrl: z.string().trim().max(1000).nullish(),
  isActive: z.boolean().optional(),
  /** Variant SKU, editable only while the stock item has no ledger history. */
  sku: skuSchema.optional(),
  reason: z.string().trim().max(500).optional(),
});

/** Attribute image capability and product-specific priority. */
export const setAttributeImagePrioritySchema = z.object({
  productId: idSchema,
  priorities: z.array(attributePriorityInputSchema).min(1).max(10),
  reason: z.string().trim().max(500).optional(),
});

/** Current unit cost of one sellable item. */
export const setStockItemCostSchema = z.object({
  productId: idSchema,
  /** The stock item whose current unit cost changes. */
  stockItemId: idSchema,
  cost: optionalMoney,
  reason: z.string().trim().min(5, 'Provide a reason (5+ characters)').max(500),
});

/** Kept for older callers that addressed the cost through a variant. */
export const setProductCostSchema = z.object({
  productId: idSchema,
  variantId: z.string().min(1).optional(),
  stockItemId: z.string().optional(),
  cost: optionalMoney,
  reason: z.string().trim().min(5, 'Provide a reason (5+ characters)').max(500),
});

/** Reusable "reason" input for quick actions that change money. */
export const quickEditReasonSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type ProductDuplicationSourceInput = z.infer<typeof productDuplicationSourceSchema>;
export type SetProductActiveInput = z.infer<typeof setProductActiveSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type VariantInput = z.infer<typeof variantInputSchema>;
export type UpdateProductPricingInput = z.infer<typeof updateProductPricingSchema>;
export type UpdateVariantPricingInput = z.infer<typeof updateVariantPricingSchema>;
export type BulkVariantUpdateInput = z.infer<typeof bulkVariantUpdateSchema>;
export type UpdateProductClassificationInput = z.infer<typeof updateProductClassificationSchema>;
export type UpdateProductStockPolicyInput = z.infer<typeof updateProductStockPolicySchema>;
export type UpdateProductContentInput = z.infer<typeof updateProductContentSchema>;
export type UpdateProductMediaInput = z.infer<typeof updateProductMediaSchema>;
export type UpdateVariantMediaInput = z.infer<typeof updateVariantMediaSchema>;
export type SetStockItemCostInput = z.infer<typeof setStockItemCostSchema>;


/* -------------------------------------------------------------------------- */
/* Category-scoped product attributes and size guides                         */
/* -------------------------------------------------------------------------- */

export const upsertCategoryAttributeDefinitionSchema = z
  .object({
    categoryId: z.string().min(1, 'Choose a category'),
    attributeId: z.string().min(1).optional().nullable(),
    name: z.string().trim().min(1, 'Give the attribute a name').max(100),
    inputType: z.enum(['TEXT', 'SELECT']).default('TEXT'),
    isFilterable: z.boolean().default(true),
    options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.inputType === 'SELECT' && (value.options ?? []).length === 0) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'A select attribute needs at least one option.' });
    }
  });

export const setCategoryAttributeActiveSchema = z.object({
  attributeId: z.string().min(1),
  isActive: z.boolean(),
});

export const deleteCategoryAttributeDefinitionSchema = z.object({
  attributeId: z.string().min(1),
});

export const upsertCategorySizeGuideSchema = z.object({
  categoryId: z.string().min(1, 'Choose a category'),
  title: z.string().trim().max(150).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  chart: sizeGuideChartSchema,
});

export const deleteCategorySizeGuideSchema = z.object({
  categoryId: z.string().min(1),
});
