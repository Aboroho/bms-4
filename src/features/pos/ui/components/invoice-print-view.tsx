'use client';

import * as React from 'react';
import { Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { InvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';
import { ThermalInvoice, NormalInvoice } from '@/features/pos/ui/components//invoice-templates';

export function InvoicePrintView({
  invoice,
  settings,
  format,
  autoPrint,
  returnTo,
}: {
  invoice: OrderInvoiceViewModel;
  settings: InvoiceSettings;
  format: 'thermal' | 'normal';
  autoPrint: boolean;
  returnTo?: string | null;
}) {
  const [current, setCurrent] = React.useState<'thermal' | 'normal'>(format);

  React.useEffect(() => {
    if (!autoPrint) return;
    // Give the layout/fonts a moment to settle before invoking print.
    const t = window.setTimeout(() => {
      window.print();
    }, 350);
    return () => window.clearTimeout(t);
  }, [autoPrint]);

  return (
    <div style={{ minHeight: '100vh', background: '#f3f4f6' }}>
      <style>{`@media print { .no-print { display: none !important; } body { background: #fff !important; } }`}</style>
      <div
        className="no-print"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '10px 16px',
          background: '#fff',
          borderBottom: '1px solid #e5e7eb',
          fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Invoice {invoice.code}</span>
          <span style={{ fontSize: 12, color: '#6b7280' }}>{current === 'thermal' ? 'Thermal receipt' : 'Normal invoice'}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button type="button" size="sm" variant={current === 'thermal' ? 'default' : 'outline'} onClick={() => setCurrent('thermal')}>
            Thermal
          </Button>
          <Button type="button" size="sm" variant={current === 'normal' ? 'default' : 'outline'} onClick={() => setCurrent('normal')}>
            Normal
          </Button>
          <Button type="button" size="sm" onClick={() => window.print()}>
            <Printer className="size-4" /> Print
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => window.close()}>
            <X className="size-4" /> Close
          </Button>
        </div>
      </div>

      <div style={{ padding: '16px 12px 40px' }}>
        {returnTo ? (
          <div className="no-print" style={{ maxWidth: 900, margin: '0 auto 10px', fontFamily: 'ui-sans-serif, system-ui, sans-serif', fontSize: 13 }}>
            <a href={returnTo} style={{ color: '#2563eb', textDecoration: 'underline' }}>← Back to order</a>
          </div>
        ) : null}
        <div style={{ margin: '0 auto', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.12)', width: 'fit-content', maxWidth: '100%' }}>
          {current === 'thermal' ? <ThermalInvoice invoice={invoice} settings={settings} /> : <NormalInvoice invoice={invoice} settings={settings} />}
        </div>
      </div>
    </div>
  );
}
