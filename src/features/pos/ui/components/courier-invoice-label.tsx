'use client';

import * as React from 'react';
import JsBarcode from 'jsbarcode';
import { ArrowLeft, Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { InvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';
import {
  formatCourierLabelItems,
  layoutCourierLabelItems,
} from '@/features/pos/domain/courier-label-layout';

function useCourierLabelLayout(order: CourierInvoicePrintRow, settings: InvoiceSettings) {
  const [layout, setLayout] = React.useState<ReturnType<typeof layoutCourierLabelItems> | null>(null);

  React.useEffect(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const next = layoutCourierLabelItems(
      order.items,
      settings.courierLabelWidthMm,
      settings.courierLabelHeightMm,
      (text, fontSizePt) => {
        if (!context) return text.length * fontSizePt * 0.55;
        context.font = `${fontSizePt * 96 / 72}px Arial, sans-serif`;
        return context.measureText(text).width;
      },
    );
    setLayout(next);
  }, [order.items, settings.courierLabelWidthMm, settings.courierLabelHeightMm]);

  return layout;
}

function Code128Barcode({ value }: { value: string }) {
  const svg = React.useRef<SVGSVGElement>(null);
  const [error, setError] = React.useState(false);

  React.useEffect(() => {
    const element = svg.current;
    if (!element) return;
    setError(false);
    try {
      JsBarcode(element, value, {
        format: 'CODE128',
        width: 1,
        height: 32,
        displayValue: false,
        margin: 0,
        background: '#ffffff',
        lineColor: '#000000',
      });
    } catch {
      element.replaceChildren();
      setError(true);
    }
  }, [value]);

  return (
    <div className="courier-label-barcode-wrap" aria-label={`Code 128 barcode for ${value}`}>
      <svg ref={svg} className="courier-label-barcode" role="img" aria-label={`Barcode ${value}`} />
      {error ? <span className="courier-label-barcode-error">Barcode unavailable for this consignment ID</span> : null}
    </div>
  );
}

function CourierLabelPage({
  order,
  settings,
  items,
  fontSizePt,
  pageNumber,
  pageCount,
}: {
  order: CourierInvoicePrintRow;
  settings: InvoiceSettings;
  items: CourierInvoicePrintRow['items'];
  fontSizePt: number;
  pageNumber: number;
  pageCount: number;
}) {
  const width = settings.courierLabelWidthMm;
  const height = settings.courierLabelHeightMm;
  const innerHeight = Math.max(1, height - 4);

  return (
    <article
      className="courier-label-page"
      data-testid="courier-invoice-label"
      data-order-code={order.code}
      style={{ width: `${width}mm`, height: `${height}mm`, padding: '2mm' }}
    >
      <div className="courier-label-inner">
        <div className="courier-label-header" style={{ flexBasis: `${innerHeight * 0.52}mm` }}>
          <section className="courier-label-left">
            <div className="courier-label-brand">{order.brandName || settings.businessName || order.storeName}</div>
            <div className="courier-label-order">{order.code}</div>
            <div className="courier-label-customer">{order.customerName}</div>
            <div className="courier-label-phone">{order.customerPhone || 'Phone not provided'}</div>
            <div className="courier-label-address">{order.customerAddress || 'Delivery address not provided'}</div>
          </section>
          <section className="courier-label-right">
            <div className="courier-label-courier-row">
              <strong className="courier-label-courier">{order.courierName}</strong>
              <span className="courier-label-page-count">{pageNumber}/{pageCount}</span>
            </div>
            <div className="courier-label-consignment">{order.consignmentId}</div>
            <Code128Barcode value={order.consignmentId} />
            <div className="courier-label-cod">
              <span>COD</span>
              <strong>{Number(order.codAmount) > 0 ? `৳ ${Number(order.codAmount).toFixed(2)}` : 'Prepaid'}</strong>
            </div>
          </section>
        </div>
        <section className="courier-label-items">
          <div className="courier-label-items-heading">ITEMS</div>
          <div className="courier-label-item-flow" style={{ fontSize: `${fontSizePt}pt` }}>
            {items.length === 0 ? 'No line items' : formatCourierLabelItems(items)}
          </div>
        </section>
      </div>
    </article>
  );
}

export function CourierInvoiceLabelPages({
  order,
  settings,
  onLayoutReady,
}: {
  order: CourierInvoicePrintRow;
  settings: InvoiceSettings;
  onLayoutReady?: (orderId: string) => void;
}) {
  const layout = useCourierLabelLayout(order, settings);

  React.useEffect(() => {
    if (layout) onLayoutReady?.(order.id);
  }, [layout, onLayoutReady, order.id]);

  if (!layout) {
    return (
      <div className="no-print rounded-lg border bg-white p-4 text-sm text-muted-foreground" aria-live="polite">
        Preparing courier label for {order.code}…
      </div>
    );
  }

  return (
    <>
      {layout.pages.map((items, index) => (
        <CourierLabelPage
          key={`${order.id}-label-${index}`}
          order={order}
          settings={settings}
          items={items}
          fontSizePt={layout.fontSizePt}
          pageNumber={index + 1}
          pageCount={layout.pages.length}
        />
      ))}
    </>
  );
}

function CourierInvoicePrintStyles({ settings }: { settings: InvoiceSettings }) {
  return (
    <style>{`
      @page { size: ${settings.courierLabelWidthMm}mm ${settings.courierLabelHeightMm}mm; margin: 0; }
      .courier-label-page, .courier-label-page * { box-sizing: border-box; }
      .courier-label-page {
        display: block;
        flex: none;
        overflow: hidden;
        margin: 0 auto 5mm;
        background: #fff;
        color: #000;
        box-shadow: 0 1px 5px rgba(0,0,0,.22);
        font-family: Arial, Helvetica, sans-serif;
        font-size: 7.5pt;
        line-height: 1.12;
      }
      .courier-label-inner { display: flex; width: 100%; height: 100%; flex-direction: column; }
      .courier-label-header {
        display: grid;
        min-height: 0;
        flex-shrink: 0;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        column-gap: 2mm;
        padding-bottom: 1mm;
        border-bottom: 0.25mm solid #000;
      }
      .courier-label-left, .courier-label-right { min-width: 0; }
      .courier-label-brand { margin-bottom: 0.7mm; font-size: 9pt; font-weight: 800; line-height: 1.05; overflow-wrap: anywhere; }
      .courier-label-order { margin-bottom: 0.55mm; font-size: 8pt; font-weight: 800; overflow-wrap: anywhere; }
      .courier-label-customer { font-weight: 700; overflow-wrap: anywhere; }
      .courier-label-phone { font-weight: 600; overflow-wrap: anywhere; }
      .courier-label-address { margin-top: 0.45mm; overflow-wrap: anywhere; word-break: normal; line-height: 1.08; }
      .courier-label-courier-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 1mm; }
      .courier-label-courier { min-width: 0; font-size: 8pt; overflow-wrap: anywhere; }
      .courier-label-page-count { flex: none; font-size: 6.5pt; font-weight: 700; white-space: nowrap; }
      .courier-label-consignment { margin-top: 0.45mm; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 7pt; font-weight: 800; line-height: 1.05; overflow-wrap: anywhere; }
      .courier-label-barcode-wrap { position: relative; display: flex; width: 100%; height: 8mm; align-items: center; justify-content: flex-start; margin: 0.35mm 0; }
      .courier-label-barcode { display: block; width: 100%; height: 100%; overflow: visible; }
      .courier-label-barcode-error { font-size: 5.5pt; font-weight: 700; }
      .courier-label-cod { display: flex; align-items: baseline; justify-content: space-between; gap: 1mm; font-size: 7pt; }
      .courier-label-cod strong { font-size: 10pt; font-weight: 800; text-align: right; overflow-wrap: anywhere; }
      .courier-label-items { display: flex; min-height: 0; flex: 1; flex-direction: column; padding-top: 0.6mm; }
      .courier-label-items-heading { flex: none; height: 2.6mm; font-size: 6pt; font-weight: 800; letter-spacing: 0.1em; line-height: 2.6mm; }
      .courier-label-item-flow { min-height: 0; flex: 1; overflow: hidden; overflow-wrap: anywhere; word-break: normal; line-height: 1.15; }
      @media print {
        html, body { width: ${settings.courierLabelWidthMm}mm !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: #fff !important; }
        body * { visibility: hidden !important; }
        .courier-label-page, .courier-label-page * { visibility: visible !important; }
        .no-print { display: none !important; }
        [data-slot="dialog-overlay"] { display: none !important; }
        .courier-bulk-dialog {
          position: static !important;
          inset: auto !important;
          display: block !important;
          width: auto !important;
          max-width: none !important;
          height: auto !important;
          max-height: none !important;
          overflow: visible !important;
          transform: none !important;
          border: 0 !important;
          padding: 0 !important;
          box-shadow: none !important;
          background: transparent !important;
        }
        .courier-print-sheet {
          display: block !important;
          width: auto !important;
          overflow: visible !important;
          margin: 0 !important;
          padding: 0 !important;
          background: #fff !important;
        }
        .courier-label-page { margin: 0 !important; box-shadow: none !important; break-after: page; page-break-after: always; }
        .courier-label-page:last-of-type { break-after: auto; page-break-after: auto; }
      }
    `}</style>
  );
}

function InvoicePrintToolbar({
  title,
  returnTo,
}: {
  title: string;
  returnTo?: string | null;
}) {
  return (
    <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-3 font-sans">
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="text-xs text-muted-foreground">Each label prints on its own configured page size.</p>
      </div>
      <div className="flex items-center gap-2">
        {returnTo ? (
          <Button asChild type="button" size="sm" variant="outline">
            <a href={returnTo}><ArrowLeft className="size-4" /> Back</a>
          </Button>
        ) : null}
        <Button type="button" size="sm" onClick={() => window.print()}>
          <Printer className="size-4" /> Print
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => window.close()}>
          <X className="size-4" /> Close
        </Button>
      </div>
    </div>
  );
}

export function CourierInvoicePrintView({
  order,
  settings,
  autoPrint,
  returnTo,
}: {
  order: CourierInvoicePrintRow;
  settings: InvoiceSettings;
  autoPrint: boolean;
  returnTo?: string | null;
}) {
  const [layoutReady, setLayoutReady] = React.useState(false);
  const markReady = React.useCallback(() => setLayoutReady(true), []);

  React.useEffect(() => {
    if (!autoPrint || !layoutReady) return;
    const timer = window.setTimeout(() => window.print(), 650);
    return () => window.clearTimeout(timer);
  }, [autoPrint, layoutReady]);

  return (
    <main className="min-h-screen bg-muted/30">
      <CourierInvoicePrintStyles settings={settings} />
      <InvoicePrintToolbar title={`Courier label · ${order.code}`} returnTo={returnTo} />
      <div className="courier-print-sheet overflow-x-auto px-3 py-6 print:overflow-visible print:p-0">
        <CourierInvoiceLabelPages order={order} settings={settings} onLayoutReady={markReady} />
      </div>
    </main>
  );
}

export function CourierInvoiceLabelSheet({
  order,
  settings,
  onLayoutReady,
}: {
  order: CourierInvoicePrintRow;
  settings: InvoiceSettings;
  onLayoutReady?: (orderId: string) => void;
}) {
  return <CourierInvoiceLabelPages order={order} settings={settings} onLayoutReady={onLayoutReady} />;
}

export function CourierInvoicePrintStyleSheet({ settings }: { settings: InvoiceSettings }) {
  return <CourierInvoicePrintStyles settings={settings} />;
}
