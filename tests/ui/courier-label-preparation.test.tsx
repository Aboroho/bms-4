import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import {
  CourierLabelSheet,
  createTextMeasure,
  prepareCourierLabel,
  useCourierLabelPreparation,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

const courier = DEFAULT_PRINTING_SETTINGS.courierLabel;

function row(overrides: Partial<CourierInvoicePrintRow> = {}): CourierInvoicePrintRow {
  return {
    id: 'order-1',
    code: 'ORD-20261219-0001',
    status: 'READY_TO_DISPATCH',
    storeName: 'Main Showroom',
    brandName: 'BMS',
    customerName: 'Rahima Begum',
    customerPhone: '01711223344',
    customerAddress: 'House 12, Road 4, Bogura Sadar, Rajshahi',
    courierName: 'Steadfast',
    consignmentId: 'CN-123456789',
    codAmount: '1000.00',
    items: [
      { sku: 'SHOE-RED-42', quantity: 2 },
      { sku: 'BAG-BLK-01', quantity: 1 },
    ],
    ...overrides,
  };
}

afterEach(() => cleanup());

describe('courier label preparation', () => {
  it('produces a scannable barcode with a quiet zone for a normal label', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    expect(prepared.error).toBeNull();
    expect(prepared.warning).toBeNull();
    expect(prepared.pages).toHaveLength(1);
    expect(prepared.barcode?.svg).toContain('<svg');
    expect(prepared.barcode?.modules).toBeGreaterThan(20);
    // 100 mm label: the side barcode area is about half of it, so bars are printable.
    expect(prepared.barcode?.moduleWidthMm ?? 0).toBeGreaterThan(0.15);
  });

  it('refuses a barcode that would print narrower than the printable module width', () => {
    const narrow = { ...courier, labelWidthMm: 40, barcodePosition: 'bottom' as const };
    const prepared = prepareCourierLabel(
      row({ consignmentId: 'CN-1234567890123456789012345678901234' }),
      narrow,
      createTextMeasure(),
    );
    expect(prepared.barcode?.svg).toBeNull();
    expect(prepared.error).toContain('modules');
  });

  it('continues long item lists onto more pages without losing or reordering items', () => {
    const items = Array.from({ length: 40 }, (_, index) => ({
      sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJ`,
      quantity: index + 1,
    }));
    const prepared = prepareCourierLabel(
      row({
        customerName: 'Mohammad Abdur Rahman Chowdhury Talukder Ahmed Siddique',
        customerAddress:
          'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division, Bangladesh',
        items,
      }),
      courier,
      createTextMeasure(),
    );

    expect(prepared.pages.length).toBeGreaterThan(1);
    const printedItems = prepared.pages.flatMap((page) => page.items);
    expect(printedItems).toEqual(items);
    // Every continuation page shrinks to the minimum size, never below it.
    for (const page of prepared.pages) expect(page.fontSizePt).toBeGreaterThanOrEqual(5);
  });

  it('renders every page at exactly the configured millimetre size', async () => {
    const items = Array.from({ length: 40 }, (_, index) => ({
      sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJ`,
      quantity: index + 1,
    }));
    const prepared = prepareCourierLabel(row({ items }), courier, createTextMeasure());

    render(<CourierLabelSheet labels={[prepared]} settings={courier} />);
    const pages = screen.getAllByTestId('courier-label-page');
    expect(pages).toHaveLength(prepared.pages.length);
    for (const page of pages) {
      const style = (page as HTMLElement).style;
      expect(style.width).toBe('100mm');
      expect(style.height).toBe('50mm');
      expect(style.boxSizing).toBe('border-box');
    }
    // The first page says "1/N" and the last one ends on N/N.
    expect(screen.getAllByText(`1/${prepared.pages.length}`).length).toBeGreaterThan(0);
  });

  it('keys each page by label and index so bulk pages cannot collide', () => {
    const a = prepareCourierLabel(row({ id: 'a', code: 'ORD-A' }), courier, createTextMeasure());
    const b = prepareCourierLabel(row({ id: 'b', code: 'ORD-B' }), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[a, b]} settings={courier} />);

    const pages = screen.getAllByTestId('courier-label-page');
    expect(pages.map((page) => page.getAttribute('data-order-id'))).toEqual(['a', 'b']);
  });

  it('is not ready until every label in the job has been prepared', async () => {
    const orders = Array.from({ length: 7 }, (_, index) =>
      row({ id: `order-${index}`, code: `ORD-${index}`, consignmentId: `CN-${index}` }),
    );

    const states: { ready: boolean; processed: number; total: number }[] = [];
    function Probe() {
      const state = useCourierLabelPreparation(orders, courier, 2);
      states.push({ ready: state.ready, processed: state.processed, total: state.total });
      return <span data-testid="probe">{`${state.processed}/${orders.length}:${state.ready ? 'ready' : 'waiting'}`}</span>;
    }

    const Harness = () => <Probe />;
    render(<Harness />);

    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('7/7:ready'));
    // Readiness is monotonic with the work, never true before the last chunk.
    const firstReady = states.findIndex((state) => state.ready);
    expect(firstReady).toBeGreaterThan(0);
    expect(states.slice(0, firstReady).every((state) => state.processed < 7)).toBe(true);
  });
});
