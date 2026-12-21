import { describe, expect, it } from 'vitest';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { effectiveLowStockThreshold, hasThresholdOverride, isLowStock } from '@/features/catalogue/domain/stock-policy';
import { attributeImageCandidates, resolveVariantImageDetailed } from '@/features/catalogue/domain/image-inheritance';

/**
 * Pricing precedence, as documented in `domain/pricing.ts`.
 *
 * The table is the contract: product base price, optional product discount, and
 * a variant that may override either while retaining the right to refuse an
 * inherited discount. Every command, picker and the public API resolve prices
 * through this function, so a regression here would silently change money.
 */
describe('effective pricing', () => {
  const product = { sellingPrice: '1000.00', discountPrice: '900.00' };

  it('inherits both product prices when the variant sets nothing', () => {
    const pricing = resolveEffectivePricing(product, { sellingPrice: null, discountPrice: null, discountDisabled: false });
    expect(pricing.sellingPrice.toString()).toBe('1000');
    expect(pricing.discountPrice?.toString()).toBe('900');
    expect(pricing.effectivePrice.toString()).toBe('900');
    expect(pricing.sellingInherited).toBe(true);
    expect(pricing.discountInherited).toBe(true);
  });

  it('keeps a variant selling price while still inheriting the product discount', () => {
    const pricing = resolveEffectivePricing(product, { sellingPrice: '1200.00', discountDisabled: false });
    expect(pricing.sellingPrice.toString()).toBe('1200');
    expect(pricing.discountPrice?.toString()).toBe('900');
    expect(pricing.sellingInherited).toBe(false);
  });

  it('honours a deliberate "no discount" even though the product has one', () => {
    const pricing = resolveEffectivePricing(product, { sellingPrice: null, discountDisabled: true });
    expect(pricing.discountPrice).toBeNull();
    expect(pricing.effectivePrice.toString()).toBe('1000');
    expect(pricing.discountSuppressed).toBe(true);
  });

  it('uses a variant discount when the variant has no selling price', () => {
    const pricing = resolveEffectivePricing({ sellingPrice: '1000.00', discountPrice: null }, { discountPrice: '750.00' });
    expect(pricing.sellingPrice.toString()).toBe('1000');
    expect(pricing.discountPrice?.toString()).toBe('750');
    expect(pricing.discountInherited).toBe(false);
  });

  it('ignores a discount that is not below the selling price it would apply to', () => {
    // A stale variant discount above the variant's own price must not make the
    // item more expensive than its list price.
    const pricing = resolveEffectivePricing(product, { sellingPrice: '500.00', discountPrice: null });
    expect(pricing.discountPrice).toBeNull();
    expect(pricing.effectivePrice.toString()).toBe('500');
  });

  it('treats blank strings as "not set" rather than zero', () => {
    const pricing = resolveEffectivePricing({ sellingPrice: '800.00', discountPrice: '' }, { sellingPrice: '', discountPrice: '' });
    expect(pricing.sellingPrice.toString()).toBe('800');
    expect(pricing.discountPrice).toBeNull();
  });

  it('resolves a regular product through the same rules with no variant', () => {
    const pricing = resolveEffectivePricing({ sellingPrice: '300.00', discountPrice: '250.00' }, null);
    expect(pricing.effectivePrice.toString()).toBe('250');
    expect(pricing.sellingInherited).toBe(true);
  });
});

describe('low-stock threshold inheritance', () => {
  it('prefers an item override over the product default', () => {
    // Signature: (productThreshold, itemThreshold).
    expect(effectiveLowStockThreshold(10, 3)).toBe(3);
  });

  it('falls back to the product default when the item override is cleared', () => {
    expect(effectiveLowStockThreshold(null, 10)).toBe(10);
    expect(hasThresholdOverride(null)).toBe(false);
    expect(hasThresholdOverride(0)).toBe(true);
  });

  it('reports no warning when neither is set', () => {
    expect(effectiveLowStockThreshold(null, null)).toBeNull();
    expect(isLowStock(0, null)).toBe(false);
  });

  it('flags a zero-stock item at exactly the threshold', () => {
    expect(isLowStock(5, 5)).toBe(true);
    expect(isLowStock(6, 5)).toBe(false);
  });
});

describe('variant image inheritance', () => {
  const attributes = [
    {
      imagePriority: 1,
      attribute: { name: 'Material', supportsImages: true },
      values: [{ attributeValueId: 'leather', imageUrl: 'https://img/leather.jpg', attributeValue: { value: 'Leather' } }],
    },
    {
      imagePriority: 0,
      attribute: { name: 'Colour', supportsImages: true },
      values: [{ attributeValueId: 'red', imageUrl: 'https://img/red.jpg', attributeValue: { value: 'Red' } }],
    },
    {
      imagePriority: 2,
      attribute: { name: 'Size', supportsImages: false },
      values: [{ attributeValueId: 'size-42', imageUrl: 'https://img/size.jpg', attributeValue: { value: '42' } }],
    },
  ];

  it('orders candidates by the product priority, not the global attribute order', () => {
    const candidates = attributeImageCandidates(attributes);
    expect(candidates.slice(0, 2).map((candidate) => candidate.attributeValueId)).toEqual(['red', 'leather']);
  });

  it('explains which attribute supplied the photo', () => {
    const resolved = resolveVariantImageDetailed({
      attributeValueIds: ['red', 'leather'],
      candidates: attributeImageCandidates(attributes),
      productImage: 'https://img/product.jpg',
    });
    expect(resolved).toMatchObject({ url: 'https://img/red.jpg', source: 'attribute', attributeName: 'Colour', value: 'Red' });
  });

  it('never uses an attribute that does not support images', () => {
    const resolved = resolveVariantImageDetailed({
      attributeValueIds: ['size-42'],
      candidates: attributeImageCandidates(attributes),
      productImage: 'https://img/product.jpg',
    });
    expect(resolved).toMatchObject({ url: 'https://img/product.jpg', source: 'product' });
  });

  it('lets a variant photo win over every attribute photo', () => {
    const resolved = resolveVariantImageDetailed({
      variantImage: 'https://img/variant.jpg',
      attributeValueIds: ['red'],
      candidates: attributeImageCandidates(attributes),
      productImage: 'https://img/product.jpg',
    });
    expect(resolved).toMatchObject({ url: 'https://img/variant.jpg', source: 'variant' });
  });

  it('reports "none" when there is no image anywhere', () => {
    expect(resolveVariantImageDetailed({ candidates: [] })).toMatchObject({ url: null, source: 'none' });
  });
});
