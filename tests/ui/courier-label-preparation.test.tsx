import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import {
  CourierLabelItemsTable,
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
    bookedAt: '2026-12-18T04:30:00.000Z',
    items: [
      { sku: 'SHOE-RED-42', quantity: 2, unitPrice: '900.00', lineTotal: '1800.00' },
      { sku: 'BAG-BLK-01', quantity: 1, unitPrice: '500.00', lineTotal: '500.00' },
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
      unitPrice: '600.00',
      lineTotal: `${(index + 1) * 600}.00`,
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
      unitPrice: '600.00',
      lineTotal: `${(index + 1) * 600}.00`,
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

  it('shows the booked date beneath the order number and the printed date in the bottom-right footer', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);

    const bookedAt = document.querySelector('[data-print-field="bookedAt"]');
    const printedOn = document.querySelector('[data-print-field="printedOn"]');
    expect(bookedAt?.textContent).toContain('Booked 18 Dec 2026');
    expect(printedOn?.textContent).toContain('Printed 19 Dec 2026');
    // Booked sits beneath the order number; printed-on is the label footer,
    // right-aligned at the physical bottom — not part of the dates line.
    const dates = document.querySelector('[data-print-field="dates"]');
    const orderCode = document.querySelector('[data-print-field="orderCode"]');
    expect(dates?.previousElementSibling).toBe(orderCode);
    expect(dates?.textContent).not.toContain('Printed');
    expect((printedOn as HTMLElement).style.textAlign).toBe('right');
    const page = document.querySelector('[data-testid="courier-label-page"]')!;
    expect(page.lastElementChild).toBe(printedOn);
    // A booking date that is missing (legacy consignment) hides the booked
    // line but the printed-on footer still shows.
    cleanup();
    const legacy = prepareCourierLabel(row({ bookedAt: null }), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[legacy]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    expect(document.querySelector('[data-print-field="bookedAt"]')).toBeNull();
    expect(document.querySelector('[data-print-field="printedOn"]')?.textContent).toContain('Printed 19 Dec 2026');
  });

  it('prints every item on its own row under SKU | PRICE | QTY | TOTAL PRICE with whole-integer money', () => {
    render(
      <CourierLabelItemsTable
        settings={courier}
        items={[
          { sku: 'SHOE-RED-42', quantity: 2, unitPrice: '900.00', lineTotal: '1800.00' },
          { sku: 'BAG-BLK-01', quantity: 1, unitPrice: '499.60', lineTotal: '499.60' },
        ]}
      />,
    );
    const header = screen.getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(header).toEqual(['SKU', 'PRICE', 'QTY', 'TOTAL PRICE']);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    // Monetary cells carry the ৳ sign, whole-rounded for display only.
    expect(rows[0]!.textContent).toBe('SHOE-RED-42৳ 9002৳ 1,800');
    // Fractional stored amounts round half-up for display only.
    expect(rows[1]!.textContent).toBe('BAG-BLK-01৳ 5001৳ 500');
  });

  it('renders COD as a whole integer on the label', () => {
    const prepared = prepareCourierLabel(row({ codAmount: '1250.50' }), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const cod = document.querySelector('[data-print-field="cod"]');
    expect(cod?.textContent).toContain('৳ 1,251');
    expect(cod?.textContent).not.toContain('.50');
  });

  it('prepares the identical layout for a single label and for the same order inside a bulk job', () => {
    const single = prepareCourierLabel(row(), courier, createTextMeasure());
    const bulk = [prepareCourierLabel(row({ id: 'other', code: 'ORD-OTHER', consignmentId: 'CN-OTHER' }), courier, createTextMeasure()), single];
    // The bulk flow renders the same prepared objects through the same sheet:
    // identical input + settings must produce byte-identical layout output.
    const singleAgain = prepareCourierLabel(row(), courier, createTextMeasure());
    expect(singleAgain.pages).toEqual(single.pages);
    expect(singleAgain.barcode).toEqual(single.barcode);
    expect(bulk[1]).toBe(single);
    render(<CourierLabelSheet labels={[single]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const singleHtml = document.querySelector('[data-testid="courier-label-page"]')!.innerHTML;
    cleanup();
    render(<CourierLabelSheet labels={bulk} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const bulkPages = screen.getAllByTestId('courier-label-page');
    expect(bulkPages[1]!.innerHTML).toBe(singleHtml);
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
