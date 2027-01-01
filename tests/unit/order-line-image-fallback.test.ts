import { describe, expect, it } from 'vitest';

import {
  applyOrderLineImageFallback,
  stockItemIdsNeedingImageFallback,
} from '@/features/orders/domain/line-image-fallback';

/**
 * Order-detail line-image resolution: the historical `OrderLine.imageUrl`
 * snapshot wins; a missing snapshot falls back to the product's CURRENT
 * `StockItem.imageUrl`; when neither source has an image the line keeps null
 * and the UI renders its placeholder. Resolution is pure — the loader batches
 * the stock-item read and applies the result outside the cached aggregate.
 */

const HISTORICAL = 'https://media.example.test/historical.jpg';
const CURRENT = 'https://media.example.test/current.jpg';
const CHANGED = 'https://media.example.test/changed.jpg';

const line = (overrides: { id?: string; stockItemId?: string; imageUrl?: string | null }) => ({
  id: overrides.id ?? 'line-1',
  stockItemId: overrides.stockItemId ?? 'stock-1',
  imageUrl: overrides.imageUrl ?? null,
  productTitle: 'Canvas Shoe',
});

describe('stockItemIdsNeedingImageFallback', () => {
  it('collects only the stock items of lines without a usable historical image', () => {
    const ids = stockItemIdsNeedingImageFallback([
      line({ id: 'a', stockItemId: 'stock-1', imageUrl: HISTORICAL }),
      line({ id: 'b', stockItemId: 'stock-2', imageUrl: null }),
      line({ id: 'c', stockItemId: 'stock-3', imageUrl: '' }),
      line({ id: 'd', stockItemId: 'stock-4', imageUrl: '   ' }),
    ]);
    expect(ids).toEqual(['stock-2', 'stock-3', 'stock-4']);
  });

  it('deduplicates repeated stock items so the fallback read stays one batched query', () => {
    // Five lines across three products (a quantity-heavy order may carry the
    // same variant many times) — still three ids, one findMany.
    const ids = stockItemIdsNeedingImageFallback([
      line({ id: 'a', stockItemId: 'stock-1', imageUrl: null }),
      line({ id: 'b', stockItemId: 'stock-1', imageUrl: '' }),
      line({ id: 'c', stockItemId: 'stock-2', imageUrl: null }),
      line({ id: 'd', stockItemId: 'stock-3', imageUrl: '   ' }),
      line({ id: 'e', stockItemId: 'stock-3', imageUrl: null }),
    ]);
    expect(ids).toEqual(['stock-1', 'stock-2', 'stock-3']);
  });

  it('returns no ids when every line carries a historical image (the loader skips the query entirely)', () => {
    expect(stockItemIdsNeedingImageFallback([line({ imageUrl: HISTORICAL }), line({ id: 'b', imageUrl: HISTORICAL })])).toEqual([]);
    expect(stockItemIdsNeedingImageFallback([])).toEqual([]);
  });
});

describe('applyOrderLineImageFallback', () => {
  const fallbacks = new Map([
    ['stock-1', CURRENT],
    ['stock-2', CURRENT],
    ['stock-3', CHANGED],
  ]);

  it('keeps a line with a historical image untouched, even when the product image has since changed', () => {
    const resolved = applyOrderLineImageFallback(
      [line({ stockItemId: 'stock-3', imageUrl: HISTORICAL })],
      fallbacks,
    );
    expect(resolved[0].imageUrl).toBe(HISTORICAL);
  });

  it('fills a missing historical snapshot with the current StockItem image', () => {
    const resolved = applyOrderLineImageFallback(
      [line({ stockItemId: 'stock-1', imageUrl: null }), line({ id: 'b', stockItemId: 'stock-2', imageUrl: '' })],
      fallbacks,
    );
    expect(resolved[0].imageUrl).toBe(CURRENT);
    expect(resolved[1].imageUrl).toBe(CURRENT);
  });

  it('leaves the line null — the UI placeholder — when neither source has an image', () => {
    const resolved = applyOrderLineImageFallback([line({ stockItemId: 'stock-9', imageUrl: null })], fallbacks);
    expect(resolved[0].imageUrl).toBeNull();
  });

  it('does not mutate the input lines (the cached aggregate payload must stay untouched)', () => {
    const input = [line({ stockItemId: 'stock-1', imageUrl: null })];
    const snapshot = structuredClone(input);
    const resolved = applyOrderLineImageFallback(input, fallbacks);
    expect(resolved[0].imageUrl).toBe(CURRENT);
    expect(input).toEqual(snapshot);
    expect(resolved[0].productTitle).toBe('Canvas Shoe');
  });

  it('resolves many lines in one pass from the shared map (batched, not per-line queries)', () => {
    const resolved = applyOrderLineImageFallback(
      ['a', 'b', 'c', 'd', 'e'].map((id) => line({ id, stockItemId: 'stock-1', imageUrl: null })),
      fallbacks,
    );
    expect(resolved.map((entry) => entry.imageUrl)).toEqual(Array.from({ length: 5 }, () => CURRENT));
  });
});
