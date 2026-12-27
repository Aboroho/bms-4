import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  CourierLabelSheet,
  createTextMeasure,
  prepareCourierLabel,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { parsePrintDocumentSettings } from '@/features/pos/shared';
import {
  COURIER_LABEL_CELL_INSET_MM,
  courierLabelColumnPercents,
  courierLabelGeometry,
  courierLabelSettingsColumnWeights,
} from '@/features/pos/domain/courier-label-layout';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

const measure = createTextMeasure();

function row(overrides: Partial<CourierInvoicePrintRow> = {}): CourierInvoicePrintRow {
  return {
    id: 'order-1',
    code: 'ORD-1',
    status: 'READY_TO_DISPATCH',
    storeName: 'Main Showroom',
    brandName: 'BMS',
    customerName: 'Rahima Begum',
    customerPhone: '01711223344',
    customerAddress: 'House 12, Road 4, Bogura Sadar',
    courierName: 'Steadfast',
    consignmentId: 'CN-123456789',
    codAmount: '1000.00',
    bookedAt: '2026-12-18T04:30:00.000Z',
    items: [{ sku: 'SHOE-RED-42', quantity: 2, unitPrice: '900.00', lineTotal: '1800.00' }],
    ...overrides,
  };
}

const settingsWith = (patch: Record<string, unknown>) => parsePrintDocumentSettings('courier-label', patch);

function renderLabel(patch: Record<string, unknown>) {
  const settings = settingsWith(patch);
  const prepared = prepareCourierLabel(row(), settings, measure);
  render(<CourierLabelSheet labels={[prepared]} settings={settings} printedAt={new Date('2026-12-19T10:00:00.000Z')} />);
  return { settings, prepared };
}

afterEach(() => cleanup());

describe('courier label customization — preview uses the print configuration', () => {
  it('renders a real semantic table with custom headings, right-aligned numerics and ৳ amounts', () => {
    renderLabel({ skuHeading: 'CODE', priceHeading: 'RATE', qtyHeading: 'NOS', totalHeading: 'AMOUNT', skuColumnWeight: 2 });
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['CODE', 'RATE', 'NOS', 'AMOUNT']);
    const table = document.querySelector('table[data-print-field="itemsTable"]') as HTMLTableElement;
    expect(table).not.toBeNull();
    expect(table.style.tableLayout).toBe('fixed');
    expect(table.style.width).toBe('100%');
    expect(table.querySelectorAll('thead th')).toHaveLength(4);
    expect(table.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(table.querySelectorAll('tbody td')).toHaveLength(4);
    // Numeric alignment matches in header and body; SKU stays left.
    const headers = screen.getAllByRole('columnheader') as HTMLElement[];
    expect(headers[0]!.style.textAlign).toBe('left');
    for (const header of headers.slice(1)) expect(header.style.textAlign).toBe('right');
    const priceCell = screen.getByText('৳ 900') as HTMLElement;
    expect(priceCell.style.textAlign).toBe('right');
    expect(priceCell.style.whiteSpace).toBe('nowrap');
    expect(screen.getByText('৳ 1,800')).toBeTruthy();
  });

  it('sizes every column from the one shared width calculation (custom weights included)', () => {
    const { settings } = renderLabel({ skuColumnWeight: 2 });
    const geometry = courierLabelGeometry(settings);
    const contentWidthPx = (geometry.contentWidthMm / 25.4) * 96;
    const expected = courierLabelColumnPercents(contentWidthPx, courierLabelSettingsColumnWeights(settings));
    const cols = Array.from(document.querySelectorAll('table[data-print-field="itemsTable"] col')) as HTMLElement[];
    expect(cols).toHaveLength(4);
    const percents = cols.map((col) => Number.parseFloat(col.style.width));
    const expectedPercents = [expected.sku, expected.price, expected.quantity, expected.total];
    percents.forEach((percent, index) => expect(percent).toBeCloseTo(expectedPercents[index]!, 2)); // jsdom rounds inline styles
    // Full widths including padding consume the table: percents total 100%.
    expect(Math.abs(percents.reduce((sum, percent) => sum + percent, 0) - 100)).toBeLessThan(0.05);
    expect(percents[0]).toBeGreaterThan(percents[1]! * 5);
  });

  it('renders no table borders, horizontal lines, or a full grid per the setting', () => {
    renderLabel({ tableBorderStyle: 'none' });
    let headerCell = document.querySelector('thead th') as HTMLElement;
    expect(headerCell.style.borderBottom).toBe('');
    expect((document.querySelector('tbody td') as HTMLElement).style.borderBottom).toBe('');
    cleanup();

    renderLabel({ tableBorderStyle: 'horizontal', tableBorderWidthMm: 0.4, tableBorderColor: '#ff0000' });
    headerCell = document.querySelector('thead th') as HTMLElement;
    expect(headerCell.style.borderBottom).toContain('0.4mm');
    expect(headerCell.style.borderBottom).toContain('rgb(255, 0, 0)');
    const bodyCell = document.querySelector('tbody td') as HTMLElement;
    expect(bodyCell.style.borderBottom).toContain('0.4mm');
    // Horizontal mode draws no verticals.
    expect((screen.getAllByRole('columnheader')[1] as HTMLElement).style.borderLeft).toBe('');
    cleanup();

    renderLabel({ tableBorderStyle: 'full' });
    const numericHeader = screen.getAllByRole('columnheader')[1] as HTMLElement;
    expect(numericHeader.style.borderLeft).toContain('solid');
    const lastBodyCell = document.querySelectorAll('tbody td')[3] as HTMLElement;
    expect(lastBodyCell.style.borderRight).toContain('solid');
    expect(lastBodyCell.style.borderBottom).toContain('solid');
  });

  it('gives every header and body cell the same balanced inset in all border styles', () => {
    const inset = `${COURIER_LABEL_CELL_INSET_MM}mm`;
    for (const tableBorderStyle of ['none', 'horizontal', 'full'] as const) {
      renderLabel({ tableBorderStyle });
      const headers = screen.getAllByRole('columnheader') as HTMLElement[];
      const cells = Array.from(document.querySelectorAll('tbody td')) as HTMLElement[];
      expect(headers).toHaveLength(4);
      expect(cells).toHaveLength(4);
      headers.forEach((cell, column) => {
        expect(cell.style.paddingLeft).toBe(inset);
        expect(cell.style.paddingRight).toBe(inset);
        // Header and its body column share alignment exactly.
        expect(cell.style.textAlign).toBe(cells[column]!.style.textAlign);
        expect(cells[column]!.style.paddingLeft).toBe(inset);
        expect(cells[column]!.style.paddingRight).toBe(inset);
      });
      expect(headers[0]!.style.textAlign).toBe('left');
      headers.slice(1).forEach((cell) => expect(cell.style.textAlign).toBe('right'));
      // The final total-price cell keeps right-side spacing from its border.
      expect(cells[3]!.style.paddingRight).toBe(inset);
      cleanup();
    }
  });

  it('shows the brand image grayscaled when configured and nothing when the URL is blank', () => {
    renderLabel({ showLogo: true, logoUrl: 'https://example.test/logo.png', logoGrayscale: true });
    const logo = document.querySelector('[data-print-field="logo"]') as HTMLImageElement;
    expect(logo).not.toBeNull();
    expect(logo.style.filter).toContain('grayscale');
    cleanup();

    renderLabel({ showLogo: true, logoUrl: '   ' });
    expect(document.querySelector('[data-print-field="logo"]')).toBeNull();
  });

  it('hides the printed-on footer entirely when disabled, keeping one copy otherwise', () => {
    renderLabel({ showPrintedOn: false });
    expect(document.querySelector('[data-print-field="printedOn"]')).toBeNull();
    cleanup();

    renderLabel({});
    const footers = document.querySelectorAll('[data-print-field="printedOn"]');
    expect(footers).toHaveLength(1);
    expect((footers[0] as HTMLElement).style.textAlign).toBe('right');
  });
});
