import { describe, expect, it } from 'vitest';
import { DISTRICTS } from '@/lib/geo/bd-locations';
import { calculateEcommerceDeliveryCharge, previewEcommerceDistrictDeliveryRates } from '@/features/ecommerce/domain/policies/delivery.policy';

const config = {
  defaultDeliveryCharge: '100.00',
  freeShippingThreshold: '500.00',
  shippingRules: {
    defaultCharge: '90.00',
    districtCharges: { Dhaka: '70.00', Chattogram: '120.00' },
    freeShippingThreshold: '500.00',
  },
};

describe('Ecommerce district delivery policy', () => {
  it('uses canonical district rates and falls back to the configured default', () => {
    expect(calculateEcommerceDeliveryCharge(config, '100.00', 'dhaka')).toBe('70.00');
    expect(calculateEcommerceDeliveryCharge(config, '100.00', 'Chattogram')).toBe('120.00');
    expect(calculateEcommerceDeliveryCharge(config, '100.00', 'Rangpur')).toBe('90.00');
  });

  it('applies the free-shipping threshold at the exact decimal boundary', () => {
    expect(calculateEcommerceDeliveryCharge(config, '499.99', 'Dhaka')).toBe('70.00');
    expect(calculateEcommerceDeliveryCharge(config, '500.00', 'Dhaka')).toBe('0.00');
  });

  it('uses the highest-priority matching template and falls back directly to default when none match', () => {
    const templateConfig = {
      ...config,
      shippingRules: {
        defaultCharge: '95.00',
        districtCharges: { Dhaka: '40.00', Chattogram: '30.00' },
        deliveryChargeTemplates: [
          { name: 'Dhaka district', priority: 10, districts: ['Dhaka'], deliveryCharge: '70.00' },
          { name: 'Metro zone', priority: 100, districts: ['Dhaka', 'Gazipur'], deliveryCharge: '55.00' },
        ],
        freeShippingThreshold: null,
      },
    };
    expect(calculateEcommerceDeliveryCharge(templateConfig, '100.00', 'Dhaka')).toBe('55.00');
    expect(calculateEcommerceDeliveryCharge(templateConfig, '100.00', 'Gazipur')).toBe('55.00');
    // Configured templates are authoritative: an unmatched district uses default, not the legacy map.
    expect(calculateEcommerceDeliveryCharge(templateConfig, '100.00', 'Chattogram')).toBe('95.00');
    expect(calculateEcommerceDeliveryCharge(templateConfig, '100.00', 'Rangpur')).toBe('95.00');

    const preview = previewEcommerceDistrictDeliveryRates(templateConfig, '100.00');
    expect(preview.find((rate) => rate.district === 'Dhaka')).toMatchObject({
      deliveryCharge: '55.00', rateSource: 'TEMPLATE_RATE', templateName: 'Metro zone', templatePriority: 100,
    });
    expect(preview.find((rate) => rate.district === 'Chattogram')).toMatchObject({ deliveryCharge: '95.00', rateSource: 'DEFAULT_RATE' });
  });

  it('previews every Bangladesh district with the same effective rate and its source', () => {
    const preview = previewEcommerceDistrictDeliveryRates(config, '100.00');
    expect(preview).toHaveLength(DISTRICTS.length);
    expect(preview.find((rate) => rate.district === 'Dhaka')).toMatchObject({ deliveryCharge: '70.00', rateSource: 'DISTRICT_RATE' });
    expect(preview.find((rate) => rate.district === 'Rangpur')).toMatchObject({ deliveryCharge: '90.00', rateSource: 'DEFAULT_RATE' });

    const free = previewEcommerceDistrictDeliveryRates(config, '500.00');
    expect(free.find((rate) => rate.district === 'Dhaka')).toMatchObject({ deliveryCharge: '0.00', rateSource: 'FREE_SHIPPING_THRESHOLD' });
  });
});
