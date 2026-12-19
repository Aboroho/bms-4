import { z } from 'zod';
import { optionalPhoneField, optionalText, phoneField } from '@/lib/validation/primitives';

/**
 * A supplier is a standing record. Purchases keep their own snapshot of the
 * supplier name and contact details, so editing a supplier later never rewrites
 * the history of a purchase (spec 5.6).
 */
export const supplierSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, 'Enter a supplier name').max(200),
  contactPerson: optionalText(200),
  phone: optionalPhoneField,
  email: z
    .union([z.string().trim().email('Enter a valid email'), z.literal('')])
    .nullish()
    .transform((value) => (value ? value : null)),
  address: optionalText(500),
  note: optionalText(1000),
  isActive: z.boolean().default(true),
});

export type SupplierInput = z.infer<typeof supplierSchema>;

export const supplierToggleSchema = z.object({
  id: z.string().min(1),
  isActive: z.boolean(),
});

export const supplierDeleteSchema = z.object({
  id: z.string().min(1),
});

/** Phone is optional on a supplier, but must be valid when one is given. */
export const supplierPhoneField = phoneField;
