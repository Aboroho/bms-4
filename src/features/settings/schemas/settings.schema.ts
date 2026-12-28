import { z } from 'zod';

const slugify = (value: string) =>
  value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160);

/**
 * A configured branding image: empty, an app-relative uploaded image
 * (`/api/uploads/…`, the only relative form the app serves), or an absolute
 * http(s) URL. Everything else — `javascript:`, `data:`, protocol-relative
 * or arbitrary relative paths — is rejected so a saved value can never
 * smuggle an unsafe scheme into an `<img src>` or a redirect.
 */
export const brandingImageUrlSchema = z
  .string()
  .trim()
  .max(1000)
  .refine(
    (value) => {
      if (!value) return true;
      if (value.startsWith('/api/uploads/') || value.startsWith('/media/')) {
        return !value.includes('..') && !value.includes('\\');
      }
      try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Upload an image or enter an http(s) image URL' },
  )
  .default('');

export const generalSettingsSchema = z.object({
  businessName: z.string().trim().min(2, 'Enter the business name').max(100),
  address: z.string().trim().max(300).default(''),
  phone: z.string().trim().max(30).default(''),
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]).default(''),
  logoUrl: brandingImageUrlSchema,
  dashboardIconUrl: brandingImageUrlSchema,
  dashboardSubtitle: z.string().trim().max(60).default(''),
  dateFormat: z.enum(['DD MMM YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD']),
  timeFormat: z.enum(['12h', '24h']),
  numberFormat: z.enum(['en-IN', 'en-US']),
  lowStockThreshold: z.coerce.number().int().min(0).max(10000),
  orderAttentionHours: z.coerce.number().int().min(1).max(720),
  defaultDeliveryCharge: z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value.toFixed(2) : value.trim() || '0'))
    .refine((value) => /^\d+(\.\d{1,2})?$/.test(value), { message: 'Enter a valid amount' }),
});

export type GeneralSettingsInput = z.infer<typeof generalSettingsSchema>;

export const categorySchema = z.object({
  name: z.string().trim().min(2, 'Enter a category name').max(150),
  parentId: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((value) => (value ? value : null)),
  isActive: z.boolean().default(true),
});

export const brandSchema = z.object({
  name: z.string().trim().min(1, 'Enter a brand name').max(150),
});

export const attributeSchema = z.object({
  name: z.string().trim().min(1, 'Enter an attribute name').max(100),
  values: z.array(z.string().trim().min(1).max(100)).max(50, 'Too many values').default([]),
});

export const attributeValueSchema = z.object({
  attributeId: z.string().min(1),
  value: z.string().trim().min(1, 'Enter a value').max(100),
});

/** Rename one attribute value in place (unique within its attribute). */
export const renameAttributeValueSchema = z.object({
  id: z.string().min(1),
  value: z.string().trim().min(1, 'Enter a value').max(100),
});

export const toggleActiveSchema = z.object({
  id: z.string().min(1),
  isActive: z.boolean(),
});

/** Rename a category, brand or attribute in place (the slug is regenerated). */
export const renameTaxonomySchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, 'Enter a name').max(150),
});

/** Move a category under another parent (or to the top level). Cycles rejected. */
export const categoryParentSchema = z.object({
  id: z.string().min(1),
  parentId: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((value) => (value ? value : null)),
});

/** Permanent delete. Only allowed when nothing refers to the record. */
export const deleteTaxonomySchema = z.object({
  id: z.string().min(1),
  /** Typed confirmation of what is being deleted, so it cannot be a stray click. */
  confirmName: z.string().trim().min(1, 'Type the name to confirm'),
});

export const attributeImageSupportSchema = z.object({
  id: z.string().min(1),
  supportsImages: z.boolean(),
});

export { slugify };
