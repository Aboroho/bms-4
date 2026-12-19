'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormField } from '@/components/shared/form-field';
import { saveInvoiceSettingsAction } from '@/features/pos/server/actions';
import { DEFAULT_INVOICE_SETTINGS, type InvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';
import { ThermalInvoice, NormalInvoice } from '@/features/pos/ui/components//invoice-templates';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';

function Num({ label, value, onChange, min, max, step = 1, hint }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; hint?: string }) {
  return (
    <FormField id={label} label={label} hint={hint}>
      <Input type="number" min={min} max={max} step={step} value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(e.target.value === '' ? (min ?? 0) : Number(e.target.value))} />
    </FormField>
  );
}

const SAMPLE_INVOICE: OrderInvoiceViewModel = {
  orderId: 'sample',
  code: 'ORD-20261212-0001',
  channel: 'IN_STORE',
  createdAt: new Date().toISOString(),
  orderDate: new Date().toISOString(),
  store: { name: 'Main Store', address: '123 Market Road, Dhaka', phone: '01700-000000', code: 'MAIN' },
  customer: { name: 'Walk-in customer', phone: '01711-111111', altPhone: null, address: null, district: null, upazila: null },
  cashierName: 'Sales Staff',
  items: [
    { id: '1', sku: 'SHOE-RED-42', name: 'Running Shoe', variantLabel: 'Red / 42', quantity: 2, unitPrice: '2490.00', discountType: null, discountValue: null, lineDiscount: '0.00', lineTotal: '4980.00' },
    { id: '2', sku: 'BAG-BLK-01', name: 'Leather Bag', variantLabel: 'Black', quantity: 1, unitPrice: '3500.00', discountType: 'FIXED', discountValue: '200', lineDiscount: '200.00', lineTotal: '3300.00' },
  ],
  grossAmount: '8480.00',
  lineDiscountTotal: '200.00',
  orderDiscountType: 'FIXED',
  orderDiscountValue: '100',
  orderDiscountAmount: '100.00',
  deliveryCharge: '0.00',
  customerCollectable: '8180.00',
  amountPaid: '8180.00',
  collectedAmount: '8180.00',
  refundedAmount: '0.00',
  outstandingAmount: '0.00',
  changeAmount: '0.00',
  courierCollectableAmount: '8180.00',
  isInStore: true,
  status: 'DELIVERED',
  paymentStatus: 'Paid',
};

export function InvoiceSettingsForm({ initial }: { initial: InvoiceSettings }) {
  const [s, setS] = React.useState<InvoiceSettings>(initial);
  const [pending, setPending] = React.useState(false);
  const [preview, setPreview] = React.useState<'thermal' | 'normal'>('thermal');
  const set = <K extends keyof InvoiceSettings>(key: K, value: InvoiceSettings[K]) => setS((prev) => ({ ...prev, [key]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    const result = await saveInvoiceSettingsAction(s);
    setPending(false);
    if (result.ok) toast.success('Invoice settings saved.');
    else toast.error(result.error);
  };

  const sample = React.useMemo(() => ({
    ...SAMPLE_INVOICE,
    store: {
      ...SAMPLE_INVOICE.store,
      name: s.businessName || SAMPLE_INVOICE.store.name,
      address: s.businessAddress || SAMPLE_INVOICE.store.address,
      phone: s.businessPhone || SAMPLE_INVOICE.store.phone,
    },
  }), [s.businessName, s.businessAddress, s.businessPhone]);

  return (
    <form onSubmit={submit} className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,520px)]">
      <div className="space-y-5">
        <Card>
          <CardHeader><CardTitle className="text-base">Business header</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField id="businessName" label="Business name"><Input id="businessName" value={s.businessName} onChange={(e) => set('businessName', e.target.value)} placeholder="Your business name" /></FormField>
            <FormField id="businessPhone" label="Contact number"><Input id="businessPhone" value={s.businessPhone} onChange={(e) => set('businessPhone', e.target.value)} placeholder="017..." /></FormField>
            <FormField id="businessAddress" label="Business address" className="sm:col-span-2"><Input id="businessAddress" value={s.businessAddress} onChange={(e) => set('businessAddress', e.target.value)} placeholder="Address" /></FormField>
            <FormField id="logoUrl" label="Logo URL (optional)" className="sm:col-span-2" hint="Used when logo display is enabled for a template."><Input id="logoUrl" value={s.logoUrl} onChange={(e) => set('logoUrl', e.target.value)} placeholder="https://..." /></FormField>
            <FormField id="footerMessage" label="Footer message" className="sm:col-span-2"><Textarea id="footerMessage" value={s.footerMessage} onChange={(e) => set('footerMessage', e.target.value)} rows={2} /></FormField>
            <FormField id="footerNote" label="Footer note (optional)" className="sm:col-span-2"><Textarea id="footerNote" value={s.footerNote} onChange={(e) => set('footerNote', e.target.value)} rows={2} /></FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Thermal printer (receipt)</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Num label="Paper width (mm)" value={s.thermalPaperWidthMm} onChange={(v) => set('thermalPaperWidthMm', v)} min={40} max={120} step={1} hint="58, 80, or custom" />
            <Num label="Content width (mm)" value={s.thermalContentWidthMm} onChange={(v) => set('thermalContentWidthMm', v)} min={30} max={120} step={1} />
            <Num label="Font size (pt)" value={s.thermalFontSizePt} onChange={(v) => set('thermalFontSizePt', v)} min={7} max={14} step={0.5} />
            <Num label="Line spacing" value={s.thermalLineSpacing} onChange={(v) => set('thermalLineSpacing', v)} min={1} max={2.5} step={0.05} />
            <Num label="Business name font (pt)" value={s.thermalBusinessNameFontSizePt} onChange={(v) => set('thermalBusinessNameFontSizePt', v)} min={9} max={24} step={0.5} />
            <Num label="Invoice title font (pt)" value={s.thermalTitleFontSizePt} onChange={(v) => set('thermalTitleFontSizePt', v)} min={8} max={20} step={0.5} />
            <Num label="Line item font (pt)" value={s.thermalLineItemFontSizePt} onChange={(v) => set('thermalLineItemFontSizePt', v)} min={7} max={14} step={0.5} />
            <Num label="Top margin (mm)" value={s.thermalMarginTopMm} onChange={(v) => set('thermalMarginTopMm', v)} min={0} max={20} step={0.5} />
            <Num label="Bottom margin (mm)" value={s.thermalMarginBottomMm} onChange={(v) => set('thermalMarginBottomMm', v)} min={0} max={30} step={0.5} />
            <Num label="Left/right margin (mm)" value={s.thermalMarginXmm} onChange={(v) => set('thermalMarginXmm', v)} min={0} max={20} step={0.5} />
            <FormField id="thermalShowLogo" label="Show logo on thermal">
              <Select value={s.thermalShowLogo ? 'yes' : 'no'} onValueChange={(v) => set('thermalShowLogo', v === 'yes')}>
                <SelectTrigger id="thermalShowLogo"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="no">No</SelectItem><SelectItem value="yes">Yes</SelectItem></SelectContent>
              </Select>
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Courier shipping label</CardTitle>
            <p className="text-sm text-muted-foreground">One label page per parcel, with an additional label when the SKU list needs more room. Printing keeps a 2 mm safe margin inside the configured size.</p>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Num label="Courier label width (mm)" value={s.courierLabelWidthMm} onChange={(v) => set('courierLabelWidthMm', v)} min={40} max={300} step={1} hint="Default 100 mm; allowed range 40–300 mm." />
            <Num label="Courier label height (mm)" value={s.courierLabelHeightMm} onChange={(v) => set('courierLabelHeightMm', v)} min={40} max={300} step={1} hint="Default 50 mm; allowed range 40–300 mm." />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Normal printer (A4 / Letter)</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FormField id="normalPaperSize" label="Paper size">
              <Select value={s.normalPaperSize} onValueChange={(v) => set('normalPaperSize', v as InvoiceSettings['normalPaperSize'])}>
                <SelectTrigger id="normalPaperSize"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="A4">A4</SelectItem><SelectItem value="LETTER">Letter</SelectItem></SelectContent>
              </Select>
            </FormField>
            <FormField id="normalOrientation" label="Orientation">
              <Select value={s.normalOrientation} onValueChange={(v) => set('normalOrientation', v as InvoiceSettings['normalOrientation'])}>
                <SelectTrigger id="normalOrientation"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="portrait">Portrait</SelectItem><SelectItem value="landscape">Landscape</SelectItem></SelectContent>
              </Select>
            </FormField>
            <Num label="Font size (pt)" value={s.normalFontSizePt} onChange={(v) => set('normalFontSizePt', v)} min={9} max={16} step={0.5} />
            <Num label="Top margin (mm)" value={s.normalMarginTopMm} onChange={(v) => set('normalMarginTopMm', v)} min={5} max={50} step={1} />
            <Num label="Bottom margin (mm)" value={s.normalMarginBottomMm} onChange={(v) => set('normalMarginBottomMm', v)} min={5} max={50} step={1} />
            <Num label="Left/right margin (mm)" value={s.normalMarginXmm} onChange={(v) => set('normalMarginXmm', v)} min={5} max={50} step={1} />
            <FormField id="normalShowLogo" label="Show logo on normal invoice">
              <Select value={s.normalShowLogo ? 'yes' : 'no'} onValueChange={(v) => set('normalShowLogo', v === 'yes')}>
                <SelectTrigger id="normalShowLogo"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="no">No</SelectItem><SelectItem value="yes">Yes</SelectItem></SelectContent>
              </Select>
            </FormField>
            <div />
            <FormField id="normalHeaderNote" label="Normal invoice header note" className="sm:col-span-2"><Input id="normalHeaderNote" value={s.normalHeaderNote} onChange={(e) => set('normalHeaderNote', e.target.value)} /></FormField>
            <FormField id="normalFooterNote" label="Normal invoice footer note" className="sm:col-span-2"><Input id="normalFooterNote" value={s.normalFooterNote} onChange={(e) => set('normalFooterNote', e.target.value)} /></FormField>
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={pending}><Save className="size-4" /> Save settings</Button>
          <Button type="button" variant="outline" onClick={() => setS(DEFAULT_INVOICE_SETTINGS)} disabled={pending}>Reset to defaults</Button>
        </div>
      </div>

      <div className="space-y-4">
        <Card className="xl:sticky xl:top-20">
          <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle className="text-base">Live preview</CardTitle>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant={preview === 'thermal' ? 'default' : 'outline'} onClick={() => setPreview('thermal')}>Thermal</Button>
              <Button type="button" size="sm" variant={preview === 'normal' ? 'default' : 'outline'} onClick={() => setPreview('normal')}>Normal</Button>
            </div>
          </CardHeader>
          <CardContent>
            <p className="mb-3 text-xs text-muted-foreground">Preview updates with your settings. The sample uses saved-order-style data.</p>
            <div className="overflow-auto rounded-lg border bg-muted/20 p-3">
              <div className="mx-auto w-fit bg-white shadow-sm" style={{ maxWidth: '100%' }}>
                {preview === 'thermal' ? <ThermalInvoice invoice={sample} settings={s} /> : <NormalInvoice invoice={sample} settings={s} />}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
