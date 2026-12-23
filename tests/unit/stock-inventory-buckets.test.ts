import { describe, expect, it } from 'vitest';
import {
  STOCK_BUCKETS,
  STOCK_PAGE_BREAKDOWN_FIGURES,
  STOCK_PAGE_BUCKETS,
  onHandFigure,
  stockFigureOf,
  type StockBucketFigures,
} from '@/features/stock/shared';
import { stockBucketCells } from '@/features/stock/ui/components/stock-figure';

/*
 * Stock vs Inventory bucket visibility and calculations.
 *
 * The Stock page shows EXACTLY four buckets — Available, Booked, In air and
 * Incoming transit — and Incoming transit is the incoming-transit quantity
 * alone, never a combination with Outgoing transit. The full ten-figure list
 * (with Incoming and Outgoing transit apart, On hand derived) belongs to the
 * inventory surfaces.
 */

/** Outgoing transit is deliberately huge: nothing on the Stock page may ever show it. */
const figures: StockBucketFigures = {
  available: { order: 6, visible: 10 },
  booked: { order: 2, visible: 3 },
  incomingTransit: { order: 1, visible: 2 },
  outgoingTransit: { order: 40, visible: 50 },
  damaged: { order: 7, visible: 8 },
  complete: { order: 9, visible: 11 },
  lost: { order: 3, visible: 4 },
  inAir: { order: 5, visible: 6 },
  lostInAir: { order: 12, visible: 13 },
};

describe('stock page buckets', () => {
  it('defines exactly four Stock-page buckets, with Incoming transit alone', () => {
    expect(STOCK_PAGE_BUCKETS.map((bucket) => bucket.label)).toEqual(['Available', 'Booked', 'In air', 'Incoming transit']);
    expect(STOCK_PAGE_BUCKETS.map((bucket) => bucket.key)).toEqual(['available', 'booked', 'inAir', 'incomingTransit']);
    // No other inventory bucket can be listed on the Stock page.
    const keys = STOCK_PAGE_BUCKETS.map((bucket) => bucket.key);
    for (const forbidden of ['onHand', 'outgoingTransit', 'damaged', 'complete', 'lost', 'lostInAir']) {
      expect(keys).not.toContain(forbidden);
    }
    // The store breakdown follows the same four buckets.
    expect(STOCK_PAGE_BREAKDOWN_FIGURES.map((figure) => figure.label)).toEqual(['Available', 'Booked', 'In air', 'Incoming transit']);
  });

  it('renders exactly four cells per Stock row, each from its own bucket', () => {
    const cells = stockBucketCells(figures);
    expect(cells.map((cell) => cell.label)).toEqual(['Available', 'Booked', 'In air', 'Incoming transit']);
    expect(cells.map((cell) => cell.key)).toEqual(['available', 'booked', 'inAir', 'incomingTransit']);
    // Each cell carries its own bucket's figures: Available 6 (10) and Incoming
    // transit 1 (2) — never the Outgoing transit figures (40/50).
    const figuresOf = (index: number) => (cells[index]!.value as { props: { value: { order: number; visible: number } } }).props.value;
    expect(figuresOf(0)).toEqual({ order: 6, visible: 10 });
    expect(figuresOf(3)).toEqual({ order: 1, visible: 2 });
    for (let index = 0; index < cells.length; index += 1) {
      const value = figuresOf(index);
      expect(value.order).not.toBe(40);
      expect(value.visible).not.toBe(50);
    }
  });

  it('keeps the full ten-figure list for inventory surfaces, transits separate', () => {
    expect(STOCK_BUCKETS.map((bucket) => bucket.key)).toEqual([
      'onHand',
      'available',
      'booked',
      'incomingTransit',
      'outgoingTransit',
      'damaged',
      'complete',
      'lost',
      'inAir',
      'lostInAir',
    ]);
    // Incoming transit and Outgoing transit are distinct entries, never combined.
    expect(STOCK_BUCKETS.find((bucket) => bucket.key === 'incomingTransit')?.label).toBe('Incoming transit');
    expect(STOCK_BUCKETS.find((bucket) => bucket.key === 'outgoingTransit')?.label).toBe('Outgoing transit');
  });
});

describe('bucket calculations', () => {
  it('derives On hand per scope from Available + Booked, never a stored bucket', () => {
    expect(onHandFigure(figures)).toEqual({ order: 8, visible: 13 });
    expect(stockFigureOf(figures, 'onHand')).toEqual({ order: 8, visible: 13 });
  });

  it('reads every other figure straight from its own bucket in both scopes', () => {
    expect(stockFigureOf(figures, 'available')).toEqual({ order: 6, visible: 10 });
    expect(stockFigureOf(figures, 'incomingTransit')).toEqual({ order: 1, visible: 2 });
    expect(stockFigureOf(figures, 'outgoingTransit')).toEqual({ order: 40, visible: 50 });
    // Incoming transit on the Stock page is the raw incoming figure — it is
    // never Incoming + Outgoing.
    const incoming = stockFigureOf(figures, 'incomingTransit');
    expect(incoming.order).not.toBe(41);
    expect(incoming.visible).not.toBe(52);
  });
});
