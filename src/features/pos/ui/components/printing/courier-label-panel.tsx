'use client';

import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import {
  ColorControl,
  FONT_OPTIONS,
  NumberControl,
  SelectControl,
  SettingsGroupItem,
  SettingsGroups,
  TextControl,
  ToggleControl,
  ToggleGrid,
  WEIGHT_OPTIONS,
} from './controls';

export function CourierLabelPanel({
  settings: s,
  onChange,
}: {
  settings: CourierLabelSettings;
  onChange: (patch: Partial<CourierLabelSettings>) => void;
}) {
  return (
    <SettingsGroups defaultValue={['page']}>
      <SettingsGroupItem value="page" title="Label size" description="The physical label in millimetres; the safe margin keeps content off the edge.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="courier-label-width" label="Label width" value={s.labelWidthMm} onChange={(v) => onChange({ labelWidthMm: v })} min={40} max={300} step={1} suffix="mm" />
          <NumberControl id="courier-label-height" label="Label height" value={s.labelHeightMm} onChange={(v) => onChange({ labelHeightMm: v })} min={30} max={300} step={1} suffix="mm" />
          <NumberControl id="courier-safe-margin" label="Safe margin" value={s.safeMarginMm} onChange={(v) => onChange({ safeMarginMm: v })} min={0} max={10} step={0.5} suffix="mm" />
          <NumberControl id="courier-border-width" label="Border thickness" value={s.borderWidthMm} onChange={(v) => onChange({ borderWidthMm: v })} min={0} max={2} step={0.1} suffix="mm" />
          <ColorControl id="courier-border-color" label="Border colour" value={s.borderColor} onChange={(v) => onChange({ borderColor: v })} />
          <NumberControl id="courier-header-ratio" label="Header share" value={s.headerRatioPercent} onChange={(v) => onChange({ headerRatioPercent: v })} min={35} max={75} step={1} suffix="%" hint="How much of the label the recipient block may use." />
          <NumberControl id="courier-section-spacing" label="Section spacing" value={s.sectionSpacingMm} onChange={(v) => onChange({ sectionSpacingMm: v })} min={0} max={6} step={0.1} suffix="mm" />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="typography" title="Typography and colours">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl id="courier-font-family" label="Font family" value={s.fontFamily} onChange={(v) => onChange({ fontFamily: v })} options={FONT_OPTIONS} />
          <NumberControl id="courier-font-size" label="Base font size" value={s.fontSizePt} onChange={(v) => onChange({ fontSizePt: v })} min={5} max={12} step={0.25} suffix="pt" />
          <NumberControl id="courier-line-height" label="Line height" value={s.lineHeight} onChange={(v) => onChange({ lineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
          <ColorControl id="courier-text-color" label="Text colour" value={s.textColor} onChange={(v) => onChange({ textColor: v })} />
          <ColorControl id="courier-background" label="Background" value={s.background} onChange={(v) => onChange({ background: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="brand" title="Brand and order number">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-brand-name" label="Brand / business name" value={s.brandName} onChange={(v) => onChange({ brandName: v })} maxLength={120} hint="Blank uses the order's brand." className="sm:col-span-2" />
          <NumberControl id="courier-brand-size" label="Brand font" value={s.brandFontSizePt} onChange={(v) => onChange({ brandFontSizePt: v })} min={6} max={20} step={0.5} suffix="pt" />
          <SelectControl id="courier-brand-weight" label="Brand weight" value={s.brandWeight} onChange={(v) => onChange({ brandWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="courier-order-size" label="Order number font" value={s.orderFontSizePt} onChange={(v) => onChange({ orderFontSizePt: v })} min={6} max={18} step={0.5} suffix="pt" />
          <SelectControl id="courier-order-weight" label="Order number weight" value={s.orderWeight} onChange={(v) => onChange({ orderWeight: v })} options={WEIGHT_OPTIONS} />
        </div>
        <ToggleGrid
          label="Identity fields"
          items={[
            { id: 'courier-show-brand', label: 'Brand name', checked: s.showBrand, onChange: (v) => onChange({ showBrand: v }) },
            { id: 'courier-show-order', label: 'Order number', checked: s.showOrderCode, onChange: (v) => onChange({ showOrderCode: v }) },
            { id: 'courier-show-courier', label: 'Courier name', checked: s.showCourierName, onChange: (v) => onChange({ showCourierName: v }) },
            { id: 'courier-show-consignment', label: 'Consignment ID', checked: s.showConsignment, onChange: (v) => onChange({ showConsignment: v }) },
            { id: 'courier-show-page-indicator', label: 'Page / continuation indicator', checked: s.showPageIndicator, onChange: (v) => onChange({ showPageIndicator: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl
            id="courier-page-indicator-format"
            label="Page indicator format"
            value={s.pageIndicatorFormat}
            onChange={(v) => onChange({ pageIndicatorFormat: v })}
            options={[{ value: 'fraction', label: '1/2' }, { value: 'page-n', label: 'Page 1 of 2' }]}
          />
          <NumberControl id="courier-consignment-size" label="Consignment font" value={s.consignmentFontSizePt} onChange={(v) => onChange({ consignmentFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="recipient" title="Recipient">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="courier-customer-size" label="Customer name font" value={s.customerFontSizePt} onChange={(v) => onChange({ customerFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
          <SelectControl id="courier-customer-weight" label="Customer name weight" value={s.customerWeight} onChange={(v) => onChange({ customerWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="courier-phone-size" label="Phone font" value={s.phoneFontSizePt} onChange={(v) => onChange({ phoneFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
          <NumberControl id="courier-address-size" label="Address font" value={s.addressFontSizePt} onChange={(v) => onChange({ addressFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
        </div>
        <ToggleGrid
          label="Recipient fields"
          items={[
            { id: 'courier-show-customer', label: 'Recipient name', checked: s.showCustomerName, onChange: (v) => onChange({ showCustomerName: v }) },
            { id: 'courier-show-phone', label: 'Phone number', checked: s.showPhone, onChange: (v) => onChange({ showPhone: v }) },
            { id: 'courier-show-address', label: 'Address', checked: s.showAddress, onChange: (v) => onChange({ showAddress: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="barcode" title="Barcode" description="Quiet zones and a minimum module width are enforced so the barcode stays scannable.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl
            id="courier-barcode-position"
            label="Barcode position"
            value={s.barcodePosition}
            onChange={(v) => onChange({ barcodePosition: v })}
            options={[{ value: 'right', label: 'Right of the recipient' }, { value: 'bottom', label: 'Full width below the header' }]}
          />
          <NumberControl id="courier-barcode-height" label="Barcode height" value={s.barcodeHeightMm} onChange={(v) => onChange({ barcodeHeightMm: v })} min={6} max={40} step={0.5} suffix="mm" />
          <NumberControl id="courier-barcode-margin" label="Barcode margin" value={s.barcodeMarginMm} onChange={(v) => onChange({ barcodeMarginMm: v })} min={0} max={6} step={0.05} suffix="mm" />
          <NumberControl id="courier-barcode-quiet-zone" label="Quiet zone" value={s.barcodeQuietZoneMm} onChange={(v) => onChange({ barcodeQuietZoneMm: v })} min={2} max={8} step={0.5} suffix="mm" hint="Light margin required on both sides." />
        </div>
        <ToggleGrid
          label="Barcode fields"
          items={[
            { id: 'courier-show-barcode', label: 'Barcode', checked: s.showBarcode, onChange: (v) => onChange({ showBarcode: v }) },
            { id: 'courier-barcode-value', label: 'Barcode number under the bars', checked: s.barcodeShowValue, onChange: (v) => onChange({ barcodeShowValue: v }) },
            { id: 'courier-show-cod', label: 'COD amount block', checked: s.showCod, onChange: (v) => onChange({ showCod: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-cod-label" label="COD label" value={s.codLabel} onChange={(v) => onChange({ codLabel: v })} maxLength={20} />
          <TextControl id="courier-prepaid-label" label="Prepaid label" value={s.prepaidLabel} onChange={(v) => onChange({ prepaidLabel: v })} maxLength={20} />
          <NumberControl id="courier-cod-size" label="COD amount font" value={s.codFontSizePt} onChange={(v) => onChange({ codFontSizePt: v })} min={6} max={20} step={0.5} suffix="pt" />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="items" title="Item list" description="Long lists continue on another label page instead of shrinking below readability.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-items-heading" label="Items heading" value={s.itemsHeading} onChange={(v) => onChange({ itemsHeading: v })} maxLength={20} />
          <NumberControl id="courier-items-size" label="Items font" value={s.itemsFontSizePt} onChange={(v) => onChange({ itemsFontSizePt: v })} min={5} max={12} step={0.25} suffix="pt" />
          <NumberControl id="courier-items-heading-size" label="Heading font" value={s.itemsHeadingFontSizePt} onChange={(v) => onChange({ itemsHeadingFontSizePt: v })} min={4} max={12} step={0.25} suffix="pt" />
        </div>
        <ToggleControl id="courier-show-items" label="Item list" checked={s.showItems} onChange={(v) => onChange({ showItems: v })} />
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
