import { describe, expect, it } from 'vitest';
import { normalizeProductMedia } from '@/features/catalogue/domain/media';
import { MAX_IMAGES_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { DomainError } from '@/lib/errors';

/**
 * Primary image + gallery rules. The central guarantee: saving a product
 * NEVER silently promotes a gallery image to primary, and the primary is
 * always part of the gallery.
 */

const img = (n: number) => ({ url: `/api/uploads/${n}.png` });

describe('normalizeProductMedia', () => {
  it('keeps an explicit primary that is in the gallery, preserving gallery order and alts', () => {
    const result = normalizeProductMedia({
      primaryImage: '/api/uploads/2.png',
      images: [{ url: '/api/uploads/1.png', alt: 'One' }, { url: '/api/uploads/2.png', alt: 'Two' }],
    });
    expect(result.primaryImage).toBe('/api/uploads/2.png');
    expect(result.images.map((image) => image.url)).toEqual(['/api/uploads/1.png', '/api/uploads/2.png']);
    expect(result.images[0]?.alt).toBe('One');
  });

  it('adds an explicit primary to the gallery when it is missing there', () => {
    const result = normalizeProductMedia({ primaryImage: '/api/uploads/p.png', images: [img(1)] });
    expect(result.primaryImage).toBe('/api/uploads/p.png');
    expect(result.images.map((image) => image.url)).toEqual(['/api/uploads/p.png', '/api/uploads/1.png']);
  });

  it('explicit null removes the primary without picking a replacement', () => {
    const result = normalizeProductMedia({ primaryImage: null, images: [img(1), img(2)], previousPrimary: '/api/uploads/1.png' });
    expect(result.primaryImage).toBeNull();
    expect(result.images).toHaveLength(2);
  });

  it('absent primary keeps the stored one only while it is still in the gallery', () => {
    const kept = normalizeProductMedia({ primaryImage: undefined, images: [img(1), img(2)], previousPrimary: '/api/uploads/2.png' });
    expect(kept.primaryImage).toBe('/api/uploads/2.png');
    // The stored primary was dropped from the gallery — never replaced by an
    // arbitrary other image.
    const dropped = normalizeProductMedia({ primaryImage: undefined, images: [img(1), img(3)], previousPrimary: '/api/uploads/2.png' });
    expect(dropped.primaryImage).toBeNull();
  });

  it('a brand-new product with gallery images but no primary stays without one', () => {
    const result = normalizeProductMedia({ primaryImage: undefined, images: [img(1), img(2)] });
    expect(result.primaryImage).toBeNull();
  });

  it('deduplicates gallery entries by URL (first occurrence wins)', () => {
    const result = normalizeProductMedia({
      primaryImage: null,
      images: [{ url: '/a.png', alt: 'first' }, { url: '/b.png' }, { url: '/a.png', alt: 'second' }],
    });
    expect(result.images).toEqual([{ url: '/a.png', alt: 'first' }, { url: '/b.png', alt: null }]);
  });

  it('enforces the shared image limit — the same constant the schema validates', () => {
    const images = Array.from({ length: MAX_IMAGES_PER_PRODUCT + 1 }, (_, index) => img(index));
    expect(() => normalizeProductMedia({ primaryImage: null, images })).toThrow(DomainError);
    expect(() => normalizeProductMedia({ primaryImage: null, images })).toThrow(/at most 12/);
    const exact = Array.from({ length: MAX_IMAGES_PER_PRODUCT }, (_, index) => img(index));
    expect(normalizeProductMedia({ primaryImage: null, images: exact }).images).toHaveLength(MAX_IMAGES_PER_PRODUCT);
  });

  it('respects a custom limit when provided', () => {
    expect(() => normalizeProductMedia({ primaryImage: null, images: [img(1), img(2), img(3)], maxImages: 2 })).toThrow(DomainError);
  });

  it('trims urls and alt texts, blank alt becomes null', () => {
    const result = normalizeProductMedia({ primaryImage: null, images: [{ url: '  /x.png  ', alt: '   ' }] });
    expect(result.images).toEqual([{ url: '/x.png', alt: null }]);
  });
});
