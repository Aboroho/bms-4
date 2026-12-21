import { describe, expect, it } from 'vitest';
import {
  createStoreDeliveryGroupSchema,
  deliveryDistrictField,
  updateStoreDeliveryDefaultSchema,
  updateStoreDeliveryGroupSchema,
  previewStoreDeliveryRatesSchema,
  moveStoreDeliveryGroupSchema,
} from '@/features/store-delivery/shared';

const group = {
  storeId: 'store-1',
  name: 'Coastal',
  priority: 50,
  deliveryCharge: '120.00',
  districts: ['Chittagong', 'Cox Bazar'],
};

describe('Store delivery-charge schemas', () => {
  it('accepts a non-negative default charge and rejects negative, blank or out-of-range amounts', () => {
    expect(updateStoreDeliveryDefaultSchema.parse({ storeId: 'store-1', defaultDeliveryCharge: '80.00' }).defaultDeliveryCharge).toBe('80.00');
    expect(() => updateStoreDeliveryDefaultSchema.parse({ storeId: 'store-1', defaultDeliveryCharge: '-1' })).toThrow();
    expect(() => updateStoreDeliveryDefaultSchema.parse({ storeId: 'store-1', defaultDeliveryCharge: '' })).toThrow();
    expect(() => updateStoreDeliveryDefaultSchema.parse({ storeId: 'store-1', defaultDeliveryCharge: '1000000.00' })).toThrow();
  });

  it('canonicalises known districts and rejects unknown ones', () => {
    expect(deliveryDistrictField.parse('chittagong')).toBe('Chattogram');
    expect(deliveryDistrictField.parse("cox's bazar")).toBe("Cox's Bazar");
    expect(() => deliveryDistrictField.parse('Atlantis')).toThrow(/valid Bangladesh district/i);
  });

  it('requires at least one distinct district and keeps the canonical spelling', () => {
    const parsed = createStoreDeliveryGroupSchema.parse(group);
    expect(parsed.districts).toEqual(['Chattogram', "Cox's Bazar"]);
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, districts: [] })).toThrow(/at least one district/i);
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, districts: ['Chittagong', 'Chattogram'] })).toThrow(/only once/i);
  });

  it('bounds the priority to the supported range', () => {
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, priority: 0 })).toThrow(/at least/i);
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, priority: 10001 })).toThrow(/at most/i);
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, priority: 12.5 })).toThrow();
  });

  it('rejects unknown keys so typos cannot silently drop a field', () => {
    expect(() => createStoreDeliveryGroupSchema.parse({ ...group, freeShipping: '0.00' })).toThrow();
    const editable = { name: group.name, priority: group.priority, deliveryCharge: group.deliveryCharge, districts: group.districts };
    expect(() => updateStoreDeliveryGroupSchema.parse({ ...editable, groupId: 'g-1' })).not.toThrow();
    expect(() => updateStoreDeliveryGroupSchema.parse({ ...group, groupId: 'g-1' })).toThrow(/Unrecognized key/i);
  });

  it('validates the small action inputs', () => {
    expect(previewStoreDeliveryRatesSchema.parse({ storeId: 'store-1' })).toEqual({ storeId: 'store-1' });
    expect(moveStoreDeliveryGroupSchema.parse({ groupId: 'g-1', direction: 'up' })).toEqual({ groupId: 'g-1', direction: 'up' });
    expect(() => moveStoreDeliveryGroupSchema.parse({ groupId: 'g-1', direction: 'sideways' })).toThrow();
  });
});
