import { z } from 'zod';
import { optionalPhoneField, optionalText, phoneField } from '@/lib/validation/primitives';

export const customerAddressSchema = z.object({
  /** Null for a row the user just added; the service creates a new address. */
  id: z.string().nullish(),
  label: optionalText(80),
  addressLine: z.string().trim().min(3, 'Enter the address').max(500),
  district: z.string().trim().min(2, 'Enter the district').max(100),
  upazila: optionalText(100),
  postCode: optionalText(20),
  isDefault: z.boolean().default(false),
});

export const customerSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, 'Enter the customer name').max(150),
  primaryPhone: phoneField,
  altPhone: optionalPhoneField,
  email: z.union([z.string().trim().email('Enter a valid email'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  notes: optionalText(1000),
  addresses: z.array(customerAddressSchema).max(10, 'Up to 10 addresses').default([]),
});

export const customerLookupSchema = z.object({
  phone: z.string().trim().min(3, 'Enter at least 3 digits'),
});

export type CustomerInput = z.infer<typeof customerSchema>;
