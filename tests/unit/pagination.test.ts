import { describe, expect, it } from 'vitest';
import { pageWindow } from '@/lib/pagination-pages';

describe('pagination page numbers', () => {
  it('lists every page when there are few', () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('anchors the first and last page with a window around the current one', () => {
    expect(pageWindow(1, 60)).toEqual([1, 2, 'gap', 60]);
    expect(pageWindow(30, 60)).toEqual([1, 'gap', 29, 30, 31, 'gap', 60]);
    expect(pageWindow(60, 60)).toEqual([1, 'gap', 59, 60]);
  });

  it('never produces a gap that hides a single page', () => {
    // Near either end the anchor page and the window sit one page apart, so
    // 1 … 3 must collapse to 1 2 3 rather than hiding a single number.
    expect(pageWindow(2, 60)).toEqual([1, 2, 3, 'gap', 60]);
    expect(pageWindow(59, 60)).toEqual([1, 'gap', 58, 59, 60]);
  });

  it('always includes the current page', () => {
    for (const current of [1, 2, 9, 30, 59, 60]) {
      expect(pageWindow(current, 60)).toContain(current);
    }
  });
});
