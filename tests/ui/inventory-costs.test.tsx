import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { InventoryTable } from '@/features/inventory/ui/components//inventory-table';
import { MobileProductCard } from '@/features/inventory/ui/components//mobile-product-card';
import type { ProductStockRow } from '@/features/inventory/server';

const row: ProductStockRow = {
  productId: 'product-1',
  title: 'Leather bag',
  baseSku: 'BAG-1',
  imageUrl: null,
  onHand: 8,
  booked: 1,
  available: 7,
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
      canViewMovements={false}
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


describe('inventory bucket drill-down', () => {
  it('shows store and total bucket figures with movement filters on mobile', () => {
    const variant = {
      stockItemId: 'stock-1',
      sku: 'BAG-1-BLK',
      variantLabel: null,
      attributes: ['Black'],
      onHand: 3,
      booked: 1,
      available: 2,
      damaged: 1,
      incomingTransit: 2,
      outgoingTransit: 1,
      complete: 4,
      lost: 5,
      inAir: 6,
      lostInAir: 7,
      threshold: null,
      status: 'LOW' as const,
      imageUrl: null,
      stockValue: 0,
      unitCost: null,
      byStore: [
        {
          storeId: 'store-1',
          storeName: 'Central store',
          onHand: 3,
          booked: 1,
          available: 2,
          damaged: 1,
          incomingTransit: 2,
          outgoingTransit: 1,
          complete: 4,
          lost: 5,
          inAir: 6,
          lostInAir: 7,
        },
      ],
      byStoreTotalLabel: 'Visible-store total',
      productId: 'product-1',
    };
    const drillDownRow: ProductStockRow = { ...row, variants: [variant] };

    const { rerender } = render(
      <MobileProductCard
        row={drillDownRow}
        showCosts={false}
        showInTransit
        canAdjust={false}
        canTransfer={false}
        canViewMovements
        defaultOpen
      />,
    );

    expect(screen.getByText('Central store')).toBeInTheDocument();
    expect(screen.getByText('Visible-store total')).toBeInTheDocument();
    for (const label of ['On hand', 'Booked', 'Available', 'Damaged', 'In transit', 'In air', 'Lost in air', 'Complete', 'Lost']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(hrefs).toContain('/inventory/variants/stock-1/movements?store=store-1&bucket=IN_AIR');
    expect(hrefs).toContain('/inventory/variants/stock-1/movements?store=store-1&bucket=LOST_IN_AIR');
    expect(hrefs).toContain('/inventory/variants/stock-1/movements?store=store-1&bucket=INCOMING_TRANSIT');
    expect(hrefs).toContain('/inventory/variants/stock-1/movements?store=store-1&bucket=OUTGOING_TRANSIT');
    expect(hrefs).toContain('/inventory/variants/stock-1/movements');

    rerender(
      <MobileProductCard
        row={drillDownRow}
        showCosts={false}
        showInTransit
        canAdjust={false}
        canTransfer={false}
        canViewMovements={false}
        defaultOpen
      />,
    );
    const restrictedHrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(restrictedHrefs.some((href) => href?.startsWith('/inventory/variants/'))).toBe(false);
  });
});
