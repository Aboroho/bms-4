'use client';

import * as React from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import type { InvoiceSampleData, InvoiceSampleItem } from './sample-data';
import { sampleItem } from './sample-data';

const fieldClass = 'h-8 text-xs';

function MiniField({
  label,
  value,
  onChange,
  type = 'text',
  step,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  step?: string;
}) {
  return (
    <label className="space-y-1 text-xs">
      <span className="block text-muted-foreground">{label}</span>
      <Input className={fieldClass} type={type} step={step} value={value} aria-label={label} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

/** Editable sample record for both invoice documents. Preview-only. */
export function SampleInvoiceEditor({
  sample,
  onChange,
  onReset,
  onLoadLong,
}: {
  sample: InvoiceSampleData;
  onChange: (next: InvoiceSampleData) => void;
  onReset: () => void;
  onLoadLong: () => void;
}) {
  const set = <K extends keyof InvoiceSampleData>(key: K, value: InvoiceSampleData[K]) => onChange({ ...sample, [key]: value });
  const setItem = (id: string, patch: Partial<InvoiceSampleItem>) =>
    onChange({ ...sample, items: sample.items.map((item) => (item.id === id ? { ...item, ...patch } : item)) });
  const addItem = () => onChange({ ...sample, items: [...sample.items, sampleItem(sample.items.length + 1)] });
  const removeItem = (id: string) => onChange({ ...sample, items: sample.items.filter((item) => item.id !== id) });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onLoadLong}>
          Load long-value sample
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          <RotateCcw className="size-4" /> Reset sample data
        </Button>
        <span className="text-xs text-muted-foreground">Test data only — never saved.</span>
      </div>

      <Accordion type="multiple" defaultValue={['customer']} className="space-y-2">
        <AccordionItem value="customer" className="rounded-lg border px-3">
          <AccordionTrigger className="text-xs font-semibold hover:no-underline">Customer and sale</AccordionTrigger>
          <AccordionContent className="grid gap-3 sm:grid-cols-2">
            <MiniField label="Invoice number" value={sample.code} onChange={(value) => set('code', value)} />
            <MiniField label="Customer name" value={sample.customerName} onChange={(value) => set('customerName', value)} />
            <MiniField label="Customer phone" value={sample.customerPhone} onChange={(value) => set('customerPhone', value)} />
            <MiniField label="Alternate phone" value={sample.customerAltPhone} onChange={(value) => set('customerAltPhone', value)} />
            <MiniField label="Cashier" value={sample.cashierName} onChange={(value) => set('cashierName', value)} />
            <MiniField label="District" value={sample.customerDistrict} onChange={(value) => set('customerDistrict', value)} />
            <div className="space-y-1 text-xs sm:col-span-2">
              <span className="block text-muted-foreground">Delivery address</span>
              <Textarea
                className="text-xs"
                rows={2}
                aria-label="Customer address"
                value={sample.customerAddress}
                onChange={(event) => set('customerAddress', event.target.value)}
              />
            </div>
            <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs sm:col-span-2">
              <span>In-store sale (shows amount collected instead of COD)</span>
              <Switch aria-label="In-store sale" checked={sample.isInStore} onCheckedChange={(checked) => set('isInStore', checked)} />
            </label>
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="money" className="rounded-lg border px-3">
          <AccordionTrigger className="text-xs font-semibold hover:no-underline">Delivery, discount and payments</AccordionTrigger>
          <AccordionContent className="grid gap-3 sm:grid-cols-2">
            <MiniField label="Delivery charge" value={sample.deliveryCharge} onChange={(value) => set('deliveryCharge', value)} type="number" step="0.01" />
            <MiniField label="Order discount" value={sample.orderDiscountValue} onChange={(value) => set('orderDiscountValue', value)} type="number" step="0.01" />
            <MiniField label="Total paid" value={sample.amountPaid} onChange={(value) => set('amountPaid', value)} type="number" step="0.01" />
            <MiniField label="Amount collected" value={sample.collectedAmount} onChange={(value) => set('collectedAmount', value)} type="number" step="0.01" />
            <MiniField label="Refunded amount" value={sample.refundedAmount} onChange={(value) => set('refundedAmount', value)} type="number" step="0.01" />
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="footer" className="rounded-lg border px-3">
          <AccordionTrigger className="text-xs font-semibold hover:no-underline">Footer message</AccordionTrigger>
          <AccordionContent className="space-y-3">
            <div className="space-y-1 text-xs">
              <span className="block text-muted-foreground">Footer message</span>
              <Textarea className="text-xs" rows={2} aria-label="Sample footer message" value={sample.footerMessage} onChange={(event) => set('footerMessage', event.target.value)} />
            </div>
            <div className="space-y-1 text-xs">
              <span className="block text-muted-foreground">Footer note (line breaks are preserved)</span>
              <Textarea className="text-xs" rows={3} aria-label="Sample footer note" value={sample.footerNote} onChange={(event) => set('footerNote', event.target.value)} />
            </div>
          </AccordionContent>
        </AccordionItem>

        <AccordionItem value="items" className="rounded-lg border px-3">
          <AccordionTrigger className="text-xs font-semibold hover:no-underline">
            Line items ({sample.items.length})
          </AccordionTrigger>
          <AccordionContent className="space-y-3">
            {sample.items.map((item, index) => (
              <div key={item.id} className="rounded-lg border bg-muted/20 p-3" data-testid={`sample-invoice-item-${index}`}>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium">Item {index + 1}</span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove sample item ${index + 1}`}
                    onClick={() => removeItem(item.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <MiniField label="Product name" value={item.name} onChange={(value) => setItem(item.id, { name: value })} />
                  <MiniField label="SKU" value={item.sku} onChange={(value) => setItem(item.id, { sku: value })} />
                  <MiniField label="Variant" value={item.variantLabel} onChange={(value) => setItem(item.id, { variantLabel: value })} />
                  <MiniField label="Quantity" value={String(item.quantity)} onChange={(value) => setItem(item.id, { quantity: Math.max(1, Number(value) || 1) })} type="number" />
                  <MiniField label="Unit price" value={item.unitPrice} onChange={(value) => setItem(item.id, { unitPrice: value })} type="number" step="0.01" />
                  <MiniField label="Line discount" value={item.lineDiscount} onChange={(value) => setItem(item.id, { lineDiscount: value })} type="number" step="0.01" />
                </div>
              </div>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={addItem}>
              <Plus className="size-4" /> Add line item
            </Button>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
