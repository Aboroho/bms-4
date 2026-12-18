import { describe, expect, it } from 'vitest';
import { DISTRICTS } from '@/lib/geo/bd-locations';
import { calculateEcommerceDeliveryCharge, previewEcommerceDistrictDeliveryRates } from '@/features/ecommerce/delivery-policy';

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

  it('previews every Bangladesh district with the same effective rate and its source', () => {
    const preview = previewEcommerceDistrictDeliveryRates(config, '100.00');
    expect(preview).toHaveLength(DISTRICTS.length);
    expect(preview.find((rate) => rate.district === 'Dhaka')).toMatchObject({ deliveryCharge: '70.00', rateSource: 'DISTRICT_RATE' });
    expect(preview.find((rate) => rate.district === 'Rangpur')).toMatchObject({ deliveryCharge: '90.00', rateSource: 'DEFAULT_RATE' });

    const free = previewEcommerceDistrictDeliveryRates(config, '500.00');
    expect(free.find((rate) => rate.district === 'Dhaka')).toMatchObject({ deliveryCharge: '0.00', rateSource: 'FREE_SHIPPING_THRESHOLD' });
  });
});
