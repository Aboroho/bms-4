'use client';

import * as React from 'react';
import { ArrowLeft, Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printPageCss } from '@/features/pos/domain/print-documents';
import {
  CourierLabelSheet,
  useCourierLabelPreparation,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';
import { can } from '@/lib/auth/authorize';

/**
 * Single-order courier label print route.
 *
 * It uses the exact renderer and preparation hook as the bulk dialog, so a
 * label printed from an order page and the same label printed in a 25-order
 * batch are identical.
 */
export function CourierLabelPrintView({
  order,
  settings,
  autoPrint,
  returnTo,
}: {
  order: CourierInvoicePrintRow;
  settings: CourierLabelSettings;
  autoPrint: boolean;
  returnTo?: string | null;
}) {
  const orders = React.useMemo(() => [order], [order]);
  const preparation = useCourierLabelPreparation(orders, settings);

  // Same isolated print document as the bulk dialog: this route's toolbar and
  // the app shell can never enter the print tree.
  const print = React.useCallback(async () => {
    await printDocument({
      node: <CourierLabelSheet labels={preparation.labels} settings={settings} />,
      title: `Courier label ${order.code}`,
      pageCss: printPageCss('courier-label', settings),
    });
  }, [order.code, preparation.labels, settings]);

  const autoPrinted = React.useRef(false);
  React.useEffect(() => {
    if (!autoPrint || !preparation.ready || autoPrinted.current) return;
    autoPrinted.current = true;
    void print();
  }, [autoPrint, preparation.ready, print]);

  return (
    <div className="min-h-screen bg-muted/30" data-testid="courier-label-print-view">
      <style>{printPageCss('courier-label', settings)}</style>
      <style>{`@media print {
        .no-print { display: none !important; }
        html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
        article { break-inside: auto !important; }
      }`}</style>
      <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-3">
        <div className="min-w-0">
          <p className="font-semibold">Courier label · {order.code}</p>
          <p className="text-xs text-muted-foreground">
            {settings.labelWidthMm} × {settings.labelHeightMm} mm ·{' '}
            {preparation.ready ? `${preparation.labels[0]?.pages.length ?? 0} page(s)` : 'preparing…'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {returnTo ? (
            <Button asChild type="button" size="sm" variant="outline">
              <a href={returnTo}><ArrowLeft className="size-4" /> Back</a>
            </Button>
          ) : null}
          <Button type="button" size="sm" onClick={() => void print()} disabled={!preparation.ready || preparation.errors.length > 0}>
            <Printer className="size-4" /> Print
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => window.close()}>
            <X className="size-4" /> Close
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto px-3 py-6 print:overflow-visible print:p-0">
        {preparation.errors.length > 0 ? (
          <p className="no-print mx-auto mb-3 w-fit rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {preparation.errors[0]}
          </p>
        ) : null}
        <div className="mx-auto w-fit">
          {preparation.ready ? (
            <CourierLabelSheet labels={preparation.labels} settings={settings} />
          ) : (
            <p className="no-print rounded-lg border bg-white p-4 text-sm text-muted-foreground" aria-live="polite">
              Preparing courier label for {order.code}…
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
