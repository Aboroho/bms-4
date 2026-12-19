import { describe, expect, it } from 'vitest';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';

describe('product slug generation', () => {
  it('turns title changes into a URL-safe slug', () => {
    expect(slugifyProductTitle('  New Summer Shoe / Black  ')).toBe('new-summer-shoe-black');
  });

  it('uses a safe fallback when the title has no ASCII slug characters', () => {
    expect(slugifyProductTitle('বাংলা')).toBe('product');
  });

  it('caps generated slugs at the product slug limit', () => {
    expect(slugifyProductTitle('a'.repeat(200))).toHaveLength(160);
  });
});
