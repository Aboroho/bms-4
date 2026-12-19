import { describe, expect, it } from 'vitest';
import { attributeImageMap, resolveVariantImage } from '@/features/catalogue/domain/image-inheritance';

/**
 * The inheritance ladder is what makes an attribute photo worth setting: it has
 * to win over the product image, and lose to a photo set on the variant itself.
 * These are the rules in one place, so a change to them is a change to a test.
 */
describe('variant image inheritance', () => {
  const attributeImages = new Map<string, string | null>([
    ['red', 'https://cdn/red.jpg'],
    ['large', 'https://cdn/large.jpg'],
    ['blue-no-photo', null],
  ]);
  const productImage = 'https://cdn/product.jpg';

  it('prefers the variant’s own image above everything', () => {
    expect(
      resolveVariantImage({
        variantImage: 'https://cdn/variant.jpg',
        attributeValueIds: ['red', 'large'],
        attributeImages,
        productImage,
      }),
    ).toBe('https://cdn/variant.jpg');
  });

  it('falls back to an attribute photo when the variant has none', () => {
    expect(
      resolveVariantImage({ attributeValueIds: ['red', 'large'], attributeImages, productImage }),
    ).toBe('https://cdn/red.jpg');
  });

  it('skips attribute values with no photo and uses the next one', () => {
    expect(
      resolveVariantImage({ attributeValueIds: ['blue-no-photo', 'large'], attributeImages, productImage }),
    ).toBe('https://cdn/large.jpg');
  });

  it('falls back to the product image when no attribute has a photo', () => {
    expect(
      resolveVariantImage({ attributeValueIds: ['blue-no-photo'], attributeImages, productImage }),
    ).toBe('https://cdn/product.jpg');
  });

  it('returns null when nothing is set anywhere', () => {
    expect(resolveVariantImage({ attributeValueIds: ['missing'], attributeImages, productImage: null })).toBeNull();
  });

  it('treats blank and whitespace-only images as unset', () => {
    expect(
      resolveVariantImage({
        variantImage: '   ',
        attributeValueIds: ['red'],
        attributeImages: new Map([['red', '  ']]),
        productImage,
      }),
    ).toBe('https://cdn/product.jpg');
  });

  it('accepts a plain object as well as a Map', () => {
    expect(
      resolveVariantImage({ attributeValueIds: ['red'], attributeImages: { red: 'https://cdn/red.jpg' }, productImage }),
    ).toBe('https://cdn/red.jpg');
  });

  it('flattens selected attribute rows into a lookup', () => {
    const map = attributeImageMap([
      { values: [{ attributeValueId: 'red', imageUrl: 'https://cdn/red.jpg' }, { attributeValueId: 'blue', imageUrl: null }] },
      { values: [{ attributeValueId: 'large', imageUrl: 'https://cdn/large.jpg' }] },
    ]);
    expect(map.get('red')).toBe('https://cdn/red.jpg');
    expect(map.get('large')).toBe('https://cdn/large.jpg');
    expect(map.get('blue')).toBeNull();
  });
});
