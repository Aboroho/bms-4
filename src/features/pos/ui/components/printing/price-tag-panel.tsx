'use client';

import type { PriceTagDocumentSettings } from '@/features/pos/schemas/printing-settings.schema';
import { can } from '@/lib/auth/authorize';
import {
  ALIGN_OPTIONS,
  ColorControl,
  FONT_OPTIONS,
  NumberControl,
  SelectControl,
  SettingsGroupItem,
  SettingsGroups,
  TextControl,
  ToggleGrid,
  WEIGHT_OPTIONS,
} from './controls';

export function PriceTagPanel({
  settings: s,
  onChange,
}: {
  settings: PriceTagDocumentSettings;
  onChange: (patch: Partial<PriceTagDocumentSettings>) => void;
}) {
  return (
    <SettingsGroups defaultValue={['label']}>
      <SettingsGroupItem value="label" title="Label size and margins" description="Physical label dimensions in millimetres, measured edge to edge.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="tag-label-width" label="Label width" value={s.labelWidthMm} onChange={(v) => onChange({ labelWidthMm: v })} min={20} max={200} step={0.5} suffix="mm" />
          <NumberControl id="tag-label-height" label="Label height" value={s.labelHeightMm} onChange={(v) => onChange({ labelHeightMm: v })} min={10} max={150} step={0.5} suffix="mm" />
          <NumberControl id="tag-margin-x" label="Side margin" value={s.marginXmm} onChange={(v) => onChange({ marginXmm: v })} min={0} max={20} step={0.5} suffix="mm" />
          <NumberControl id="tag-margin-y" label="Top/bottom margin" value={s.marginYmm} onChange={(v) => onChange({ marginYmm: v })} min={0} max={20} step={0.5} suffix="mm" />
          <NumberControl id="tag-border-width" label="Border thickness" value={s.borderWidthMm} onChange={(v) => onChange({ borderWidthMm: v })} min={0} max={2} step={0.1} suffix="mm" />
          <ColorControl id="tag-border-color" label="Border colour" value={s.borderColor} onChange={(v) => onChange({ borderColor: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="style" title="Typography and colours">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl id="tag-font-family" label="Font family" value={s.fontFamily} onChange={(v) => onChange({ fontFamily: v })} options={FONT_OPTIONS} />
          <SelectControl id="tag-align" label="Text alignment" value={s.align} onChange={(v) => onChange({ align: v })} options={ALIGN_OPTIONS} />
          <ColorControl id="tag-text-color" label="Text colour" value={s.textColor} onChange={(v) => onChange({ textColor: v })} />
          <ColorControl id="tag-background" label="Background" value={s.background} onChange={(v) => onChange({ background: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="contents" title="Label contents" description="Hide a field here and it disappears from both the preview and the print.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="tag-sku-size" label="SKU font" value={s.skuFontSizePt} onChange={(v) => onChange({ skuFontSizePt: v })} min={4} max={24} step={0.5} suffix="pt" />
          <SelectControl id="tag-sku-weight" label="SKU weight" value={s.skuWeight} onChange={(v) => onChange({ skuWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="tag-product-name-size" label="Product name font" value={s.productNameFontSizePt} onChange={(v) => onChange({ productNameFontSizePt: v })} min={4} max={18} step={0.5} suffix="pt" />
          <NumberControl id="tag-variant-size" label="Variant font" value={s.variantFontSizePt} onChange={(v) => onChange({ variantFontSizePt: v })} min={4} max={18} step={0.5} suffix="pt" />
          <NumberControl id="tag-price-size" label="Price font" value={s.priceFontSizePt} onChange={(v) => onChange({ priceFontSizePt: v })} min={6} max={36} step={0.5} suffix="pt" />
          <SelectControl id="tag-price-weight" label="Price weight" value={s.priceWeight} onChange={(v) => onChange({ priceWeight: v })} options={WEIGHT_OPTIONS} />
          <TextControl id="tag-price-prefix" label="Price prefix" value={s.pricePrefix} onChange={(v) => onChange({ pricePrefix: v })} maxLength={12} description="e.g. ৳ or BDT" />
        </div>
        <ToggleGrid
          label="Label fields"
          items={[
            { id: 'tag-show-sku', label: 'SKU', checked: s.showSku, onChange: (v) => onChange({ showSku: v }) },
            { id: 'tag-show-product-name', label: 'Product name', checked: s.showProductName, onChange: (v) => onChange({ showProductName: v }) },
            { id: 'tag-show-variant', label: 'Variant', checked: s.showVariant, onChange: (v) => onChange({ showVariant: v }) },
            { id: 'tag-show-price', label: 'Price', checked: s.showPrice, onChange: (v) => onChange({ showPrice: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="barcode" title="Barcode" description="EAN-13 with its mandatory quiet zone; the number line can be hidden.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="tag-barcode-height" label="Barcode height" value={s.barcodeHeightMm} onChange={(v) => onChange({ barcodeHeightMm: v })} min={6} max={40} step={0.5} suffix="mm" />
          <NumberControl id="tag-barcode-number-size" label="Barcode number font" value={s.barcodeNumberFontSizePt} onChange={(v) => onChange({ barcodeNumberFontSizePt: v })} min={4} max={18} step={0.5} suffix="pt" />
        </div>
        <ToggleGrid
          label="Barcode fields"
          items={[
            { id: 'tag-show-barcode', label: 'Barcode', checked: s.showBarcode, onChange: (v) => onChange({ showBarcode: v }) },
            { id: 'tag-show-barcode-number', label: 'Barcode number', checked: s.barcodeShowNumber, onChange: (v) => onChange({ barcodeShowNumber: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="layout" title="Sheet or roll layout" description="Orientation rotates the sheet; labels per row and column decide where page breaks fall.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl
            id="tag-layout-mode"
            label="Layout mode"
            value={s.layoutMode}
            onChange={(v) => onChange({ layoutMode: v })}
            options={[{ value: 'sheet', label: 'Sheet (rows × columns)' }, { value: 'roll', label: 'Roll (one label per page)' }]}
          />
          <SelectControl
            id="tag-page-orientation"
            label="Page orientation"
            value={s.pageOrientation}
            onChange={(v) => onChange({ pageOrientation: v })}
            options={[{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]}
          />
          <NumberControl id="tag-page-width" label="Page width" value={s.pageWidthMm} onChange={(v) => onChange({ pageWidthMm: v })} min={20} max={500} step={1} suffix="mm" description="Portrait sheet; landscape swaps the sides." />
          <NumberControl id="tag-page-height" label="Page height" value={s.pageHeightMm} onChange={(v) => onChange({ pageHeightMm: v })} min={20} max={500} step={1} suffix="mm" />
          <NumberControl id="tag-labels-per-row" label="Labels per row" value={s.labelsPerRow} onChange={(v) => onChange({ labelsPerRow: Math.max(1, Math.round(v)) })} min={1} max={20} step={1} />
          <NumberControl id="tag-labels-per-column" label="Labels per column" value={s.labelsPerColumn} onChange={(v) => onChange({ labelsPerColumn: Math.max(1, Math.round(v)) })} min={1} max={50} step={1} />
          <NumberControl id="tag-label-gap" label="Gap between labels" value={s.labelGapMm} onChange={(v) => onChange({ labelGapMm: v })} min={0} max={30} step={0.5} suffix="mm" />
          <NumberControl id="tag-sheet-margin-x" label="Sheet side margin" value={s.sheetMarginXMm} onChange={(v) => onChange({ sheetMarginXMm: v })} min={0} max={40} step={1} suffix="mm" />
          <NumberControl id="tag-sheet-margin-y" label="Sheet top/bottom margin" value={s.sheetMarginYMm} onChange={(v) => onChange({ sheetMarginYMm: v })} min={0} max={40} step={1} suffix="mm" />
        </div>
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
