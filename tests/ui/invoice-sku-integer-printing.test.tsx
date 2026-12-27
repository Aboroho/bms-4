import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NormalInvoiceDocument } from '@/features/pos/ui/components/print-documents/normal-invoice-document';
import { ThermalInvoiceDocument } from '@/features/pos/ui/components/print-documents/thermal-invoice-document';
import { defaultPrintDocumentSettings, parsePrintDocumentSettings } from '@/features/pos/shared';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';

/*
 * Both invoices print the SKU alone in the item list (never the product
 * title or variant, even when legacy saved settings asked for them), and
 * every printed monetary value is a whole integer — display rounding only,
 * the stored snapshot strings never change.
 */
const invoice: OrderInvoiceViewModel = {
  orderId: 'order-1',
  code: 'INV-1',
  channel: 'FACEBOOK',
  createdAt: '2026-12-19T04:30:00.000Z',
  orderDate: '2026-12-19',
  store: { name: 'Main Showroom', address: null, phone: null, code: 'MAIN' },
  customer: { name: 'Rahima Begum', phone: '01711223344', altPhone: null, address: null, district: null, upazila: null },
  cashierName: null,
  items: [
    {
      id: 'line-1',
      sku: 'TS-02-BLACK-39',
      name: 'Premium Polo Shirt',
      variantLabel: 'Black / 39',
      quantity: 2,
      unitPrice: '1200.50',
      discountType: 'FIXED',
      discountValue: '100.25',
      lineDiscount: '100.25',
      lineTotal: '2300.75',
    },
    {
      id: 'line-2',
      sku: '',
      name: 'Mystery Item',
      variantLabel: null,
      quantity: 1,
      unitPrice: '999.49',
      discountType: null,
      discountValue: null,
      lineDiscount: '0.00',
      lineTotal: '999.49',
    },
  ],
  grossAmount: '3400.49',
  lineDiscountTotal: '100.25',
  orderDiscountType: null,
  orderDiscountValue: null,
  orderDiscountAmount: '0.00',
  deliveryCharge: '60.50',
  customerCollectable: '3360.74',
  amountPaid: '0.00',
  collectedAmount: '0.00',
  refundedAmount: '0.00',
  outstandingAmount: '3360.74',
  changeAmount: '0.00',
  courierCollectableAmount: '3360.74',
  isInStore: false,
  status: 'CONFIRMED',
  paymentStatus: 'UNPAID',
};

afterEach(() => cleanup());

function expectSkuOnlyAndIntegers(container: HTMLElement) {
  const text = container.textContent ?? '';
  // SKU only: no product names, no variant labels anywhere on the paper.
  expect(text).toContain('TS-02-BLACK-39');
  expect(text).not.toContain('Premium Polo Shirt');
  expect(text).not.toContain('Black / 39');
  expect(text).not.toContain('Mystery Item');
  // Blank SKU falls back to the em-dash placeholder.
  expect(text).toContain('—');
  // Integer money everywhere: half-up display rounding, no decimals.
  expect(text).not.toMatch(/\d\.\d\d/);
  expect(text).toContain('৳1,201'); // unit price 1200.50 rounds half-up
  expect(text).toContain('৳2,301'); // line total 2300.75
  expect(text).toContain('৳999'); // 999.49 rounds down
  expect(text).toContain('৳3,400'); // subtotal 3400.49
  expect(text).toContain('৳3,361'); // total payable / COD 3360.74
}

describe('invoice item list prints SKU only with integer money', () => {
  it('normal invoice: SKU cells, SKU heading, integer amounts', () => {
    const settings = defaultPrintDocumentSettings('normal-invoice');
    const { container } = render(<NormalInvoiceDocument invoice={invoice} settings={settings} />);
    expectSkuOnlyAndIntegers(container);
    const headings = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headings).toContain('SKU');
    expect(headings).not.toContain('Item');
    const skuCells = container.querySelectorAll('[data-print-field="itemSku"]');
    expect(skuCells).toHaveLength(2);
    expect(skuCells[0]!.textContent).toBe('TS-02-BLACK-39');
    expect(skuCells[1]!.textContent).toBe('—');
  });

  it('thermal invoice: SKU cells, SKU heading, integer amounts', () => {
    const settings = defaultPrintDocumentSettings('thermal-invoice');
    const { container } = render(<ThermalInvoiceDocument invoice={invoice} settings={settings} />);
    expectSkuOnlyAndIntegers(container);
    const headings = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent);
    expect(headings).toContain('SKU');
    expect(screen.getAllByText('TS-02-BLACK-39')).toHaveLength(1);
  });

  it('legacy saved settings that hide the SKU / show the variant cannot bring titles back', () => {
    const thermal = parsePrintDocumentSettings('thermal-invoice', {
      itemsShowSku: false,
      itemsShowVariant: true,
    } as never);
    expect((thermal as unknown as Record<string, unknown>).itemsShowSku).toBeUndefined();
    expect((thermal as unknown as Record<string, unknown>).itemsShowVariant).toBeUndefined();
    const { container, unmount } = render(<ThermalInvoiceDocument invoice={invoice} settings={thermal} />);
    expectSkuOnlyAndIntegers(container);
    unmount();

    const normal = parsePrintDocumentSettings('normal-invoice', {
      itemsShowSku: false,
      itemsShowVariant: true,
    } as never);
    const second = render(<NormalInvoiceDocument invoice={invoice} settings={normal} />);
    expect(second.container.textContent).not.toContain('Premium Polo Shirt');
    expect(second.container.textContent).toContain('TS-02-BLACK-39');
  });

  it('defaults both invoice item headings to SKU', () => {
    expect(defaultPrintDocumentSettings('thermal-invoice').labels.item).toBe('SKU');
    expect(defaultPrintDocumentSettings('normal-invoice').labels.item).toBe('SKU');
  });
});
