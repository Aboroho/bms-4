import { describe, expect, it } from 'vitest';
import {
  createEcommerceSiteSchema,
  ecommerceCartQuoteSchema,
  ecommercePlaceOrderSchema,
  ecommerceRegisterSchema,
  ecommerceProfilePatchSchema,
  ecommerceInventoryQuerySchema,
  shippingRulesSchema,
  updateEcommerceSiteSchema,
} from '@/features/ecommerce/schemas/ecommerce.schema';

describe('Ecommerce request schemas', () => {
  it('validates site identity and requires an HTTPS public URL', () => {
    expect(createEcommerceSiteSchema.parse({ name: 'Web shop', slug: 'web-shop', publicBaseUrl: 'https://shop.example.com' })).toMatchObject({ slug: 'web-shop' });
    expect(() => createEcommerceSiteSchema.parse({ name: 'Web shop', slug: 'Web Shop', publicBaseUrl: 'http://shop.example.com' })).toThrow();
    expect(() => createEcommerceSiteSchema.parse({ name: 'Web shop', slug: 'web-shop', publicBaseUrl: 'https://user:secret@shop.example.com' })).toThrow();
    expect(() => createEcommerceSiteSchema.parse({ name: 'Web shop', slug: 'web-shop', publicBaseUrl: 'https://shop.example.com/?token=secret' })).toThrow();
  });

  it('accepts cart lines but rejects duplicate stock items and non-positive quantities', () => {
    expect(ecommerceCartQuoteSchema.parse({ items: [{ stockItemId: 'stock-1', quantity: 2 }] })).toMatchObject({ items: [{ quantity: 2 }] });
    expect(() => ecommerceCartQuoteSchema.parse({ items: [{ stockItemId: 'stock-1', quantity: 1 }, { stockItemId: 'stock-1', quantity: 2 }] })).toThrow();
    expect(() => ecommerceCartQuoteSchema.parse({ items: [{ stockItemId: 'stock-1', quantity: 0 }] })).toThrow();
    expect(() => ecommerceCartQuoteSchema.parse({ items: [{ stockItemId: 'stock-1', quantity: 1 }], deliveryDistrict: 'Atlantis' })).toThrow();
  });

  it('rejects request-supplied site IDs and prices for order placement', () => {
    const order = {
      siteId: 'untrusted-site',
      items: [{ stockItemId: 'stock-1', quantity: 1, unitPrice: '0.01' }],
      customerName: 'Example Customer',
      customerPhone: '01712345678',
      deliveryAddress: 'House 1, Road 1',
      deliveryDistrict: 'Dhaka',
      paymentMethod: 'COD',
    };
    expect(() => ecommercePlaceOrderSchema.parse(order)).toThrow();
    const safeOrder = {
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      deliveryAddress: order.deliveryAddress,
      deliveryDistrict: order.deliveryDistrict,
      paymentMethod: order.paymentMethod,
      items: [{ stockItemId: 'stock-1', quantity: 1 }],
    };
    expect(ecommercePlaceOrderSchema.parse(safeOrder)).toMatchObject({ deliveryDistrict: 'Dhaka' });
    expect(() => ecommercePlaceOrderSchema.parse({ ...safeOrder, storeId: 'request-selected-store' })).toThrow();
  });

  it('validates account passwords, Bangladesh addresses and a single default address', () => {
    const account = { name: 'Example Customer', email: 'CUSTOMER@example.com', phone: '01712345678', password: 'long-secure-password' };
    const address = { addressLine: 'House 1, Road 1', district: 'Dhaka', isDefault: true };
    expect(ecommerceRegisterSchema.parse(account).email).toBe('customer@example.com');
    expect(() => ecommerceRegisterSchema.parse({ ...account, password: 'short' })).toThrow();
    expect(() => ecommerceRegisterSchema.parse({ ...account, addresses: [{ ...address, district: 'Atlantis' }] })).toThrow();
    expect(() => ecommerceRegisterSchema.parse({ ...account, addresses: [address, { ...address, isDefault: true }] })).toThrow(/default address/i);
    expect(() => ecommerceProfilePatchSchema.parse({ addresses: [address, { ...address, isDefault: true }] })).toThrow(/default address/i);
  });

  it('requires exactly one inventory lookup key', () => {
    expect(ecommerceInventoryQuerySchema.parse({ sku: 'SKU-1' })).toEqual({ sku: 'SKU-1' });
    expect(ecommerceInventoryQuerySchema.parse({ stockItemId: 'stock-1' })).toEqual({ stockItemId: 'stock-1' });
    expect(() => ecommerceInventoryQuerySchema.parse({})).toThrow();
    expect(() => ecommerceInventoryQuerySchema.parse({ sku: 'SKU-1', stockItemId: 'stock-1' })).toThrow();
  });

  it('accepts only non-negative district shipping rates for known districts', () => {
    expect(shippingRulesSchema.parse({ districtCharges: { Dhaka: '80.00' } }).districtCharges.Dhaka).toBe('80.00');
    expect(() => shippingRulesSchema.parse({ districtCharges: { Dhaka: '-1' } })).toThrow();
    expect(() => shippingRulesSchema.parse({ districtCharges: { Atlantis: '80.00' } })).toThrow();
  });

  it('canonicalizes priority-template districts and rejects ambiguous priorities or duplicate districts', () => {
    const parsed = shippingRulesSchema.parse({
      districtCharges: {},
      deliveryChargeTemplates: [{
        name: 'Coastal', priority: 50, districts: ['Chittagong', 'Cox Bazar'], deliveryCharge: '120.00',
      }],
    });
    expect(parsed.deliveryChargeTemplates?.[0]?.districts).toEqual(['Chattogram', "Cox's Bazar"]);

    expect(() => shippingRulesSchema.parse({
      districtCharges: {},
      deliveryChargeTemplates: [
        { name: 'First', priority: 50, districts: ['Dhaka'], deliveryCharge: '50.00' },
        { name: 'Second', priority: 50, districts: ['Gazipur'], deliveryCharge: '60.00' },
      ],
    })).toThrow(/priorities must be unique/i);
    expect(() => shippingRulesSchema.parse({
      districtCharges: {},
      deliveryChargeTemplates: [{ name: 'Aliases', priority: 50, districts: ['Chittagong', 'Chattogram'], deliveryCharge: '60.00' }],
    })).toThrow(/district may appear only once/i);
    expect(() => shippingRulesSchema.parse({
      districtCharges: {},
      deliveryChargeTemplates: [{ name: 'Blank', priority: 50, districts: ['Dhaka'], deliveryCharge: '' }],
    })).toThrow(/non-negative amount/i);
  });

  it('keeps storefront currency aligned with the BDT-denominated order policy', () => {
    expect(updateEcommerceSiteSchema.parse({ siteId: 'site-1', currency: 'BDT' }).currency).toBe('BDT');
    expect(() => updateEcommerceSiteSchema.parse({ siteId: 'site-1', currency: 'USD' })).toThrow();
  });
});
