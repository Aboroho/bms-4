import { describe, expect, it } from 'vitest';
import { normalizeDeliveryLocation } from '@/features/orders/schemas/orders.schema';
import { customerSchema } from '@/features/customers/schemas/customers.schema';
import { customerAddressSchemaValidated } from '@/features/customers/schemas/customers.schema';

/**
 * The Area/Thana validation contract: a stored Area/Thana (the existing
 * `deliveryUpazila` / `upazila` string props — unchanged) may hold an OFFICIAL
 * upazila/thana of the district OR a curated delivery area. Values that
 * belong to neither are still dropped, and a free-typed value with an unknown
 * district is still preserved as-is — none of the existing rules weaken.
 */
describe('normalizeDeliveryLocation (orders)', () => {
  it('keeps an official upazila of a known district', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Bogura', deliveryUpazila: 'Sherpur' });
    expect(result.deliveryDistrict).toBe('Bogura');
    expect(result.deliveryUpazila).toBe('Sherpur');
  });

  it('keeps a curated metropolitan area that belongs to the district', () => {
    for (const area of ['Uttara', 'Mirpur 10', 'Bashundhara R/A', 'Dhanmondi', 'Agrabad']) {
      const district = area === 'Agrabad' ? 'Chattogram' : 'Dhaka';
      const result = normalizeDeliveryLocation({ deliveryDistrict: district, deliveryUpazila: area });
      expect(result.deliveryDistrict).toBe(district);
      expect(result.deliveryUpazila).toBe(area);
    }
  });

  it('keeps a curated area case-insensitively', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Dhaka', deliveryUpazila: 'mirpur 10' });
    expect(result.deliveryUpazila).toBe('mirpur 10');
  });

  it('still drops a value that is neither an official upazila nor a curated area', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Dhaka', deliveryUpazila: 'Not A Place' });
    expect(result.deliveryUpazila).toBeUndefined();
  });

  it('still drops an official upazila filed under the wrong district', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Khulna', deliveryUpazila: 'Uttara' });
    expect(result.deliveryUpazila).toBeUndefined();
  });

  it('still preserves a free-typed value when the district itself is unknown', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Custom District', deliveryUpazila: 'Free-typed Area' });
    expect(result.deliveryDistrict).toBe('Custom District');
    expect(result.deliveryUpazila).toBe('Free-typed Area');
  });

  it('passes a blank area through as undefined', () => {
    const result = normalizeDeliveryLocation({ deliveryDistrict: 'Dhaka', deliveryUpazila: undefined });
    expect(result.deliveryUpazila).toBeUndefined();
  });
});

describe('customerAddressSchemaValidated (customers)', () => {
  it('keeps a curated area on a saved address', () => {
    const parsed = customerAddressSchemaValidated.safeParse({
      label: 'Home',
      addressLine: 'Sector 4, near the park',
      district: 'Dhaka',
      upazila: 'Uttara Sector 4',
      postCode: '1230',
      isDefault: true,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.upazila).toBe('Uttara Sector 4');
  });

  it('still drops a value that belongs to neither layer', () => {
    const parsed = customerAddressSchemaValidated.safeParse({
      label: 'Home',
      addressLine: 'Somewhere',
      district: 'Dhaka',
      upazila: 'Atlantis',
      postCode: '',
      isDefault: true,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.upazila).toBeUndefined();
  });

  it('still accepts an official upazila', () => {
    const parsed = customerSchema.safeParse({
      name: 'Test Customer',
      primaryPhone: '01712345678',
      addresses: [{ label: 'Home', addressLine: 'Village road', district: 'Bogura', upazila: 'Shibganj', postCode: '', isDefault: true }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.addresses[0]?.upazila).toBe('Shibganj');
  });
});
