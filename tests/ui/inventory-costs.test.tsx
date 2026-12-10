import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { InventoryTable } from '@/features/inventory/components/inventory-table';
import type { ProductStockRow } from '@/features/inventory/stock-list';

const row: ProductStockRow = {
  productId: 'product-1',
  title: 'Leather bag',
  baseSku: 'BAG-1',
  imageUrl: null,
  onHand: 8,
  reserved: 1,
  available: 7,
  pendingInspection: 0,
  damaged: 0,
  inTransit: 0,
  status: 'NORMAL',
  statusCounts: { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 1 },
  stockValue: 12345,
  variants: [],
};

function inventory(showCosts: boolean) {
  return (
    <InventoryTable
      rows={[row]}
      showCosts={showCosts}
      showInTransit={false}
      canAdjust={false}
      canTransfer={false}
    />
  );
}

afterEach(() => cleanup());

describe('inventory cost visibility', () => {
  it('does not render stock value when the user cannot view costs', () => {
    render(inventory(false));
    expect(screen.queryByText('৳12,345.00')).not.toBeInTheDocument();
    expect(screen.queryByText('Stock value')).not.toBeInTheDocument();
  });

  it('shows stock value when costs are permitted', () => {
    render(inventory(true));
    expect(screen.getAllByText('৳12,345.00')).toHaveLength(2);
    expect(screen.getByText('Stock value')).toBeInTheDocument();
  });
});
