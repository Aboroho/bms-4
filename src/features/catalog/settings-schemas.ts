import { z } from "zod";

export const categorySettingSchema = z.object({
  id: z.string().trim().min(1).max(191).optional(),
  name: z.string().trim().min(1, "Category name is required.").max(100),
  parentId: z.string().trim().max(191).default(""),
  description: z.string().trim().max(2000).default(""),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});

export const brandSettingSchema = z.object({
  id: z.string().trim().min(1).max(191).optional(),
  name: z.string().trim().min(1, "Brand name is required.").max(100),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});

export const attributeSettingSchema = z.object({
  id: z.string().trim().min(1).max(191).optional(),
  name: z.string().trim().min(1, "Attribute name is required.").max(100),
  code: z.string().trim().min(1, "Attribute code is required.").max(32).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens and underscores for the code."),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});

export const attributeValueSettingSchema = z.object({
  id: z.string().trim().min(1).max(191).optional(),
  attributeId: z.string().trim().min(1).max(191),
  value: z.string().trim().min(1, "Attribute value is required.").max(100),
  code: z.string().trim().min(1, "Attribute value code is required.").max(32).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens and underscores for the code."),
  sortOrder: z.number().int().min(0).max(100000).default(0),
  status: z.enum(["ACTIVE", "INACTIVE"]).default("ACTIVE"),
});

export type CategorySettingInput = z.infer<typeof categorySettingSchema>;
export type BrandSettingInput = z.infer<typeof brandSettingSchema>;
export type AttributeSettingInput = z.infer<typeof attributeSettingSchema>;
export type AttributeValueSettingInput = z.infer<typeof attributeValueSettingSchema>;
