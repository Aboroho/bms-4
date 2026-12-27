import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  COURIER_LABEL_PRINT_CSS,
  CourierLabelSheet,
  createTextMeasure,
  courierLabelPageElements,
  prepareCourierLabel,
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

describe('courier label preview separation', () => {
  it('renders each label page in its own preview container with screen-only decoration', () => {
    const a = prepareCourierLabel(row({ id: 'a', code: 'ORD-A', consignmentId: 'CN-A' }), courier, createTextMeasure());
    const b = prepareCourierLabel(row({ id: 'b', code: 'ORD-B', consignmentId: 'CN-B' }), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[a, b]} settings={courier} preview />);

    const preview = screen.getByTestId('courier-label-preview');
    expect(preview).toBeInTheDocument();
    // Consecutive labels are separate articles inside the preview container.
    const pages = preview.querySelectorAll('article.courier-label-page');
    expect(pages).toHaveLength(2);
    // Screen-only decoration is scoped to @media screen and removed for print.
    const css = document.querySelector('[data-print-document="courier-label"] style')?.textContent ?? '';
    expect(css).toContain('@media screen');
    expect(css).toContain('.courier-label-preview');
    expect(css).toMatch(/@media print[\s\S]*\.courier-label-preview\s*\{\s*display:\s*block/);
    // A preview never injects a physical @page rule into the app document.
    expect(css).not.toContain('@page');
  });

  it('keeps the print sheet free of preview decoration and carries the one @page rule', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    expect(screen.queryByTestId('courier-label-preview')).not.toBeInTheDocument();
    const css = document.querySelector('[data-print-document="courier-label"] style')?.textContent ?? '';
    expect(css).toContain('@page');
    expect(css).toContain('size: 100mm 50mm');
    expect(css).toContain('margin: 0');
    // Exactly one @page rule in the document.
    expect(css.match(/@page/g)).toHaveLength(1);
    // Every page retains its exact configured millimetre dimensions in both modes.
    const page = screen.getByTestId('courier-label-page');
    expect(page.style.width).toBe('100mm');
    expect(page.style.height).toBe('50mm');
  });

  it('strips gaps, shadows and preview backgrounds in print media', () => {
    expect(COURIER_LABEL_PRINT_CSS).toMatch(/@media print[\s\S]*box-shadow:\s*none/);
    expect(COURIER_LABEL_PRINT_CSS).toMatch(/@media print[\s\S]*background:\s*transparent/);
    // Chunk seams get a page break so a large job never merges or blanks pages.
    expect(COURIER_LABEL_PRINT_CSS).toContain('.print-chunk + .print-chunk > .courier-label-page:first-child');
  });
});

describe('courier label physical layout', () => {
  it('keeps the courier block in the same single column when the barcode is disabled', () => {
    const settings = { ...courier, showBarcode: false };
    const prepared = prepareCourierLabel(row(), settings, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={settings} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);

    const header = document.querySelector<HTMLElement>('[data-print-field="recipient-block"]')!;
    // ONE column — the courier block cannot fall into an implicit second grid row.
    expect(header.style.display).toBe('flex');
    expect(header.style.flexDirection).toBe('column');
    expect(header.style.gridTemplateColumns).toBeFalsy();
    // Both blocks are present inside the header.
    expect(header.querySelector('[data-print-field="recipient"]')).not.toBeNull();
    expect(header.querySelector('[data-print-field="courier-block"]')).not.toBeNull();
    // No barcode element is rendered, and no half-width column is reserved.
    expect(document.querySelector('[data-print-field="barcode"]')).toBeNull();
    expect(document.querySelector('[data-print-field="bottom-barcode-block"]')).toBeNull();
  });

  it('keeps the courier block stacked when the barcode is at the bottom, and reserves its exact block', () => {
    const settings = { ...courier, barcodePosition: 'bottom' as const, barcodeHeightMm: 10, barcodeMarginMm: 1.5, barcodeShowValue: true };
    const prepared = prepareCourierLabel(row(), settings, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={settings} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);

    const header = document.querySelector<HTMLElement>('[data-print-field="recipient-block"]')!;
    expect(header.style.flexDirection).toBe('column');
    const bottom = document.querySelector<HTMLElement>('[data-print-field="bottom-barcode-block"]')!;
    expect(bottom).not.toBeNull();
    // Reserved block = margin + bar height + value line, exactly as paginated.
    const reserved = Number.parseFloat(bottom.style.height);
    expect(reserved).toBeGreaterThanOrEqual(11.5);
    expect(bottom.querySelector('[data-print-field="barcode"]')).not.toBeNull();
  });

  it('uses two real header columns when the barcode is enabled on the right', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const header = document.querySelector<HTMLElement>('[data-print-field="recipient-block"]')!;
    expect(header.style.display).toBe('grid');
    expect(header.style.gridTemplateColumns).toContain('minmax(0px, 1fr) minmax(0px, 1fr)');
    expect(header.querySelector('[data-print-field="barcode"]')).not.toBeNull();
  });

  it('renders the items table at the configured font size', () => {
    const settings = { ...courier, itemsFontSizePt: 6.5 };
    const prepared = prepareCourierLabel(row(), settings, createTextMeasure());
    expect(prepared.pages[0]!.fontSizePt).toBe(6.5);
    render(<CourierLabelSheet labels={[prepared]} settings={settings} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const body = document.querySelector<HTMLElement>('[data-print-field="itemsBody"]')!;
    expect(body.style.fontSize).toBe('6.5pt');
    expect(body.style.overflow).toBe('hidden');
    // The body height is explicit — the same number the pagination used.
    expect(Number.parseFloat(body.style.height)).toBeGreaterThan(0);
  });

  it('does not push the item list halfway down a short label', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const header = document.querySelector<HTMLElement>('[data-print-field="recipient-block"]')!;
    const headerMm = Number.parseFloat(header.style.height);
    // Content height is 46mm (50mm label − 2×2mm safe margins); the old 60%
    // reservation alone would have consumed 27.6mm before any content.
    expect(headerMm).toBeLessThan(46 * 0.6);
    expect(headerMm).toBeCloseTo(prepared.headerHeightMm, 2); // jsdom rounds inline styles
    // The item table follows immediately (only the configured top gap between).
    const items = document.querySelector<HTMLElement>('[data-print-field="items"]')!;
    expect(items).not.toBeNull();
    expect(items.style.paddingTop).toBe(`${courier.itemsTopGapMm}mm`);
    expect(document.querySelector('table[data-print-field="itemsTable"]')).not.toBeNull();
  });

  it('renders the header at the measured height the layout engine used', () => {
    const prepared = prepareCourierLabel(row(), courier, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={courier} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    const header = document.querySelector<HTMLElement>('[data-print-field="recipient-block"]')!;
    expect(Number.parseFloat(header.style.height)).toBeCloseTo(prepared.headerHeightMm, 2); // jsdom rounds inline styles
  });

  it('renders no elements for hidden recipient fields', () => {
    const settings = { ...courier, showCustomerName: false, showPhone: false, showAddress: false, showOrderCode: false, showBrand: false };
    const prepared = prepareCourierLabel(row(), settings, createTextMeasure());
    render(<CourierLabelSheet labels={[prepared]} settings={settings} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
    for (const field of ['customerName', 'phone', 'address', 'orderCode', 'brand']) {
      expect(document.querySelector(`[data-print-field="${field}"]`)).toBeNull();
    }
  });

  it('produces identical page elements for a single job and the same label inside a bulk job', () => {
    const printedAt = new Date('2026-12-19T10:00:00.000Z');
    const single = prepareCourierLabel(row(), courier, createTextMeasure());
    const other = prepareCourierLabel(row({ id: 'other', code: 'ORD-OTHER', consignmentId: 'CN-OTHER' }), courier, createTextMeasure());

    const singleHost = document.createElement('div');
    document.body.appendChild(singleHost);
    const bulkHost = document.createElement('div');
    document.body.appendChild(bulkHost);
    const rootSingle = createRoot(singleHost);
    const rootBulk = createRoot(bulkHost);
    flushSync(() => rootSingle.render(React.createElement(React.Fragment, null, courierLabelPageElements([single], courier, printedAt))));
    flushSync(() => rootBulk.render(React.createElement(React.Fragment, null, courierLabelPageElements([other, single], courier, printedAt))));
    const singleHtml = singleHost.innerHTML;
    const bulkPages = bulkHost.querySelectorAll('article.courier-label-page');
    expect(bulkPages).toHaveLength(2);
    expect(bulkPages[1]!.outerHTML).toBe(singleHtml);
    rootSingle.unmount();
    rootBulk.unmount();
    singleHost.remove();
    bulkHost.remove();
  });
});
