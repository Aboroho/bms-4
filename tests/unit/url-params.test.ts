import { describe, expect, it } from 'vitest';

import { searchParamsRecordToURLSearchParams, setQueryParam, urlWithQuery } from '@/lib/url-params';

/**
 * The shared query-parameter helpers behind URL-persistent tabs.
 *
 * Every tab implementation — client hook or server-rendered href builder —
 * updates ONE parameter while keeping all the others, never produces duplicate
 * parameters, and never mutates its input.
 */
describe('setQueryParam', () => {
  it('sets one parameter and preserves all others, including their order', () => {
    const search = new URLSearchParams('variant=stock-1&q=tote&view=inactive');
    const next = setQueryParam(search, 'tab', 'activity');
    expect(next.toString()).toBe('variant=stock-1&q=tote&view=inactive&tab=activity');
  });

  it('replaces an existing value in place instead of accumulating duplicates', () => {
    const search = new URLSearchParams('tab=activity&variant=stock-1');
    const next = setQueryParam(search, 'tab', 'inventory');
    expect(next.getAll('tab')).toEqual(['inventory']);
    expect(next.toString()).toBe('tab=inventory&variant=stock-1');
  });

  it('removes duplicates of the key that were already in the URL', () => {
    const search = new URLSearchParams('tab=bogus&variant=stock-1&tab=inventory');
    const next = setQueryParam(search, 'tab', 'overview');
    expect(next.getAll('tab')).toEqual(['overview']);
    expect(next.toString()).toBe('tab=overview&variant=stock-1');
  });

  it('deletes the parameter when the value is null', () => {
    const search = new URLSearchParams('tab=activity&variant=stock-1');
    const next = setQueryParam(search, 'tab', null);
    expect(next.toString()).toBe('variant=stock-1');
    // The input object is never mutated.
    expect(search.get('tab')).toBe('activity');
  });

  it('deleting an absent key is safe', () => {
    expect(setQueryParam(new URLSearchParams('q=x'), 'tab', null).toString()).toBe('q=x');
  });
});

describe('searchParamsRecordToURLSearchParams', () => {
  it('maps Next.js searchParams records, keeping array values as repeated keys', () => {
    const search = searchParamsRecordToURLSearchParams({
      q: 'tote',
      attr: ['colour:red', 'size:m'],
      page: undefined,
      status: 'ACTIVE',
    });
    expect(search.getAll('attr')).toEqual(['colour:red', 'size:m']);
    expect(search.get('q')).toBe('tote');
    expect(search.has('page')).toBe(false);
  });
});

describe('urlWithQuery', () => {
  it('omits the question mark when the query is empty', () => {
    expect(urlWithQuery('/products', new URLSearchParams())).toBe('/products');
    expect(urlWithQuery('/products', new URLSearchParams('tab=inventory'))).toBe('/products?tab=inventory');
  });
});
