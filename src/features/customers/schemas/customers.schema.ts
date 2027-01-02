import { z } from 'zod';
import { optionalPhoneField, optionalText, phoneField } from '@/lib/validation/primitives';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { locationBelongsTo } from '@/lib/geo/bd-areas';

export const customerAddressSchema = z.object({
  /** Null for a row the user just added; the service creates a new address. */
  id: z.string().nullish(),
  label: optionalText(80),
  addressLine: z.string().trim().min(3, 'Enter the address').max(500),
  district: z.string().trim().min(2, 'Choose the district').max(100),
  upazila: optionalText(100),
  postCode: optionalText(20),
  isDefault: z.boolean().default(false),
});

export const customerAddressSchemaValidated = customerAddressSchema.transform((address) => {
  const district = canonicalDistrict(address.district);
  return {
    ...address,
    district,
    // A stored upazila must belong to the district it is filed under, or the
    // delivery sheet sends the parcel to the wrong thana.
    upazila: address.upazila && isKnownDistrict(district) && !upazilaBelongs(district, address.upazila) ? undefined : address.upazila,
  };
});

function upazilaBelongs(district: string, upazila: string) {
  // Official upazilas AND curated delivery areas both belong (see bd-areas).
  return locationBelongsTo(district, upazila);
}

export const customerSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, 'Enter the customer name').max(150),
  primaryPhone: phoneField,
  altPhone: optionalPhoneField,
  email: z.union([z.string().trim().email('Enter a valid email'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
  notes: optionalText(1000),
  addresses: z.array(customerAddressSchemaValidated).max(10, 'Up to 10 addresses').default([]),
});

export const customerLookupSchema = z.object({
  phone: z.string().trim().min(3, 'Enter at least 3 digits'),
});

/**
 * Free-text customer search for order entry: a phone fragment, a name, or the
 * customer code all work, because staff identify people differently (a phone
 * number from Messenger, a name from a phone call).
 */
export const customerSearchSchema = z.object({
  query: z.string().trim().min(2, 'Type at least 2 characters').max(80),
});

export type CustomerInput = z.infer<typeof customerSchema>;
