/**
 * Browser-side fixture for `scripts/print-verify/courier-labels-pdf.mjs`.
 *
 * Bundled with esbuild and evaluated inside real Chromium. It renders the
 * ACTUAL courier-label print document — the same `CourierLabelSheet`,
 * `prepareCourierLabel`, `buildPrintShellHtml` and `mountPagesInChunks` code
 * the application uses — and returns full standalone HTML plus the expected
 * physical page count so the Node side can print to PDF and inspect it.
 */
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  CourierLabelSheet,
  CourierLabelPrintShell,
  createTextMeasure,
  courierLabelPageElements,
  prepareCourierLabel,
  type PreparedCourierLabel,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { buildPrintShellHtml, mountPagesInChunks } from '@/features/pos/ui/components/printing/print-document';
import { printPageCss } from '@/features/pos/domain/print-documents';
import { DEFAULT_PRINTING_SETTINGS, type CourierLabelSettings } from '@/features/pos/shared';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

type ScenarioResult = { html: string; expectedPages: number; widthMm: number; heightMm: number };

function row(index: number, overrides: Partial<CourierInvoicePrintRow> = {}): CourierInvoicePrintRow {
  return {
    id: `order-${index}`,
    code: `ORD-20261219-${String(index).padStart(4, '0')}`,
    status: 'READY_TO_DISPATCH',
    storeName: 'Main Showroom',
    brandName: 'BMS',
    customerName: 'Rahima Begum',
    customerPhone: '01711223344',
    customerAddress: 'House 12, Road 4, Bogura Sadar, Rajshahi',
    courierName: 'Steadfast',
    consignmentId: `SF-${78000000 + index}`,
    codAmount: '1250.00',
    bookedAt: '2026-12-18T04:30:00.000Z',
    items: [
      { sku: 'SHOE-RED-42', quantity: 2, unitPrice: '900.00', lineTotal: '1800.00' },
      { sku: 'SOCK-WHT-F', quantity: 1, unitPrice: '350.00', lineTotal: '350.00' },
    ],
    ...overrides,
  };
}

function longItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    sku: `LONG-SKU-${String(index + 1).padStart(3, '0')}-ABCDEFGHIJ`,
    quantity: index + 1,
    unitPrice: '600.00',
    lineTotal: `${(index + 1) * 600}.00`,
  }));
}

function prepare(rows: CourierInvoicePrintRow[], settings: CourierLabelSettings): PreparedCourierLabel[] {
  // Real canvas measurement in real Chromium — the exact production path.
  const measure = createTextMeasure();
  return rows.map((order) => prepareCourierLabel(order, settings, measure, new Date('2026-12-19T10:00:00.000Z')));
}

/** Builds the standalone print HTML for a scenario (static sheet render). */
export function buildCourierLabelPrintHtml(scenario: string): ScenarioResult {
  const base = DEFAULT_PRINTING_SETTINGS.courierLabel;
  let settings: CourierLabelSettings = base;
  let rows: CourierInvoicePrintRow[] = [row(1)];

  switch (scenario) {
    case 'single':
      break;
    case 'three':
      rows = [row(1), row(2, { code: 'ORD-20261219-0002' }), row(3, { code: 'ORD-20261219-0003' })];
      break;
    case 'continuation':
      rows = [row(1, { items: longItems(40) })];
      break;
    case 'custom-size-bottom-barcode':
      settings = {
        ...base,
        labelWidthMm: 150,
        labelHeightMm: 100,
        barcodePosition: 'bottom',
        barcodeHeightMm: 12,
        barcodeMarginMm: 2,
        barcodeShowValue: true,
        fontFamily: 'mono',
        borderWidthMm: 0.5,
      };
      rows = [
        row(1, {
          customerName: 'Mohammad Abdur Rahman Chowdhury Talukder',
          customerAddress:
            'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division, Bangladesh',
          items: longItems(6),
        }),
      ];
      break;
    case 'barcode-disabled':
      settings = { ...base, showBarcode: false };
      rows = [row(1)];
      break;
    case 'bulk-60':
      rows = Array.from({ length: 60 }, (_, index) => row(index + 1));
      break;
    default:
      throw new Error(`Unknown scenario: ${scenario}`);
  }

  const labels = prepare(rows, settings);
  const expectedPages = labels.reduce((total, label) => total + label.pages.length, 0);

  // The same shell the application's print iframe uses, with the sheet markup.
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  flushSync(() => {
    root.render(
      React.createElement(CourierLabelSheet, {
        labels,
        settings,
        printedAt: new Date('2026-12-19T10:00:00.000Z'),
      }),
    );
  });
  const body = host.innerHTML;
  root.unmount();
  host.remove();

  const html = buildPrintShellHtml({
    title: `verify-${scenario}`,
    pageCss: printPageCss('courier-label', settings),
  }).replace('<body></body>', `<body>${body}</body>`);

  return { html, expectedPages, widthMm: settings.labelWidthMm, heightMm: settings.labelHeightMm };
}

/**
 * Builds the document through the CHUNKED mounting path used for large jobs:
 * shell rendered once, pages mounted progressively in bounded chunks with
 * `.print-chunk` wrappers — exactly `printDocumentChunked`'s DOM, without
 * invoking the native dialog.
 */
export async function buildCourierLabelChunkedDocument(
  count: number,
): Promise<{ expectedPages: number; widthMm: number; heightMm: number }> {
  const settings = DEFAULT_PRINTING_SETTINGS.courierLabel;
  const rows = Array.from({ length: count }, (_, index) => row(index + 1));
  const labels = prepare(rows, settings);
  const expectedPages = labels.reduce((total, label) => total + label.pages.length, 0);

  document.head.innerHTML = `<title>verify-chunked-${count}</title><style>${printPageCss('courier-label', settings)}
    html, body { margin: 0; padding: 0; background: #ffffff; } body { print-color-adjust: exact; } * { box-sizing: border-box; }</style>`;
  document.body.innerHTML = '';

  const shellHost = document.createElement('div');
  document.body.appendChild(shellHost);
  const shellRoot = createRoot(shellHost);
  flushSync(() => {
    shellRoot.render(React.createElement(CourierLabelPrintShell, { settings }));
  });
  const container = document.querySelector('[data-print-document]')!;
  await mountPagesInChunks({
    doc: document,
    container,
    pages: courierLabelPageElements(labels, settings, new Date('2026-12-19T10:00:00.000Z')),
    view: window,
  });
  return { expectedPages, widthMm: settings.labelWidthMm, heightMm: settings.labelHeightMm };
}

(window as unknown as Record<string, unknown>).__courierLabelVerify = {
  buildCourierLabelPrintHtml,
  buildCourierLabelChunkedDocument,
};
