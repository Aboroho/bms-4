'use client';

import * as React from 'react';
import { ArrowLeft, Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { pageSizeCaption } from '@/features/pos/domain/print-documents';
import {
  CourierLabelSheet,
  printCourierLabelJob,
  useCourierLabelPreparation,
} from '@/features/pos/ui/components/print-documents/courier-label-document';

/**
 * Single-order courier label print route.
 *
 * It uses the exact renderer, preparation hook and print-generation path as
 * the bulk dialog and print-all, so a label printed from an order page and the
 * same label printed in a 25-order batch are identical. Printing happens in
 * the isolated print document; this route's screen styles never participate.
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
  const pageCount = preparation.labels.reduce((total, label) => total + label.pages.length, 0);

  // Same isolated print document as the bulk dialog: this route's toolbar and
  // the app shell can never enter the print tree.
  const print = React.useCallback(async () => {
    await printCourierLabelJob({
      labels: preparation.labels,
      settings,
      title: `Courier label ${order.code}`,
    });
  }, [order.code, preparation.labels, settings]);

  const autoPrinted = React.useRef(false);
  React.useEffect(() => {
    if (!autoPrint || !preparation.ready || autoPrinted.current) return;
    autoPrinted.current = true;
    void print();
  }, [autoPrint, preparation.ready, print]);

  return (
    <div className="min-h-screen bg-muted/40" data-testid="courier-label-print-view">
      {/*
        * Direct browser printing of this route still produces correct pages:
        * the authoritative `@page` rule for the configured label size with
        * zero margins. There is deliberately no `break-inside` override here —
        * page breaking comes from the one shared rule set in the sheet.
        */}
      <style>{`@page { size: ${settings.labelWidthMm}mm ${settings.labelHeightMm}mm; margin: 0; }`}</style>
      <style>{`@media print {
        .no-print { display: none !important; }
        html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
        .courier-label-preview { display: block !important; padding: 0 !important; background: transparent !important; }
        .courier-label-page { box-shadow: none !important; outline: none !important; margin: 0 !important; }
      }`}</style>
      <div className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b bg-white px-4 py-3">
        <div className="min-w-0">
          <p className="font-semibold">Courier label · {order.code}</p>
          <p className="text-xs text-muted-foreground" data-testid="courier-label-caption">
            {pageSizeCaption('courier-label', settings)} ·{' '}
            {preparation.ready ? `${pageCount} page${pageCount === 1 ? '' : 's'}` : 'preparing…'}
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
            <CourierLabelSheet labels={preparation.labels} settings={settings} preview />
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
