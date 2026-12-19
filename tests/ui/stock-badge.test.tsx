import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import * as React from 'react';

/**
 * "Pre-order, short by X" is a statement about the order being placed, not about
 * the item. It used to appear whenever availability was zero — or, worse, when
 * availability had not arrived at all — so every line in the basket looked like a
 * pre-order. These cases pin the rule to the quantity being asked for.
 *
 * The badge is exercised through the picker's exported behaviour rather than its
 * internals: this renders the same component the picker renders.
 */
import { StockHint } from '@/features/orders/ui/components//order-product-picker';

describe('stock badge', () => {
  it('says Pre-order with the shortfall only when the request exceeds stock', () => {
    render(<StockHint inStore={false} available={3} requested={5} />);
    expect(screen.getByText('Pre-order, short by 2')).toBeInTheDocument();
  });

  it('stays positive when the shelf can cover the request', () => {
    render(<StockHint inStore={false} available={3} requested={1} />);
    // Not a pre-order: there is enough for what was asked.
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
    expect(screen.getByText('Low (3)')).toBeInTheDocument();
  });

  it('reports in stock when there is plenty', () => {
    render(<StockHint inStore={false} available={40} requested={1} />);
    expect(screen.getByText('In stock (40)')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('does not claim a pre-order before availability has loaded', () => {
    render(<StockHint inStore={false} available={undefined} requested={1} />);
    expect(screen.getByText('Checking…')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });

  it('states the whole shortfall when there is no stock at all', () => {
    render(<StockHint inStore={false} available={0} requested={4} />);
    expect(screen.getByText('Pre-order, short by 4')).toBeInTheDocument();
  });

  it('speaks about the shelf, not pre-orders, in a counter sale', () => {
    render(<StockHint inStore available={0} requested={1} />);
    expect(screen.getByText('Out of stock')).toBeInTheDocument();
    expect(screen.queryByText(/pre-order/i)).not.toBeInTheDocument();
  });
});
