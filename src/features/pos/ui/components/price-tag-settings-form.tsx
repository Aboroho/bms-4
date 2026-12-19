'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormField } from '@/components/shared/form-field';
import { savePriceTagSettingsAction } from '@/features/pos/server/actions';
import { DEFAULT_PRICE_TAG_SETTINGS, type PriceTagSettings } from '@/features/pos/schemas/price-tag-settings.schema';
import { renderEan13Svg } from '@/lib/ean13-svg';

function Num({ label, value, onChange, min, max, step = 1, suffix }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; suffix?: string }) {
  return (
    <FormField id={label} label={label} hint={suffix}>
      <Input type="number" min={min} max={max} step={step} value={Number.isFinite(value) ? value : ''} onChange={(e) => onChange(e.target.value === '' ? (min ?? 0) : Number(e.target.value))} />
    </FormField>
  );
}

export function PriceTagSettingsForm({ initial }: { initial: PriceTagSettings }) {
  const [s, setS] = React.useState<PriceTagSettings>(initial);
  const [pending, setPending] = React.useState(false);
  const set = <K extends keyof PriceTagSettings>(key: K, value: PriceTagSettings[K]) => setS((prev) => ({ ...prev, [key]: value }));

  const previewSvg = React.useMemo(() => {
    try {
      // Preview width: approximate inner label width in px at 96dpi, capped for screen.
      const innerMm = Math.max(10, s.labelWidthMm - s.marginXmm * 2);
      const px = Math.max(120, Math.min(420, (innerMm / 25.4) * 96));
      return renderEan13Svg('2000000000015', {
        width: Math.round(px),
        height: Math.max(20, Math.round((s.barcodeHeightMm / 25.4) * 96)),
        displayValue: true,
        fontSize: Math.max(6, Math.round(s.barcodeNumberFontSizePt * 1.2)),
        marginX: 0,
        marginY: 0,
      });
    } catch {
      return '';
    }
  }, [s]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPending(true);
    const result = await savePriceTagSettingsAction(s);
    setPending(false);
    if (result.ok) toast.success('Price tag settings saved.');
    else toast.error(result.error);
  };

  const reset = () => setS(DEFAULT_PRICE_TAG_SETTINGS);

  return (
    <form onSubmit={submit} className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="space-y-5">
        <Card>
          <CardHeader><CardTitle className="text-base">Label size</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Num label="Label width (mm)" value={s.labelWidthMm} onChange={(v) => set('labelWidthMm', v)} min={20} max={200} step={0.5} />
            <Num label="Label height (mm)" value={s.labelHeightMm} onChange={(v) => set('labelHeightMm', v)} min={10} max={150} step={0.5} />
            <Num label="Horizontal margin (mm)" value={s.marginXmm} onChange={(v) => set('marginXmm', v)} min={0} max={20} step={0.5} />
            <Num label="Vertical margin (mm)" value={s.marginYmm} onChange={(v) => set('marginYmm', v)} min={0} max={20} step={0.5} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Barcode & text</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Num label="Barcode height (mm)" value={s.barcodeHeightMm} onChange={(v) => set('barcodeHeightMm', v)} min={4} max={80} step={0.5} />
            <Num label="SKU font size (pt)" value={s.skuFontSizePt} onChange={(v) => set('skuFontSizePt', v)} min={4} max={24} step={0.5} />
            <Num label="Price font size (pt)" value={s.priceFontSizePt} onChange={(v) => set('priceFontSizePt', v)} min={6} max={36} step={0.5} />
            <Num label="Barcode number font (pt)" value={s.barcodeNumberFontSizePt} onChange={(v) => set('barcodeNumberFontSizePt', v)} min={4} max={18} step={0.5} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Page / sheet layout</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FormField id="layoutMode" label="Layout mode">
              <Select value={s.layoutMode} onValueChange={(v) => set('layoutMode', v as PriceTagSettings['layoutMode'])}>
                <SelectTrigger id="layoutMode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="sheet">Sheet (rows/columns)</SelectItem>
                  <SelectItem value="roll">Continuous roll (one column)</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
            <FormField id="pageOrientation" label="Page orientation">
              <Select value={s.pageOrientation} onValueChange={(v) => set('pageOrientation', v as PriceTagSettings['pageOrientation'])}>
                <SelectTrigger id="pageOrientation"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="portrait">Portrait</SelectItem>
                  <SelectItem value="landscape">Landscape</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
            <Num label="Page width (mm)" value={s.pageWidthMm} onChange={(v) => set('pageWidthMm', v)} min={20} max={500} step={1} />
            <Num label="Page height (mm)" value={s.pageHeightMm} onChange={(v) => set('pageHeightMm', v)} min={20} max={500} step={1} />
            <Num label="Labels per row" value={s.labelsPerRow} onChange={(v) => set('labelsPerRow', Math.max(1, Math.round(v)))} min={1} max={20} step={1} />
            <Num label="Labels per column" value={s.labelsPerColumn} onChange={(v) => set('labelsPerColumn', Math.max(1, Math.round(v)))} min={1} max={50} step={1} />
            <Num label="Label gap (mm)" value={s.labelGapMm} onChange={(v) => set('labelGapMm', v)} min={0} max={30} step={0.5} />
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={pending}><Save className="size-4" /> Save settings</Button>
          <Button type="button" variant="outline" onClick={reset} disabled={pending}>Reset to defaults</Button>
        </div>
      </div>

      <div className="space-y-4">
        <Card className="sticky top-20">
          <CardHeader>
            <CardTitle className="text-base">Live preview</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">Preview is approximate on screen. Printed output uses the configured millimeter sizes.</p>
            <div className="overflow-auto rounded-lg border bg-muted/20 p-4">
              <div
                style={{
                  width: `${s.labelWidthMm}mm`,
                  height: `${s.labelHeightMm}mm`,
                  padding: `${s.marginYmm}mm ${s.marginXmm}mm`,
                  background: '#fff',
                  color: '#000',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  overflow: 'hidden',
                  border: '1px solid #d4d4d8',
                  margin: '0 auto',
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ fontSize: `${s.skuFontSizePt}pt`, lineHeight: 1.1, fontWeight: 700, textAlign: 'center', width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  SHOE-RED-42
                </div>
                <div style={{ fontSize: `${s.priceFontSizePt}pt`, lineHeight: 1.1, fontWeight: 700, textAlign: 'center' }}>
                  ৳2,490
                </div>
                <div style={{ width: '100%', display: 'flex', justifyContent: 'center', overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: previewSvg }} />
              </div>
            </div>
            <div className="rounded-md border bg-muted/20 p-3 text-xs text-muted-foreground">
              <p><span className="font-medium text-foreground">Label:</span> {s.labelWidthMm} × {s.labelHeightMm} mm</p>
              <p><span className="font-medium text-foreground">Page:</span> {s.pageWidthMm} × {s.pageHeightMm} mm ({s.pageOrientation}, {s.layoutMode})</p>
              <p><span className="font-medium text-foreground">Grid:</span> {s.labelsPerRow} per row × {s.labelsPerColumn} per column, gap {s.labelGapMm} mm</p>
            </div>
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
