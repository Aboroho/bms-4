import Decimal from "decimal.js";
import { z } from "zod";

const MONEY_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/;

function decimalValue(value: string | undefined): Decimal | null {
  if (!value || !MONEY_PATTERN.test(value)) return null;
  try {
    return new Decimal(value);
  } catch {
    return null;
  }
}

const optionalMoney = z.string().trim().max(30).default("").refine(
  (value) => value === "" || MONEY_PATTERN.test(value),
  "Enter a valid amount with up to two decimal places.",
);
const safeUrl = z.string().trim().max(2048).default("").refine((value) => {
  if (!value) return true;
  if (/^\/uploads\/catalog\/[a-f0-9-]+\.(?:jpg|png|webp)$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}, "Use an uploaded catalog image or a valid HTTP or HTTPS image URL.");

export const productVariantSchema = z.object({
  id: z.string().trim().min(1).max(191).optional(),
  sku: z.string().trim().min(1, "Variant SKU is required.").max(30).regex(/^[A-Za-z0-9-]+$/, "Use letters, numbers and hyphens for the SKU."),
  label: z.string().trim().max(240).default(""),
  attributeValueIds: z.array(z.string().trim().min(1).max(191)).max(12).default([]),
  sellingPrice: optionalMoney,
  discountPrice: optionalMoney,
  costMode: z.enum(["INHERIT", "OVERRIDE"]).default("INHERIT"),
  currentCost: optionalMoney,
  imageUrl: safeUrl,
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
}).superRefine((variant, ctx) => {
  const sellingPrice = decimalValue(variant.sellingPrice);
  const discountPrice = decimalValue(variant.discountPrice);
  const currentCost = decimalValue(variant.currentCost);
  if (sellingPrice?.lte(0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sellingPrice"], message: "Variant selling price must be greater than zero." });
  }
  if (discountPrice && sellingPrice && discountPrice.gte(sellingPrice)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["discountPrice"], message: "Variant discount price must be lower than its selling price." });
  }
  if (currentCost?.isNegative()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["currentCost"], message: "Purchase cost cannot be negative." });
  }
  if (variant.costMode === "INHERIT" && variant.currentCost) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["currentCost"], message: "Clear the variant cost or choose Override." });
  }
});

const galleryImageSchema = z.object({
  url: safeUrl,
  alt: z.string().trim().max(255).default(""),
}).refine((image) => Boolean(image.url), { message: "Each gallery image needs a valid HTTP or HTTPS URL.", path: ["url"] });

export const productSchema = z.object({
  title: z.string().trim().min(1, "Product title is required.").max(150),
  slug: z.string().trim().max(180).default(""),
  baseSku: z.string().trim().min(1, "Base SKU is required.").max(30).regex(/^[A-Za-z0-9-]+$/, "Use letters, numbers and hyphens for the SKU."),
  categoryId: z.string().trim().min(1, "Choose an active category.").max(191),
  brandId: z.string().trim().max(191).default(""),
  description: z.string().max(5000).default(""),
  sellingPrice: z.string().trim().regex(MONEY_PATTERN, "Selling price must be a valid amount."),
  discountPrice: optionalMoney,
  currentCost: optionalMoney,
  primaryImageUrl: safeUrl,
  images: z.array(galleryImageSchema).max(12, "A product can have up to 12 gallery images.").default([]),
  seoTitle: z.string().trim().max(70, "SEO title cannot exceed 70 characters.").default(""),
  seoDescription: z.string().trim().max(160, "SEO description cannot exceed 160 characters.").default(""),
  attributeIds: z.array(z.string().trim().min(1).max(191)).max(12, "Choose up to 12 attributes.").default([]),
  variants: z.array(productVariantSchema).max(500, "A product can have at most 500 variants.").default([]),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  version: z.number().int().positive().optional(),
  costReason: z.string().trim().max(500).default(""),
}).superRefine((data, ctx) => {
  const sellingPrice = decimalValue(data.sellingPrice);
  const discountPrice = decimalValue(data.discountPrice);
  const currentCost = decimalValue(data.currentCost);
  if (sellingPrice?.lte(0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sellingPrice"], message: "Selling price must be greater than zero." });
  }
  if (discountPrice && sellingPrice && discountPrice.gte(sellingPrice)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["discountPrice"], message: "Discount price must be lower than selling price." });
  }
  if (currentCost?.isNegative()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["currentCost"], message: "Purchase cost cannot be negative." });
  }
  if (new Set(data.attributeIds).size !== data.attributeIds.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["attributeIds"], message: "Choose each attribute only once." });
  }
  if (data.variants.length && !data.variants.some((variant) => variant.status === "ACTIVE")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "At least one variant must be active." });
  }
  const skus = new Set<string>();
  const combinations = new Set<string>();
  for (const variant of data.variants) {
    const sku = variant.sku.toUpperCase();
    if (skus.has(sku)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: `Variant SKU ${sku} is duplicated.` });
    skus.add(sku);
    const valueIds = [...variant.attributeValueIds].sort().join("|");
    if (combinations.has(valueIds)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Duplicate variant combinations are not allowed." });
    combinations.add(valueIds);
    if (new Set(variant.attributeValueIds).size !== variant.attributeValueIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "A variant cannot repeat an attribute value." });
    }
    if (data.attributeIds.length && variant.attributeValueIds.length !== data.attributeIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Each generated variant must have one value for every selected attribute." });
    }
    if (!data.attributeIds.length && variant.attributeValueIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Default variants cannot have attribute values." });
    }
    if (data.attributeIds.length && variant.sku.toUpperCase() === data.baseSku.toUpperCase()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Attribute-based variants must use a SKU different from the product base SKU." });
    }
    const effectiveSelling = decimalValue(variant.sellingPrice) ?? sellingPrice;
    const effectiveDiscount = decimalValue(variant.discountPrice) ?? discountPrice;
    if (effectiveDiscount && effectiveSelling && effectiveDiscount.gte(effectiveSelling)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Every effective discount price must be lower than its selling price." });
    }
  }
  if (data.variants.length > 0 && !data.attributeIds.length) {
    if (data.variants.length !== 1 || data.variants[0]?.label.trim().toLowerCase() !== "default") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "Products without attributes must have one Default variant." });
    } else if (data.variants[0]?.sku.toUpperCase() !== data.baseSku.toUpperCase()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variants"], message: "The Default variant must use the product base SKU." });
    }
  }
});

export const variantCostSchema = z.object({
  variantId: z.string().trim().min(1).max(191),
  currentCost: optionalMoney,
  mode: z.enum(["INHERIT", "OVERRIDE"]),
  reason: z.string().trim().min(5, "Explain why the purchase cost is changing.").max(500),
  version: z.number().int().positive(),
});

export const variantUpdateSchema = z.object({
  variantId: z.string().trim().min(1).max(191),
  version: z.number().int().positive(),
  sku: z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9-]+$/),
  sellingPrice: optionalMoney,
  discountPrice: optionalMoney,
  status: z.enum(["ACTIVE", "INACTIVE"]),
  imageUrl: safeUrl,
  costMode: z.enum(["INHERIT", "OVERRIDE"]).optional(),
  currentCost: optionalMoney.optional(),
  reason: z.string().trim().max(500).default("Variant details updated."),
});

export type ProductInput = z.infer<typeof productSchema>;
export type ProductVariantInput = z.infer<typeof productVariantSchema>;
export type VariantCostInput = z.infer<typeof variantCostSchema>;
export type VariantUpdateInput = z.infer<typeof variantUpdateSchema>;
