import { describe, expect, it } from 'vitest';
import {
  APPAREL_SIZE_GUIDE_PRESET,
  FOOTWEAR_SIZE_GUIDE_PRESET,
  resolveEffectiveSizeGuide,
  sizeGuideChartSchema,
} from '@/features/catalogue/domain/size-guide';

/**
 * Size guides are informational charts: the schema enforces a rectangular
 * table with caps, and the effective guide resolves product override →
 * category guide → none. Actual purchasable sizes stay variant attributes —
 * nothing here touches stock.
 */

describe('sizeGuideChartSchema', () => {
  it('accepts the built-in presets, including footwear EU/UK/US + foot length cm', () => {
    expect(sizeGuideChartSchema.safeParse(FOOTWEAR_SIZE_GUIDE_PRESET).success).toBe(true);
    expect(FOOTWEAR_SIZE_GUIDE_PRESET.columns).toEqual(['EU', 'UK', 'US', 'Foot length (cm)']);
    expect(sizeGuideChartSchema.safeParse(APPAREL_SIZE_GUIDE_PRESET).success).toBe(true);
  });

  it('rejects rows whose cell count differs from the column count', () => {
    const result = sizeGuideChartSchema.safeParse({ columns: ['EU', 'UK'], rows: [['42', '8', 'extra']] });
    expect(result.success).toBe(false);
  });

  it('rejects duplicate first-column values, empty charts and over-long cells', () => {
    expect(sizeGuideChartSchema.safeParse({ columns: ['Size'], rows: [['M'], ['M']] }).success).toBe(false);
    expect(sizeGuideChartSchema.safeParse({ columns: [], rows: [] }).success).toBe(false);
    expect(sizeGuideChartSchema.safeParse({ columns: ['x'.repeat(41)], rows: [['a']] }).success).toBe(false);
  });

  it('caps columns at 6 and rows at 40', () => {
    expect(sizeGuideChartSchema.safeParse({ columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], rows: [['1', '2', '3', '4', '5', '6', '7']] }).success).toBe(false);
    const rows = Array.from({ length: 41 }, (_, index) => [`s${index}`]);
    expect(sizeGuideChartSchema.safeParse({ columns: ['Size'], rows }).success).toBe(false);
  });
});

describe('resolveEffectiveSizeGuide', () => {
  const categoryGuide = { title: 'Shoes', notes: null, chart: FOOTWEAR_SIZE_GUIDE_PRESET, categoryName: 'Footwear' };

  it('prefers the product override over the category guide', () => {
    const result = resolveEffectiveSizeGuide({
      productOverride: { title: 'My chart', notes: 'Custom', chart: APPAREL_SIZE_GUIDE_PRESET },
      categoryGuide,
    });
    expect(result?.source).toBe('PRODUCT');
    expect(result?.title).toBe('My chart');
    expect(result?.chart.columns).toEqual(['Size', 'Chest (in)', 'Waist (in)']);
  });

  it('falls back to the category guide when there is no valid override', () => {
    const result = resolveEffectiveSizeGuide({ productOverride: null, categoryGuide });
    expect(result?.source).toBe('CATEGORY');
    expect(result?.categoryName).toBe('Footwear');
  });

  it('ignores invalid stored JSON instead of breaking — override first, then category', () => {
    const bad = resolveEffectiveSizeGuide({ productOverride: { chart: { columns: [], rows: [] } }, categoryGuide });
    expect(bad?.source).toBe('CATEGORY');
    const none = resolveEffectiveSizeGuide({ productOverride: 'garbage', categoryGuide: { title: null, notes: null, chart: { nope: true } } });
    expect(none).toBeNull();
  });

  it('returns null when neither exists', () => {
    expect(resolveEffectiveSizeGuide({ productOverride: null, categoryGuide: null })).toBeNull();
  });
});
