import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as React from 'react';

/**
 * The badge states the outcome of the TWO-scope rule (stock spec 11): the first
 * number is the store the order ships from, the parenthesis is every store the
 * operator may draw stock from. It used to read only the selected store, so a
 * line that another store could cover still looked like a dead pre-order.
 *
 * Two properties are pinned here and must not regress:
 *   - nothing claims a pre-order before the figures have arrived, and
 *   - "pre-order" is only said when the combined scope cannot cover the request.
 *
 * The badge is exercised through the picker's exported behaviour rather than its
 * internals: this renders the same component the picker renders.
 */
import { StockHint } from '@/features/orders/ui/components//order-product-picker';

describe('stock badge', () => {
  it('says Pre-order only when the combined scope cannot cover the request', () => {
    render(<StockHint inStore={false} available={3} visible={3} requested={5} />);
    expect(screen.getByText('3 (3) · pre-order')).toBeInTheDocument();
  });

  it('stays positive when the shelf can cover the request', () => {
    render(<StockHint inStore={false} available={3} visible={3} requested={1} />);
    // Not a pre-order: there is enough for what was asked.
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
    expect(screen.getByText('Low 3 (3)')).toBeInTheDocument();
  });

  it('reports in stock when there is plenty', () => {
    render(<StockHint inStore={false} available={40} visible={40} requested={1} />);
    expect(screen.getByText('In stock 40 (40)')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('does not claim a pre-order before availability has loaded', () => {
    render(<StockHint inStore={false} available={undefined} requested={1} />);
    expect(screen.getByText('Checking…')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('states the whole shortfall when there is no stock at all', () => {
    render(<StockHint inStore={false} available={0} visible={0} requested={4} />);
    expect(screen.getByText('0 (0) · pre-order')).toBeInTheDocument();
  });

  it('offers the transfer when the selected store is short but another store is not', () => {
    render(<StockHint inStore={false} available={0} visible={12} requested={4} />);
    expect(screen.getByText('0 (12) · transfer possible')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('speaks about the shelf, not pre-orders, in a counter sale', () => {
    render(<StockHint inStore available={0} requested={1} />);
    expect(screen.getByText('Out of stock')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('keeps the counter-sale figure free of the two-scope notation', () => {
    render(<StockHint inStore available={40} visible={9} requested={1} />);
    expect(screen.getByText('In stock (40)')).toBeInTheDocument();
    expect(screen.queryByText(/40 \(9\)/)).not.toBeInTheDocument();
  });
});
