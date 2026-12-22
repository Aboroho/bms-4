'use client';

import * as React from 'react';
import { Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { NormalInvoiceSettings, ThermalInvoiceSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printPageCss, thermalPrintPageCss } from '@/features/pos/domain/print-documents';
import { ThermalInvoiceDocument } from '@/features/pos/ui/components/print-documents/thermal-invoice-document';
import { NormalInvoiceDocument } from '@/features/pos/ui/components/print-documents/normal-invoice-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';

/**
 * Dedicated print route for a single order's invoice.
 *
 * The document comes from the same renderers as the customization preview, and
 * printing waits for fonts and a paint instead of a guessed delay.
 */
export function InvoicePrintView({
  invoice,
  settings,
  format,
  autoPrint,
  returnTo,
}: {
  invoice: OrderInvoiceViewModel;
  settings: { thermal: ThermalInvoiceSettings; normal: NormalInvoiceSettings };
  format: 'thermal' | 'normal';
  autoPrint: boolean;
  returnTo?: string | null;
}) {
  const [current, setCurrent] = React.useState<'thermal' | 'normal'>(format);
  const [ready, setReady] = React.useState(false);
  const receiptRef = React.useRef<HTMLDivElement>(null);
  // The receipt rule starts explicit (`auto` is ignored by Chromium) and is
  // replaced by the measured height as soon as the document lays out.
  const [printCss, setPrintCss] = React.useState(() =>
    current === 'thermal' ? thermalPrintPageCss(settings.thermal, 0) : printPageCss('normal-invoice', settings.normal),
  );

  const documentNode = React.useMemo(
    () =>
      current === 'thermal'
        ? <ThermalInvoiceDocument invoice={invoice} settings={settings.thermal} />
        : <NormalInvoiceDocument invoice={invoice} settings={settings.normal} />,
    [current, invoice, settings.normal, settings.thermal],
  );

  // Keep the route's own `@page` rule in sync with the rendered receipt.
  React.useEffect(() => {
    if (current === 'normal') {
      setPrintCss(printPageCss('normal-invoice', settings.normal));
      return;
    }
    const node = receiptRef.current;
    if (!node) return;
    const measure = () => setPrintCss(thermalPrintPageCss(settings.thermal, node.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [current, settings.normal, settings.thermal, documentNode]);

  React.useEffect(() => {
    let cancelled = false;
    const settle = async () => {
      const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
      try {
        await fonts?.ready;
      } catch {
        // Local font stacks cannot fail; continue to print either way.
      }
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      if (!cancelled) setReady(true);
    };
    void settle();
    return () => {
      cancelled = true;
    };
  }, []);

  // Printing always happens in a dedicated, isolated document: the print route's
  // own chrome and the app shell are never part of the printed page.
  const print = React.useCallback(async () => {
    await printDocument({
      node: documentNode,
      title: `Invoice ${invoice.code}`,
      pageCss:
        current === 'thermal'
          ? (root: HTMLElement) => thermalPrintPageCss(settings.thermal, root.getBoundingClientRect().height)
          : printPageCss('normal-invoice', settings.normal),
    });
  }, [current, documentNode, invoice.code, settings.normal, settings.thermal]);

  const autoPrinted = React.useRef(false);
  React.useEffect(() => {
    if (!autoPrint || !ready || autoPrinted.current) return;
    autoPrinted.current = true;
    void print();
  }, [autoPrint, print, ready]);

  return (
    <div style={{ minHeight: '100vh', background: '#f3f4f6' }} data-testid="invoice-print-view" data-format={current}>
      {/* Direct browser printing of this route must not inherit shell spacing. */}
      <style>{`@media print {
        .no-print { display: none !important; }
        html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
        main { padding: 0 !important; }
        article { break-inside: auto !important; }
      }`}</style>
      {/* Directly printing this route must also use a real page height: a roll
          has no fixed length, and the browser ignores `size: … auto`. */}
      <style>{printCss}</style>
      <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-3 font-sans">
        <div className="min-w-0">
          <p className="font-semibold">Invoice {invoice.code}</p>
          <p className="text-xs text-muted-foreground">{current === 'thermal' ? 'Thermal receipt' : `Normal invoice · ${settings.normal.paperSize}`}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant={current === 'thermal' ? 'default' : 'outline'} onClick={() => setCurrent('thermal')}>
            Thermal
          </Button>
          <Button type="button" size="sm" variant={current === 'normal' ? 'default' : 'outline'} onClick={() => setCurrent('normal')}>
            Normal
          </Button>
          <Button type="button" size="sm" onClick={() => void print()} disabled={!ready}>
            <Printer className="size-4" /> Print
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => window.close()}>
            <X className="size-4" /> Close
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto px-3 py-6 print:overflow-visible print:p-0">
        {returnTo ? (
          <div className="no-print mx-auto mb-2 w-fit font-sans text-xs">
            <a href={returnTo} className="text-primary underline">← Back to order</a>
          </div>
        ) : null}
        <div ref={receiptRef} style={{ width: 'fit-content', maxWidth: '100%', margin: '0 auto' }}>{documentNode}</div>
      </div>
    </div>
  );
}
