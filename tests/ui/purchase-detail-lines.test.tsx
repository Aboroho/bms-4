import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { PurchaseDetailLines, type PurchaseDetailGroup } from '@/features/purchases/ui/components/purchase-detail-lines';

/*
 * The purchase detail page groups its lines by base product (group header +
 * collapsible variant rows). Grouping is purely presentational: each variant
 * row keeps its own purchase-line quantities (ordered / received / lost /
 * pending / in-draft / extra / unit cost), collapsing changes nothing, and the
 * groups arrive in the shared purchase order computed on the server.
 */

function group(overrides: Partial<PurchaseDetailGroup> = {}): PurchaseDetailGroup {
  return {
    productId: 'p-1',
    title: 'Canvas Tote',
    baseSku: 'TOTE-1',
    imageUrl: null,
    lines: [
      {
        id: 'line-1',
        sku: 'TOTE-1-BLACK',
        variantLabel: 'Black',
        title: 'Canvas Tote',
        productId: 'p-1',
        imageUrl: null,
        chips: ['Black'],
        orderedQuantity: 10,
        receivedQuantity: 6,
        lostQuantity: 1,
        extraReceivedQuantity: 2,
        pendingQuantity: 3,
        draftReservedQuantity: 4,
        unitCostText: '500.00',
      },
      {
        id: 'line-2',
        sku: 'TOTE-1-RED',
        variantLabel: 'Red',
        title: 'Canvas Tote',
        productId: 'p-1',
        imageUrl: null,
        chips: ['Red'],
        orderedQuantity: 5,
        receivedQuantity: 5,
        lostQuantity: 0,
        extraReceivedQuantity: 0,
        pendingQuantity: 0,
        draftReservedQuantity: 0,
        unitCostText: null,
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('purchase detail grouped lines', () => {
  it('renders one group header per product with variant count and the group summary', () => {
    render(<PurchaseDetailLines groups={[group()]} showCosts />);
    expect(screen.getByText('Canvas Tote')).toBeTruthy();
    expect(screen.getByText('TOTE-1')).toBeTruthy();
    expect(screen.getByText('2 variants')).toBeTruthy();
    // Group summary = the sum of its lines' own quantities.
    expect(screen.getAllByText('15').length).toBeGreaterThan(0); // ordered 10 + 5
    expect(screen.getAllByText('11').length).toBeGreaterThan(0); // received 6 + 5
  });

  it("expands to per-line rows with each line's own figures, then collapses without changing the summary", () => {
    render(<PurchaseDetailLines groups={[group()]} showCosts />);
    // Expanded by default: both variant SKUs visible with their own numbers.
    expect(screen.getAllByText('TOTE-1-BLACK').length).toBe(1);
    expect(screen.getAllByText('TOTE-1-RED').length).toBe(1);
    expect(screen.getByText('500.00')).toBeTruthy();
    // Extra received on line 1 appears in the group summary AND the line row.
    expect(screen.getAllByText('2').length).toBe(2);

    // Collapse the group.
    fireEvent.click(screen.getByRole('button', { name: /Canvas Tote/ }));
    expect(screen.queryByText('TOTE-1-BLACK')).toBeNull();
    expect(screen.queryByText('TOTE-1-RED')).toBeNull();
    // Collapsing never changes the calculations: the summary stays.
    expect(screen.getAllByText('15').length).toBeGreaterThan(0);
    expect(screen.getByText('2 variants')).toBeTruthy();

    // Re-expand brings the same rows back.
    fireEvent.click(screen.getByRole('button', { name: /Canvas Tote/ }));
    expect(screen.getAllByText('TOTE-1-BLACK').length).toBe(1);
    expect(screen.getByText('500.00')).toBeTruthy();
  });

  it('expand all / collapse all drives every group at once', () => {
    render(
      <PurchaseDetailLines
        groups={[
          group(),
          group({
            productId: 'p-2',
            title: 'Leather Duffel',
            baseSku: 'DUF-2',
            lines: [
              {
                id: 'line-9',
                sku: 'DUF-2-BLACK',
                variantLabel: 'Black',
                title: 'Leather Duffel',
                productId: 'p-2',
                imageUrl: null,
                chips: ['Black'],
                orderedQuantity: 1,
                receivedQuantity: 0,
                lostQuantity: 0,
                extraReceivedQuantity: 0,
                pendingQuantity: 1,
                draftReservedQuantity: 0,
                unitCostText: null,
              },
            ],
          }),
        ]}
        showCosts={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('TOTE-1-BLACK')).toBeNull();
    expect(screen.queryByText('DUF-2-BLACK')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('TOTE-1-BLACK')).toBeTruthy();
    expect(screen.getByText('DUF-2-BLACK')).toBeTruthy();
    // Cost column omitted when the caller cannot see costs.
    expect(screen.queryByText('500.00')).toBeNull();
  });

  it('keeps the group order it was given (the shared purchase order from the server)', () => {
    render(
      <PurchaseDetailLines
        groups={[
          group({ productId: 'p-1', title: 'A Product', baseSku: 'AAA-1', lines: [group().lines[0]!] }),
          group({ productId: 'p-2', title: 'B Product', baseSku: 'BBB-2', lines: [group().lines[0]!] }),
        ]}
        showCosts={false}
      />,
    );
    const headers = screen.getAllByRole('button', { expanded: true }).map((button) => button.textContent ?? '');
    expect(headers.some((text) => text.includes('AAA-1'))).toBe(true);
    expect(headers[0]!.includes('AAA-1')).toBe(true);
    expect(headers[1]!.includes('BBB-2')).toBe(true);
  });
});
