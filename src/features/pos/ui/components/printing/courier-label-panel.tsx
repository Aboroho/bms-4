'use client';

import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { ImagePicker } from '@/components/shared/image-picker';
import {
  ALIGN_OPTIONS,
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

/**
 * A field's optional colour override. "Inherit text colour" (on) stores null
 * so the field follows the label-wide text colour; switching it off pins the
 * shown colour as the field's own.
 */
function FieldColorControl({
  id,
  label,
  value,
  fallback,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  fallback: string;
  onChange: (value: string | null) => void;
}) {
  return (
    <div className="space-y-2">
      <ColorControl id={id} label={label} value={value ?? fallback} onChange={(v) => onChange(v)} />
      <ToggleControl id={`${id}-inherit`} label="Inherit text colour" checked={value === null} onChange={(inherit) => onChange(inherit ? null : fallback)} />
    </div>
  );
}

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
          <NumberControl id="courier-section-spacing" label="Section spacing" value={s.sectionSpacingMm} onChange={(v) => onChange({ sectionSpacingMm: v })} min={0} max={6} step={0.1} suffix="mm" description="Spacing inside the recipient block; the block itself takes only the height its fields need." />
          <NumberControl id="courier-items-top-gap" label="Gap before items" value={s.itemsTopGapMm} onChange={(v) => onChange({ itemsTopGapMm: v })} min={0} max={6} step={0.1} suffix="mm" description="Space between the header and the item table." />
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
          <TextControl id="courier-brand-name" label="Brand / business name" value={s.brandName} onChange={(v) => onChange({ brandName: v })} maxLength={120} description="Blank uses the order's brand." className="sm:col-span-2" />
          <NumberControl id="courier-brand-size" label="Brand font" value={s.brandFontSizePt} onChange={(v) => onChange({ brandFontSizePt: v })} min={6} max={20} step={0.5} suffix="pt" />
          <SelectControl id="courier-brand-weight" label="Brand weight" value={s.brandWeight} onChange={(v) => onChange({ brandWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-brand-align" label="Brand alignment" value={s.brandAlign} onChange={(v) => onChange({ brandAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-brand-line-height" label="Brand line height" value={s.brandLineHeight} onChange={(v) => onChange({ brandLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
          <NumberControl id="courier-order-size" label="Order number font" value={s.orderFontSizePt} onChange={(v) => onChange({ orderFontSizePt: v })} min={6} max={18} step={0.5} suffix="pt" />
          <SelectControl id="courier-order-weight" label="Order number weight" value={s.orderWeight} onChange={(v) => onChange({ orderWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-order-align" label="Order number alignment" value={s.orderAlign} onChange={(v) => onChange({ orderAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-order-line-height" label="Order number line height" value={s.orderLineHeight} onChange={(v) => onChange({ orderLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-2 sm:col-span-2">
            <p className="text-sm font-medium">Brand image</p>
            <ImagePicker
              value={s.logoUrl || null}
              onChange={(url) => onChange({ logoUrl: url ?? '' })}
              label="Brand logo"
              uploadLabel="Upload brand image"
              urlLabel="Paste brand image URL"
            />
            <p className="text-xs text-muted-foreground">Upload a file or paste an image URL. Aspect ratio is preserved inside the box; blank shows no image.</p>
          </div>
          <NumberControl id="courier-logo-width" label="Brand image width" value={s.logoWidthMm} onChange={(v) => onChange({ logoWidthMm: v })} min={8} max={90} step={1} suffix="mm" />
          <NumberControl id="courier-logo-height" label="Brand image height" value={s.logoHeightMm} onChange={(v) => onChange({ logoHeightMm: v })} min={4} max={60} step={1} suffix="mm" description="Reserved in the layout so the image can never overlap the details." />
        </div>
        <ToggleGrid
          label="Identity fields"
          items={[
            { id: 'courier-show-brand', label: 'Brand name', checked: s.showBrand, onChange: (v) => onChange({ showBrand: v }) },
            { id: 'courier-show-logo', label: 'Brand image', checked: s.showLogo, onChange: (v) => onChange({ showLogo: v }) },
            { id: 'courier-logo-grayscale', label: 'Brand image grayscale', checked: s.logoGrayscale, onChange: (v) => onChange({ logoGrayscale: v }) },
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
          <SelectControl id="courier-consignment-weight" label="Consignment weight" value={s.consignmentWeight} onChange={(v) => onChange({ consignmentWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-consignment-align" label="Consignment alignment" value={s.consignmentAlign} onChange={(v) => onChange({ consignmentAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-consignment-line-height" label="Consignment line height" value={s.consignmentLineHeight} onChange={(v) => onChange({ consignmentLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
          <SelectControl id="courier-name-weight" label="Courier name weight" value={s.courierNameWeight} onChange={(v) => onChange({ courierNameWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-name-align" label="Courier name alignment" value={s.courierNameAlign} onChange={(v) => onChange({ courierNameAlign: v })} options={ALIGN_OPTIONS} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="recipient" title="Recipient">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="courier-customer-size" label="Customer name font" value={s.customerFontSizePt} onChange={(v) => onChange({ customerFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
          <SelectControl id="courier-customer-weight" label="Customer name weight" value={s.customerWeight} onChange={(v) => onChange({ customerWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-customer-align" label="Customer name alignment" value={s.customerAlign} onChange={(v) => onChange({ customerAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-customer-top-gap" label="Gap above recipient name" value={s.customerTopGapMm} onChange={(v) => onChange({ customerTopGapMm: v })} min={0} max={6} step={0.1} suffix="mm" />
          <NumberControl id="courier-phone-size" label="Phone font" value={s.phoneFontSizePt} onChange={(v) => onChange({ phoneFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
          <SelectControl id="courier-phone-weight" label="Phone weight" value={s.phoneWeight} onChange={(v) => onChange({ phoneWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-phone-align" label="Phone alignment" value={s.phoneAlign} onChange={(v) => onChange({ phoneAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-address-size" label="Address font" value={s.addressFontSizePt} onChange={(v) => onChange({ addressFontSizePt: v })} min={5} max={14} step={0.5} suffix="pt" />
          <SelectControl id="courier-address-weight" label="Address weight" value={s.addressWeight} onChange={(v) => onChange({ addressWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-address-align" label="Address alignment" value={s.addressAlign} onChange={(v) => onChange({ addressAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-address-line-height" label="Address line height" value={s.addressLineHeight} onChange={(v) => onChange({ addressLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
        </div>
        <ToggleGrid
          label="Recipient fields"
          items={[
            { id: 'courier-show-customer', label: 'Recipient name', checked: s.showCustomerName, onChange: (v) => onChange({ showCustomerName: v }) },
            { id: 'courier-show-phone', label: 'Phone number', checked: s.showPhone, onChange: (v) => onChange({ showPhone: v }) },
            { id: 'courier-show-address', label: 'Address', checked: s.showAddress, onChange: (v) => onChange({ showAddress: v }) },
            { id: 'courier-show-booked', label: 'Booked date', checked: s.showBookedAt, onChange: (v) => onChange({ showBookedAt: v }) },
            { id: 'courier-show-printed', label: 'Printed-on footer', checked: s.showPrintedOn, onChange: (v) => onChange({ showPrintedOn: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-booked-label" label="Booked label" value={s.bookedLabel} onChange={(v) => onChange({ bookedLabel: v })} maxLength={20} description="Shown under the order number." />
          <NumberControl id="courier-booked-size" label="Booked font" value={s.bookedFontSizePt} onChange={(v) => onChange({ bookedFontSizePt: v })} min={5} max={12} step={0.25} suffix="pt" />
          <SelectControl id="courier-booked-weight" label="Booked weight" value={s.bookedWeight} onChange={(v) => onChange({ bookedWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="courier-dates-line-height" label="Booked line height" value={s.datesLineHeight} onChange={(v) => onChange({ datesLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
          <TextControl id="courier-printed-label" label="Printed-on label" value={s.printedLabel} onChange={(v) => onChange({ printedLabel: v })} maxLength={20} description="Bottom-right footer of every page." />
          <NumberControl id="courier-printed-size" label="Printed-on font" value={s.printedOnFontSizePt} onChange={(v) => onChange({ printedOnFontSizePt: v })} min={5} max={12} step={0.25} suffix="pt" />
          <SelectControl id="courier-printed-weight" label="Printed-on weight" value={s.printedOnWeight} onChange={(v) => onChange({ printedOnWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="courier-printed-line-height" label="Printed-on line height" value={s.printedOnLineHeight} onChange={(v) => onChange({ printedOnLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
        </div>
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
          <NumberControl id="courier-barcode-quiet-zone" label="Quiet zone" value={s.barcodeQuietZoneMm} onChange={(v) => onChange({ barcodeQuietZoneMm: v })} min={2} max={8} step={0.5} suffix="mm" description="Light margin required on both sides." />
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
          <SelectControl id="courier-cod-weight" label="COD amount weight" value={s.codWeight} onChange={(v) => onChange({ codWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-barcode-value-weight" label="Barcode number weight" value={s.barcodeValueWeight} onChange={(v) => onChange({ barcodeValueWeight: v })} options={WEIGHT_OPTIONS} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="items" title="Item list" description="Long lists continue on another label page instead of shrinking below readability.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-items-heading" label="Items heading" value={s.itemsHeading} onChange={(v) => onChange({ itemsHeading: v })} maxLength={20} />
          <NumberControl id="courier-items-size" label="Items font" value={s.itemsFontSizePt} onChange={(v) => onChange({ itemsFontSizePt: v })} min={5} max={12} step={0.25} suffix="pt" />
          <SelectControl id="courier-items-weight" label="Items weight" value={s.itemsWeight} onChange={(v) => onChange({ itemsWeight: v })} options={WEIGHT_OPTIONS} />
          <NumberControl id="courier-items-heading-size" label="Heading font" value={s.itemsHeadingFontSizePt} onChange={(v) => onChange({ itemsHeadingFontSizePt: v })} min={4} max={12} step={0.25} suffix="pt" />
          <SelectControl id="courier-items-heading-weight" label="Heading weight" value={s.itemsHeadingWeight} onChange={(v) => onChange({ itemsHeadingWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="courier-items-heading-align" label="Heading alignment" value={s.itemsHeadingAlign} onChange={(v) => onChange({ itemsHeadingAlign: v })} options={ALIGN_OPTIONS} />
          <NumberControl id="courier-items-heading-line-height" label="Heading line height" value={s.itemsHeadingLineHeight} onChange={(v) => onChange({ itemsHeadingLineHeight: v })} min={1} max={1.8} step={0.02} suffix="×" />
          <NumberControl id="courier-items-heading-gap" label="Gap below heading" value={s.itemsHeadingGapMm} onChange={(v) => onChange({ itemsHeadingGapMm: v })} min={0} max={4} step={0.1} suffix="mm" />
        </div>
        <ToggleControl id="courier-show-items" label="Item list" checked={s.showItems} onChange={(v) => onChange({ showItems: v })} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="courier-sku-heading" label="SKU column heading" value={s.skuHeading} onChange={(v) => onChange({ skuHeading: v })} maxLength={20} />
          <TextControl id="courier-price-heading" label="Price column heading" value={s.priceHeading} onChange={(v) => onChange({ priceHeading: v })} maxLength={20} />
          <TextControl id="courier-qty-heading" label="Quantity column heading" value={s.qtyHeading} onChange={(v) => onChange({ qtyHeading: v })} maxLength={20} />
          <TextControl id="courier-total-heading" label="Total column heading" value={s.totalHeading} onChange={(v) => onChange({ totalHeading: v })} maxLength={20} />
          <SelectControl id="courier-column-heading-weight" label="Column headings weight" value={s.columnHeadingWeight} onChange={(v) => onChange({ columnHeadingWeight: v })} options={WEIGHT_OPTIONS} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="courier-sku-weight-col" label="SKU column share" value={s.skuColumnWeight} onChange={(v) => onChange({ skuColumnWeight: v })} min={0.4} max={4} step={0.05} suffix="fr" description="Relative shares; SKU takes the flexible remainder." />
          <NumberControl id="courier-price-weight-col" label="Price column share" value={s.priceColumnWeight} onChange={(v) => onChange({ priceColumnWeight: v })} min={0.1} max={1.2} step={0.05} suffix="fr" />
          <NumberControl id="courier-qty-weight-col" label="Quantity column share" value={s.quantityColumnWeight} onChange={(v) => onChange({ quantityColumnWeight: v })} min={0.05} max={0.8} step={0.05} suffix="fr" />
          <NumberControl id="courier-total-weight-col" label="Total column share" value={s.totalColumnWeight} onChange={(v) => onChange({ totalColumnWeight: v })} min={0.1} max={1.5} step={0.02} suffix="fr" />
          <SelectControl
            id="courier-table-borders"
            label="Table borders"
            value={s.tableBorderStyle}
            onChange={(v) => onChange({ tableBorderStyle: v })}
            options={[{ value: 'none', label: 'No borders' }, { value: 'horizontal', label: 'Horizontal lines' }, { value: 'full', label: 'Full grid' }]}
          />
          <NumberControl id="courier-table-border-width" label="Table border thickness" value={s.tableBorderWidthMm} onChange={(v) => onChange({ tableBorderWidthMm: v })} min={0} max={1} step={0.05} suffix="mm" />
          <ColorControl id="courier-table-border-color" label="Table border colour" value={s.tableBorderColor} onChange={(v) => onChange({ tableBorderColor: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="field-colors" title="Field colours" description="Each field may keep the label text colour or carry its own. Overrides apply identically in preview and print.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <FieldColorControl id="courier-brand-color" label="Brand colour" value={s.brandColor} fallback={s.textColor} onChange={(v) => onChange({ brandColor: v })} />
          <FieldColorControl id="courier-order-color" label="Order number colour" value={s.orderColor} fallback={s.textColor} onChange={(v) => onChange({ orderColor: v })} />
          <FieldColorControl id="courier-customer-color" label="Recipient colour" value={s.customerColor} fallback={s.textColor} onChange={(v) => onChange({ customerColor: v })} />
          <FieldColorControl id="courier-phone-color" label="Phone colour" value={s.phoneColor} fallback={s.textColor} onChange={(v) => onChange({ phoneColor: v })} />
          <FieldColorControl id="courier-address-color" label="Address colour" value={s.addressColor} fallback={s.textColor} onChange={(v) => onChange({ addressColor: v })} />
          <FieldColorControl id="courier-courier-name-color" label="Courier name colour" value={s.courierNameColor} fallback={s.textColor} onChange={(v) => onChange({ courierNameColor: v })} />
          <FieldColorControl id="courier-consignment-color" label="Consignment colour" value={s.consignmentColor} fallback={s.textColor} onChange={(v) => onChange({ consignmentColor: v })} />
          <FieldColorControl id="courier-cod-color" label="COD amount colour" value={s.codColor} fallback={s.textColor} onChange={(v) => onChange({ codColor: v })} />
          <FieldColorControl id="courier-items-heading-color" label="Items heading colour" value={s.itemsHeadingColor} fallback={s.textColor} onChange={(v) => onChange({ itemsHeadingColor: v })} />
          <FieldColorControl id="courier-printed-color" label="Printed-on colour" value={s.printedOnColor} fallback={s.textColor} onChange={(v) => onChange({ printedOnColor: v })} />
        </div>
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
