import { describe, expect, it } from 'vitest';
import { DISTRICTS } from '@/lib/geo/bd-locations';
import {
  calculateStoreDeliveryCharge,
  conflictingDistrictAssignments,
  DeliveryConfigurationError,
  matchingStoreDeliveryGroup,
  normalizeStoreDeliveryConfig,
  previewStoreDeliveryRates,
  storeDistrictKey,
  type StoreDeliveryConfig,
} from '@/features/store-delivery/shared';

const config = (overrides: Partial<StoreDeliveryConfig> = {}): StoreDeliveryConfig => ({
  storeId: 'store-1',
  storeName: 'Main Showroom',
  isActive: true,
  defaultDeliveryCharge: '100.00',
  groups: [
    { id: 'g-1', name: 'Dhaka metro', priority: 100, deliveryCharge: '60.00', districts: ['Dhaka', 'Gazipur'] },
    { id: 'g-2', name: 'Outer Dhaka', priority: 50, deliveryCharge: '90.00', districts: ['Narayanganj'] },
  ],
  ...overrides,
});

describe('Store delivery-charge policy', () => {
  it('uses the highest-priority group that owns the district', () => {
    const quote = calculateStoreDeliveryCharge(config(), 'Dhaka');
    expect(quote).toMatchObject({ deliveryCharge: '60.00', source: 'GROUP', groupName: 'Dhaka metro', groupPriority: 100, district: 'Dhaka' });
  });

  it('falls back to the store default when no group covers the district', () => {
    expect(calculateStoreDeliveryCharge(config(), 'Rangpur')).toMatchObject({ deliveryCharge: '100.00', source: 'DEFAULT', groupId: null });
    expect(calculateStoreDeliveryCharge(config(), null)).toMatchObject({ deliveryCharge: '100.00', source: 'DEFAULT', district: null });
  });

  it('matches districts regardless of case or spelling variants', () => {
    const quote = calculateStoreDeliveryCharge(config(), '  dhaka ');
    expect(quote).toMatchObject({ deliveryCharge: '60.00', district: 'Dhaka' });
    expect(calculateStoreDeliveryCharge({
      ...config(),
      groups: [{ id: 'g', name: 'Chattogram', priority: 10, deliveryCharge: '120.00', districts: ['Chittagong'] }],
    }, 'Chattogram')).toMatchObject({ deliveryCharge: '120.00', district: 'Chattogram' });
    expect(storeDistrictKey('Chittagong')).toBe('chattogram');
  });

  it('resolves a shared district deterministically (priority, then name, then id)', () => {
    const shared = config({
      groups: [
        { id: 'g-b', name: 'Beta', priority: 70, deliveryCharge: '61.00', districts: ['Dhaka'] },
        { id: 'g-a', name: 'Alpha', priority: 70, deliveryCharge: '62.00', districts: ['Dhaka'] },
        { id: 'g-c', name: 'Gamma', priority: 90, deliveryCharge: '63.00', districts: ['Dhaka'] },
      ],
    });
    const first = matchingStoreDeliveryGroup(shared, 'Dhaka');
    const second = matchingStoreDeliveryGroup(shared, 'Dhaka');
    expect(first?.id).toBe('g-c');
    expect(second?.id).toBe(first?.id);
    expect(calculateStoreDeliveryCharge(shared, 'Dhaka').deliveryCharge).toBe('63.00');

    const tied = config({
      groups: [
        { id: 'g-2', name: 'Same', priority: 5, deliveryCharge: '10.00', districts: ['Dhaka'] },
        { id: 'g-1', name: 'Same', priority: 5, deliveryCharge: '11.00', districts: ['Dhaka'] },
      ],
    });
    expect(calculateStoreDeliveryCharge(tied, 'Dhaka').groupId).toBe('g-1');
  });

  it('reports districts another group already owns', () => {
    const conflicts = conflictingDistrictAssignments(config().groups, ['dhaka', 'Sylhet']);
    expect(conflicts).toEqual([{ district: 'Dhaka', groupId: 'g-1', groupName: 'Dhaka metro' }]);
    expect(conflictingDistrictAssignments(config().groups, ['Dhaka'], 'g-1')).toEqual([]);
  });

  it('refuses invalid amounts instead of silently charging zero', () => {
    expect(() => normalizeStoreDeliveryConfig(config({ defaultDeliveryCharge: '-1' }))).toThrow(DeliveryConfigurationError);
    expect(() => normalizeStoreDeliveryConfig(config({ defaultDeliveryCharge: 'abc' }))).toThrow(DeliveryConfigurationError);
    expect(() => normalizeStoreDeliveryConfig(config({
      groups: [{ id: 'g', name: 'Bad', priority: 10, deliveryCharge: '999999999.00', districts: ['Dhaka'] }],
    }))).toThrow(DeliveryConfigurationError);
    try {
      normalizeStoreDeliveryConfig(config({ defaultDeliveryCharge: '-1' }));
    } catch (error) {
      expect((error as DeliveryConfigurationError).code).toBe('DELIVERY_CONFIGURATION');
      expect((error as DeliveryConfigurationError).details).toMatchObject({ reason: 'INVALID_CONFIGURATION' });
    }
  });

  it('refuses to quote for an inactive or unidentified store', () => {
    expect(() => calculateStoreDeliveryCharge(config({ isActive: false }), 'Dhaka')).toThrow(/not active/i);
    expect(() => normalizeStoreDeliveryConfig(config({ storeId: '' }))).toThrow(DeliveryConfigurationError);
  });

  it('drops unusable groups rather than guessing at their priority', () => {
    const normalized = normalizeStoreDeliveryConfig(config({
      groups: [
        { id: 'g-ok', name: 'Ok', priority: 10, deliveryCharge: '50.00', districts: ['Dhaka'] },
        { id: 'g-bad', name: 'Bad', priority: Number.NaN, deliveryCharge: '50.00', districts: ['Dhaka'] },
      ],
    }));
    expect(normalized.groups.map((group) => group.id)).toEqual(['g-ok']);
  });

  it('previews every district through the same calculator', () => {
    const rates = previewStoreDeliveryRates(config());
    expect(rates).toHaveLength(DISTRICTS.length);
    expect(rates.find((rate) => rate.district === 'Dhaka')).toMatchObject({ deliveryCharge: '60.00', source: 'GROUP', groupName: 'Dhaka metro' });
    expect(rates.find((rate) => rate.district === 'Rangpur')).toMatchObject({ deliveryCharge: '100.00', source: 'DEFAULT', groupName: null });
  });
});
