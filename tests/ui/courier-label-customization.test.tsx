import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  CourierLabelSheet,
  createTextMeasure,
  prepareCourierLabel,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { parsePrintDocumentSettings } from '@/features/pos/shared';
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
  it('applies custom column headings and weights, right-aligned numerics with ৳ amounts', () => {
    renderLabel({ skuHeading: 'CODE', priceHeading: 'RATE', qtyHeading: 'NOS', totalHeading: 'AMOUNT', skuColumnWeight: 2 });
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['CODE', 'RATE', 'NOS', 'AMOUNT']);
    const priceCell = screen.getByText('৳ 900');
    expect(priceCell.style.textAlign).toBe('right');
    expect(screen.getByText('৳ 1,800')).toBeTruthy();
    const firstRow = document.querySelector('[role="row"]:nth-child(2)') as HTMLElement;
    expect(firstRow.style.gridTemplateColumns).toContain('2fr');
  });

  it('renders no table borders, horizontal lines, or a full grid per the setting', () => {
    const { cleanup: c1 } = { cleanup };
    renderLabel({ tableBorderStyle: 'none' });
    let header = document.querySelector('[role="columnheader"]')!.parentElement as HTMLElement;
    expect(header.style.borderBottom).toBe('');
    cleanup();

    renderLabel({ tableBorderStyle: 'horizontal', tableBorderWidthMm: 0.4, tableBorderColor: '#ff0000' });
    header = document.querySelector('[role="columnheader"]')!.parentElement as HTMLElement;
    expect(header.style.borderBottom).toContain('0.4mm');
    expect(header.style.borderBottom).toContain('rgb(255, 0, 0)');
    cleanup();

    renderLabel({ tableBorderStyle: 'full' });
    const numericHeader = screen.getAllByRole('columnheader')[1] as HTMLElement;
    expect(numericHeader.style.borderLeft).toContain('solid');
    void c1;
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
