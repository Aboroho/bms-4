'use client';

import { Button } from '@/components/ui/button';
import type { ThermalInvoiceSettings } from '@/features/pos/schemas/printing-settings.schema';
import { THERMAL_PAPER_WIDTH_PRESETS, clampThermalContentWidth } from '@/features/pos/domain/print-documents';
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
  TextareaControl,
  ToggleControl,
  ToggleGrid,
  WEIGHT_OPTIONS,
} from './controls';

const MIN_PAPER_MM = 40;
const MAX_PAPER_MM = 120;

export function ThermalInvoicePanel({
  settings: s,
  onChange,
}: {
  settings: ThermalInvoiceSettings;
  onChange: (patch: Partial<ThermalInvoiceSettings>) => void;
}) {
  const setLabel = (key: keyof ThermalInvoiceSettings['labels'], value: string) =>
    onChange({ labels: { ...s.labels, [key]: value } });

  // The paper width is a *roll*: type any width in range or use a preset.
  // Every change re-fits the text column so the content can never outgrow the
  // physical paper (the value itself is validated 40–120 mm by the schema).
  const setPaperWidth = (width: number) => {
    const patch: Partial<ThermalInvoiceSettings> = { paperWidthMm: width };
    // Only re-fit once the typed value is inside the valid range, so a
    // half-typed "5" or "10" does not destroy the configured content width.
    if (width >= MIN_PAPER_MM && width <= MAX_PAPER_MM) {
      patch.contentWidthMm = clampThermalContentWidth(s, width);
    }
    onChange(patch);
  };

  return (
    <SettingsGroups defaultValue={['page']}>
      <SettingsGroupItem value="page" title="Page and spacing" description="Paper width, text column, margins and row spacing in millimetres.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl
            id="thermal-paper-width"
            label="Paper width"
            value={s.paperWidthMm}
            onChange={setPaperWidth}
            min={MIN_PAPER_MM}
            max={MAX_PAPER_MM}
            step={1}
            suffix="mm"
            description={`Roll width. 58 mm and 80 mm are the common sizes; custom values are ${MIN_PAPER_MM}–${MAX_PAPER_MM} mm.`}
          />
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3">
            <span className="text-xs text-muted-foreground">Common rolls:</span>
            {THERMAL_PAPER_WIDTH_PRESETS.map((width) => (
              <Button
                key={width}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-xs"
                aria-label={`Set paper width to ${width} millimetres`}
                aria-pressed={s.paperWidthMm === width}
                onClick={() => setPaperWidth(width)}
              >
                {width} mm
              </Button>
            ))}
          </div>
          <NumberControl id="thermal-content-width" label="Content width" value={s.contentWidthMm} onChange={(v) => onChange({ contentWidthMm: v })} min={30} max={120} suffix="mm" description="Printable text column; it shrinks automatically when the paper gets narrower." />
          <NumberControl id="thermal-margin-top" label="Top margin" value={s.marginTopMm} onChange={(v) => onChange({ marginTopMm: v })} min={0} max={20} step={0.5} suffix="mm" />
          <NumberControl id="thermal-margin-bottom" label="Bottom margin" value={s.marginBottomMm} onChange={(v) => onChange({ marginBottomMm: v })} min={0} max={30} step={0.5} suffix="mm" />
          <NumberControl
            id="thermal-margin-x"
            label="Side margin"
            value={s.marginXMm}
            onChange={(v) =>
              onChange({ marginXMm: v, contentWidthMm: clampThermalContentWidth({ ...s, marginXMm: v }, s.paperWidthMm) })
            }
            min={0}
            max={20}
            step={0.5}
            suffix="mm"
          />
          <NumberControl id="thermal-section-spacing" label="Section spacing" value={s.sectionSpacingMm} onChange={(v) => onChange({ sectionSpacingMm: v })} min={0} max={10} step={0.5} suffix="mm" />
          <NumberControl id="thermal-row-spacing" label="Row spacing" value={s.rowSpacingMm} onChange={(v) => onChange({ rowSpacingMm: v })} min={0} max={6} step={0.25} suffix="mm" />
          <SelectControl
            id="thermal-divider-style"
            label="Divider style"
            value={s.dividerStyle}
            onChange={(v) => onChange({ dividerStyle: v })}
            options={[
              { value: 'dashed', label: 'Dashed' },
              { value: 'solid', label: 'Solid' },
              { value: 'dotted', label: 'Dotted' },
              { value: 'none', label: 'None' },
            ]}
          />
          <NumberControl id="thermal-divider-width" label="Divider thickness" value={s.dividerWidthMm} onChange={(v) => onChange({ dividerWidthMm: v })} min={0.1} max={1} step={0.05} suffix="mm" />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="typography" title="Typography and colours" description="Only fonts that are installed in the print engine are offered.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl id="thermal-font-family" label="Font family" value={s.fontFamily} onChange={(v) => onChange({ fontFamily: v })} options={FONT_OPTIONS} />
          <NumberControl id="thermal-font-size" label="Base font size" value={s.fontSizePt} onChange={(v) => onChange({ fontSizePt: v })} min={7} max={14} step={0.5} suffix="pt" />
          <NumberControl id="thermal-line-height" label="Line height" value={s.lineHeight} onChange={(v) => onChange({ lineHeight: v })} min={1} max={2.5} step={0.05} suffix="×" />
          <ColorControl id="thermal-text-color" label="Text colour" value={s.textColor} onChange={(v) => onChange({ textColor: v })} />
          <ColorControl id="thermal-background" label="Background" value={s.background} onChange={(v) => onChange({ background: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="header" title="Business header" description="Logo dimensions are physical millimetres, so the preview matches the paper.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="thermal-business-name" label="Business name" value={s.businessName} onChange={(v) => onChange({ businessName: v })} maxLength={120} description="Blank uses the store name." className="sm:col-span-2" />
          <TextControl id="thermal-business-phone" label="Contact number" value={s.businessPhone} onChange={(v) => onChange({ businessPhone: v })} maxLength={60} />
          <TextControl id="thermal-business-address" label="Address" value={s.businessAddress} onChange={(v) => onChange({ businessAddress: v })} maxLength={300} className="sm:col-span-2 lg:col-span-3" />
          <TextControl id="thermal-logo-url" label="Logo URL" value={s.logoUrl} onChange={(v) => onChange({ logoUrl: v })} maxLength={1000} className="sm:col-span-2 lg:col-span-3" />
          <NumberControl id="thermal-logo-width" label="Logo width" value={s.logoWidthMm} onChange={(v) => onChange({ logoWidthMm: v })} min={8} max={90} step={0.5} suffix="mm" />
          <NumberControl id="thermal-logo-height" label="Logo height" value={s.logoHeightMm} onChange={(v) => onChange({ logoHeightMm: v })} min={4} max={60} step={0.5} suffix="mm" />
          <NumberControl id="thermal-business-name-size" label="Business name font" value={s.businessNameFontSizePt} onChange={(v) => onChange({ businessNameFontSizePt: v })} min={9} max={24} step={0.5} suffix="pt" />
          <SelectControl id="thermal-business-name-weight" label="Business name weight" value={s.businessNameWeight} onChange={(v) => onChange({ businessNameWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="thermal-header-align" label="Header alignment" value={s.headerAlign} onChange={(v) => onChange({ headerAlign: v })} options={ALIGN_OPTIONS} />
        </div>
        <ToggleGrid
          label="Header fields"
          items={[
            { id: 'thermal-show-logo', label: 'Business logo', checked: s.showLogo, onChange: (v) => onChange({ showLogo: v }) },
            { id: 'thermal-show-business-name', label: 'Business name', checked: s.showBusinessName, onChange: (v) => onChange({ showBusinessName: v }) },
            { id: 'thermal-show-store-name', label: 'Store name', checked: s.showStoreName, onChange: (v) => onChange({ showStoreName: v }) },
            { id: 'thermal-show-address', label: 'Business address', checked: s.showBusinessAddress, onChange: (v) => onChange({ showBusinessAddress: v }) },
            { id: 'thermal-show-phone', label: 'Business phone', checked: s.showBusinessPhone, onChange: (v) => onChange({ showBusinessPhone: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="title" title="Title and sale details" description="Every line can be hidden on its own and renamed below.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="thermal-title-text" label="Invoice title" value={s.titleText} onChange={(v) => onChange({ titleText: v })} maxLength={40} />
          <NumberControl id="thermal-title-size" label="Title font" value={s.titleFontSizePt} onChange={(v) => onChange({ titleFontSizePt: v })} min={8} max={24} step={0.5} suffix="pt" />
          <SelectControl id="thermal-title-weight" label="Title weight" value={s.titleWeight} onChange={(v) => onChange({ titleWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="thermal-title-align" label="Title alignment" value={s.titleAlign} onChange={(v) => onChange({ titleAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="thermal-title-spacing" label="Title letter spacing" value={s.titleLetterSpacingPx} onChange={(v) => onChange({ titleLetterSpacingPx: v })} min={0} max={4} step={0.1} suffix="px" />
        </div>
        <ToggleGrid
          label="Sale detail fields"
          items={[
            { id: 'thermal-show-title', label: 'Invoice title', checked: s.showTitle, onChange: (v) => onChange({ showTitle: v }) },
            { id: 'thermal-show-invoice-number', label: 'Invoice number', checked: s.showInvoiceNumber, onChange: (v) => onChange({ showInvoiceNumber: v }) },
            { id: 'thermal-show-date', label: 'Date', checked: s.showDate, onChange: (v) => onChange({ showDate: v }) },
            { id: 'thermal-show-channel', label: 'Sales channel', checked: s.showChannel, onChange: (v) => onChange({ showChannel: v }) },
            { id: 'thermal-show-customer', label: 'Customer name', checked: s.showCustomer, onChange: (v) => onChange({ showCustomer: v }) },
            { id: 'thermal-show-customer-phone', label: 'Customer phone', checked: s.showCustomerPhone, onChange: (v) => onChange({ showCustomerPhone: v }) },
            { id: 'thermal-show-cashier', label: 'Cashier', checked: s.showCashier, onChange: (v) => onChange({ showCashier: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="thermal-label-invoice" label="“Invoice” label" value={s.labels.invoice} onChange={(v) => setLabel('invoice', v)} />
          <TextControl id="thermal-label-date" label="“Date” label" value={s.labels.date} onChange={(v) => setLabel('date', v)} />
          <TextControl id="thermal-label-channel" label="“Channel” label" value={s.labels.channel} onChange={(v) => setLabel('channel', v)} />
          <TextControl id="thermal-label-customer" label="“Customer” label" value={s.labels.customer} onChange={(v) => setLabel('customer', v)} />
          <TextControl id="thermal-label-phone" label="“Phone” label" value={s.labels.phone} onChange={(v) => setLabel('phone', v)} />
          <TextControl id="thermal-label-cashier" label="“Cashier” label" value={s.labels.cashier} onChange={(v) => setLabel('cashier', v)} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="items" title="Item table" description="Hide individual columns when the paper is too narrow.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="thermal-item-size" label="Item font" value={s.itemFontSizePt} onChange={(v) => onChange({ itemFontSizePt: v })} min={7} max={14} step={0.5} suffix="pt" />
          <SelectControl id="thermal-item-weight" label="Item weight" value={s.itemWeight} onChange={(v) => onChange({ itemWeight: v })} options={WEIGHT_OPTIONS} />
        </div>
        <ToggleGrid
          label="Item columns"
          items={[
            { id: 'thermal-show-items', label: 'Item table', checked: s.showItems, onChange: (v) => onChange({ showItems: v }) },
            { id: 'thermal-items-sku', label: 'SKU', checked: s.itemsShowSku, onChange: (v) => onChange({ itemsShowSku: v }) },
            { id: 'thermal-items-variant', label: 'Variant', checked: s.itemsShowVariant, onChange: (v) => onChange({ itemsShowVariant: v }) },
            { id: 'thermal-items-quantity', label: 'Quantity', checked: s.itemsShowQuantity, onChange: (v) => onChange({ itemsShowQuantity: v }) },
            { id: 'thermal-items-unit-price', label: 'Unit price', checked: s.itemsShowUnitPrice, onChange: (v) => onChange({ itemsShowUnitPrice: v }) },
            { id: 'thermal-items-discount', label: 'Line discount', checked: s.itemsShowDiscount, onChange: (v) => onChange({ itemsShowDiscount: v }) },
            { id: 'thermal-items-line-total', label: 'Line total', checked: s.itemsShowLineTotal, onChange: (v) => onChange({ itemsShowLineTotal: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="thermal-label-item" label="“Item” label" value={s.labels.item} onChange={(v) => setLabel('item', v)} />
          <TextControl id="thermal-label-quantity" label="“Qty” label" value={s.labels.quantity} onChange={(v) => setLabel('quantity', v)} />
          <TextControl id="thermal-label-unit-price" label="“Price” label" value={s.labels.unitPrice} onChange={(v) => setLabel('unitPrice', v)} />
          <TextControl id="thermal-label-line-total" label="“Total” label" value={s.labels.lineTotal} onChange={(v) => setLabel('lineTotal', v)} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="totals" title="Totals" description="Each money line toggles separately; the amount always comes from the order.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="thermal-totals-size" label="Totals font" value={s.totalsFontSizePt} onChange={(v) => onChange({ totalsFontSizePt: v })} min={7} max={14} step={0.5} suffix="pt" />
        </div>
        <ToggleGrid
          label="Totals lines"
          items={[
            { id: 'thermal-totals-subtotal', label: 'Subtotal', checked: s.totalsShowSubtotal, onChange: (v) => onChange({ totalsShowSubtotal: v }) },
            { id: 'thermal-totals-line-discounts', label: 'Line discounts', checked: s.totalsShowLineDiscounts, onChange: (v) => onChange({ totalsShowLineDiscounts: v }) },
            { id: 'thermal-totals-order-discount', label: 'Order discount', checked: s.totalsShowOrderDiscount, onChange: (v) => onChange({ totalsShowOrderDiscount: v }) },
            { id: 'thermal-totals-delivery', label: 'Delivery charge', checked: s.totalsShowDelivery, onChange: (v) => onChange({ totalsShowDelivery: v }) },
            { id: 'thermal-totals-payable', label: 'Total payable', checked: s.totalsShowTotalPayable, onChange: (v) => onChange({ totalsShowTotalPayable: v }) },
            { id: 'thermal-totals-paid', label: 'Total paid', checked: s.totalsShowTotalPaid, onChange: (v) => onChange({ totalsShowTotalPaid: v }) },
            { id: 'thermal-totals-collected', label: 'Amount collected', checked: s.totalsShowCollected, onChange: (v) => onChange({ totalsShowCollected: v }) },
            { id: 'thermal-totals-cod', label: 'Courier COD amount', checked: s.totalsShowCod, onChange: (v) => onChange({ totalsShowCod: v }) },
            { id: 'thermal-totals-outstanding', label: 'Outstanding', checked: s.totalsShowOutstanding, onChange: (v) => onChange({ totalsShowOutstanding: v }) },
            { id: 'thermal-totals-change', label: 'Change', checked: s.totalsShowChange, onChange: (v) => onChange({ totalsShowChange: v }) },
            { id: 'thermal-totals-refunded', label: 'Refunded', checked: s.totalsShowRefunded, onChange: (v) => onChange({ totalsShowRefunded: v }) },
          ]}
        />
        <ToggleControl id="thermal-totals-bold" label="Emphasise the total payable row" checked={s.totalsBoldGrandTotal} onChange={(v) => onChange({ totalsBoldGrandTotal: v })} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="thermal-label-subtotal" label="Subtotal label" value={s.labels.subtotal} onChange={(v) => setLabel('subtotal', v)} />
          <TextControl id="thermal-label-line-discounts" label="Line discounts label" value={s.labels.lineDiscounts} onChange={(v) => setLabel('lineDiscounts', v)} />
          <TextControl id="thermal-label-order-discount" label="Order discount label" value={s.labels.orderDiscount} onChange={(v) => setLabel('orderDiscount', v)} />
          <TextControl id="thermal-label-delivery" label="Delivery charge label" value={s.labels.delivery} onChange={(v) => setLabel('delivery', v)} />
          <TextControl id="thermal-label-total-payable" label="Total payable label" value={s.labels.totalPayable} onChange={(v) => setLabel('totalPayable', v)} />
          <TextControl id="thermal-label-total-paid" label="Total paid label" value={s.labels.totalPaid} onChange={(v) => setLabel('totalPaid', v)} />
          <TextControl id="thermal-label-collected" label="Amount collected label" value={s.labels.collected} onChange={(v) => setLabel('collected', v)} />
          <TextControl id="thermal-label-cod" label="Courier COD label" value={s.labels.cod} onChange={(v) => setLabel('cod', v)} />
          <TextControl id="thermal-label-outstanding" label="Outstanding label" value={s.labels.outstanding} onChange={(v) => setLabel('outstanding', v)} />
          <TextControl id="thermal-label-change" label="Change label" value={s.labels.change} onChange={(v) => setLabel('change', v)} />
          <TextControl id="thermal-label-refunded" label="Refunded label" value={s.labels.refunded} onChange={(v) => setLabel('refunded', v)} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="footer" title="Footer" description="Multiline notes keep their line breaks on the receipt.">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberControl id="thermal-footer-size" label="Footer font" value={s.footerFontSizePt} onChange={(v) => onChange({ footerFontSizePt: v })} min={6} max={14} step={0.5} suffix="pt" />
          <SelectControl id="thermal-footer-align" label="Footer alignment" value={s.footerAlign} onChange={(v) => onChange({ footerAlign: v })} options={ALIGN_OPTIONS} />
          <TextareaControl id="thermal-footer-message" label="Footer message" value={s.footerMessage} onChange={(v) => onChange({ footerMessage: v })} maxLength={300} className="sm:col-span-2" />
          <TextareaControl id="thermal-footer-note" label="Footer note" value={s.footerNote} onChange={(v) => onChange({ footerNote: v })} maxLength={300} className="sm:col-span-2" />
        </div>
        <ToggleControl id="thermal-show-footer" label="Footer" checked={s.showFooter} onChange={(v) => onChange({ showFooter: v })} />
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
