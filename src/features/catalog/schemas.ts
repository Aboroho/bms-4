import Decimal from "decimal.js";
import { z } from "zod";

const optionalMoney = z.string().trim().max(30).default("").refine((value) => value === "" || /^\d{1,10}(?:\.\d{1,2})?$/.test(value), "Enter a valid amount with up to two decimal places.");
const safeUrl = z.string().trim().max(2048).default("").refine((value) => {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:"; } catch { return false; }
}, "Enter a valid HTTP or HTTPS image URL.");

export const productSchema = z.object({
  title: z.string().trim().min(1, "Product title is required.").max(150),
  slug: z.string().trim().max(180).default(""),
  baseSku: z.string().trim().min(1, "Base SKU is required.").max(80).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, underscores or hyphens for the SKU."),
  categoryId: z.string().trim().default(""),
  brandId: z.string().trim().default(""),
  description: z.string().max(5000).default(""),
  sellingPrice: z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Selling price must be a positive amount."),
  discountPrice: optionalMoney,
  currentCost: optionalMoney,
  primaryImageUrl: safeUrl,
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
  version: z.number().int().positive().optional(),
  costReason: z.string().trim().max(500).default(""),
}).superRefine((data, ctx) => {
  if (new Decimal(data.sellingPrice).lte(0)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sellingPrice"], message: "Selling price must be greater than zero." });
  if (data.discountPrice && new Decimal(data.discountPrice).gte(data.sellingPrice)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["discountPrice"], message: "Discount price must be lower than selling price." });
  if (data.currentCost && new Decimal(data.currentCost).isNegative()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["currentCost"], message: "Current cost cannot be negative." });
});

export const variantCostSchema = z.object({
  variantId: z.string().min(1),
  currentCost: optionalMoney,
  mode: z.enum(["INHERIT", "OVERRIDE"]),
  reason: z.string().trim().min(5, "Explain why the current cost is changing.").max(500),
  version: z.number().int().positive(),
});

export type ProductInput = z.infer<typeof productSchema>;
export type VariantCostInput = z.infer<typeof variantCostSchema>;
