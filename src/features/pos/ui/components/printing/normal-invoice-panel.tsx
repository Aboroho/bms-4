'use client';

import type { NormalInvoiceSettings } from '@/features/pos/schemas/printing-settings.schema';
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

export function NormalInvoicePanel({
  settings: s,
  onChange,
}: {
  settings: NormalInvoiceSettings;
  onChange: (patch: Partial<NormalInvoiceSettings>) => void;
}) {
  const setLabel = (key: keyof NormalInvoiceSettings['labels'], value: string) =>
    onChange({ labels: { ...s.labels, [key]: value } });

  return (
    <SettingsGroups defaultValue={['page']}>
      <SettingsGroupItem value="page" title="Paper and margins" description="A4 or Letter, portrait or landscape, with printable margins in millimetres.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl
            id="normal-paper-size"
            label="Paper size"
            value={s.paperSize}
            onChange={(v) => onChange({ paperSize: v })}
            options={[{ value: 'A4', label: 'A4 (210 × 297 mm)' }, { value: 'LETTER', label: 'Letter (8.5 × 11 in)' }]}
          />
          <SelectControl
            id="normal-orientation"
            label="Orientation"
            value={s.orientation}
            onChange={(v) => onChange({ orientation: v })}
            options={[{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]}
          />
          <NumberControl id="normal-content-width" label="Content width" value={s.contentWidthPercent} onChange={(v) => onChange({ contentWidthPercent: v })} min={40} max={100} step={1} suffix="%" description="Share of the printable width." />
          <NumberControl id="normal-margin-top" label="Top margin" value={s.marginTopMm} onChange={(v) => onChange({ marginTopMm: v })} min={0} max={60} step={1} suffix="mm" />
          <NumberControl id="normal-margin-bottom" label="Bottom margin" value={s.marginBottomMm} onChange={(v) => onChange({ marginBottomMm: v })} min={0} max={60} step={1} suffix="mm" />
          <NumberControl id="normal-margin-x" label="Left/right margin" value={s.marginXMm} onChange={(v) => onChange({ marginXMm: v })} min={0} max={60} step={1} suffix="mm" />
          <NumberControl id="normal-section-spacing" label="Section spacing" value={s.sectionSpacingMm} onChange={(v) => onChange({ sectionSpacingMm: v })} min={0} max={20} step={0.5} suffix="mm" />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="typography" title="Typography and colours">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl id="normal-font-family" label="Font family" value={s.fontFamily} onChange={(v) => onChange({ fontFamily: v })} options={FONT_OPTIONS} />
          <NumberControl id="normal-font-size" label="Base font size" value={s.fontSizePt} onChange={(v) => onChange({ fontSizePt: v })} min={8} max={18} step={0.5} suffix="pt" />
          <NumberControl id="normal-line-height" label="Line height" value={s.lineHeight} onChange={(v) => onChange({ lineHeight: v })} min={1} max={2.2} step={0.05} suffix="×" />
          <ColorControl id="normal-text-color" label="Text colour" value={s.textColor} onChange={(v) => onChange({ textColor: v })} />
          <ColorControl id="normal-muted-color" label="Muted text colour" value={s.mutedColor} onChange={(v) => onChange({ mutedColor: v })} />
          <ColorControl id="normal-background" label="Background" value={s.background} onChange={(v) => onChange({ background: v })} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="header" title="Business header" description="Logo, business identity, and the note beside the title.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="normal-business-name" label="Business name" value={s.businessName} onChange={(v) => onChange({ businessName: v })} maxLength={120} className="sm:col-span-2" />
          <TextControl id="normal-business-phone" label="Contact number" value={s.businessPhone} onChange={(v) => onChange({ businessPhone: v })} maxLength={60} />
          <TextControl id="normal-business-address" label="Address" value={s.businessAddress} onChange={(v) => onChange({ businessAddress: v })} maxLength={300} className="sm:col-span-2 lg:col-span-3" />
          <TextControl id="normal-logo-url" label="Logo URL" value={s.logoUrl} onChange={(v) => onChange({ logoUrl: v })} maxLength={1000} className="sm:col-span-2" />
          <NumberControl id="normal-logo-width" label="Logo width" value={s.logoWidthMm} onChange={(v) => onChange({ logoWidthMm: v })} min={8} max={90} step={1} suffix="mm" />
          <NumberControl id="normal-logo-height" label="Logo height" value={s.logoHeightMm} onChange={(v) => onChange({ logoHeightMm: v })} min={4} max={60} step={1} suffix="mm" />
          <NumberControl id="normal-business-name-size" label="Business name font" value={s.businessNameFontSizePt} onChange={(v) => onChange({ businessNameFontSizePt: v })} min={10} max={32} step={0.5} suffix="pt" />
          <SelectControl id="normal-business-name-weight" label="Business name weight" value={s.businessNameWeight} onChange={(v) => onChange({ businessNameWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="normal-header-align" label="Header alignment" value={s.headerAlign} onChange={(v) => onChange({ headerAlign: v })} options={ALIGN_OPTIONS} />
          <TextControl id="normal-header-note" label="Header note" value={s.headerNote} onChange={(v) => onChange({ headerNote: v })} maxLength={300} className="sm:col-span-2 lg:col-span-3" />
        </div>
        <ToggleGrid
          label="Header fields"
          items={[
            { id: 'normal-show-logo', label: 'Business logo', checked: s.showLogo, onChange: (v) => onChange({ showLogo: v }) },
            { id: 'normal-show-business-name', label: 'Business name', checked: s.showBusinessName, onChange: (v) => onChange({ showBusinessName: v }) },
            { id: 'normal-show-store-name', label: 'Store name', checked: s.showStoreName, onChange: (v) => onChange({ showStoreName: v }) },
            { id: 'normal-show-address', label: 'Business address', checked: s.showBusinessAddress, onChange: (v) => onChange({ showBusinessAddress: v }) },
            { id: 'normal-show-phone', label: 'Business phone', checked: s.showBusinessPhone, onChange: (v) => onChange({ showBusinessPhone: v }) },
            { id: 'normal-show-header-note', label: 'Header note', checked: s.showHeaderNote, onChange: (v) => onChange({ showHeaderNote: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="title" title="Title and sale details">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="normal-title-text" label="Invoice title" value={s.titleText} onChange={(v) => onChange({ titleText: v })} maxLength={40} />
          <NumberControl id="normal-title-size" label="Title font" value={s.titleFontSizePt} onChange={(v) => onChange({ titleFontSizePt: v })} min={10} max={40} step={0.5} suffix="pt" />
          <SelectControl id="normal-title-weight" label="Title weight" value={s.titleWeight} onChange={(v) => onChange({ titleWeight: v })} options={WEIGHT_OPTIONS} />
          <SelectControl id="normal-title-align" label="Title alignment" value={s.titleAlign} onChange={(v) => onChange({ titleAlign: v })} options={ALIGN_OPTIONS} />
        </div>
        <ToggleGrid
          label="Sale detail fields"
          items={[
            { id: 'normal-show-title', label: 'Invoice title', checked: s.showTitle, onChange: (v) => onChange({ showTitle: v }) },
            { id: 'normal-show-invoice-number', label: 'Invoice number', checked: s.showInvoiceNumber, onChange: (v) => onChange({ showInvoiceNumber: v }) },
            { id: 'normal-show-date', label: 'Date', checked: s.showDate, onChange: (v) => onChange({ showDate: v }) },
            { id: 'normal-show-channel', label: 'Sales channel', checked: s.showChannel, onChange: (v) => onChange({ showChannel: v }) },
            { id: 'normal-show-cashier', label: 'Cashier', checked: s.showCashier, onChange: (v) => onChange({ showCashier: v }) },
            { id: 'normal-show-order-status', label: 'Order status', checked: s.showOrderStatus, onChange: (v) => onChange({ showOrderStatus: v }) },
            { id: 'normal-show-payment-status', label: 'Payment status', checked: s.showPaymentStatus, onChange: (v) => onChange({ showPaymentStatus: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="normal-label-invoice-number" label="“Invoice #” label" value={s.labels.invoiceNumber} onChange={(v) => setLabel('invoiceNumber', v)} />
          <TextControl id="normal-label-date" label="“Date” label" value={s.labels.date} onChange={(v) => setLabel('date', v)} />
          <TextControl id="normal-label-channel" label="“Channel” label" value={s.labels.channel} onChange={(v) => setLabel('channel', v)} />
          <TextControl id="normal-label-cashier" label="“Cashier” label" value={s.labels.cashier} onChange={(v) => setLabel('cashier', v)} />
          <TextControl id="normal-label-order-status" label="“Order status” label" value={s.labels.orderStatus} onChange={(v) => setLabel('orderStatus', v)} />
          <TextControl id="normal-label-payment-status" label="“Payment” label" value={s.labels.paymentStatus} onChange={(v) => setLabel('paymentStatus', v)} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="customer" title="Customer and sale details">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextControl id="normal-customer-heading" label="Customer heading" value={s.customerHeading} onChange={(v) => onChange({ customerHeading: v })} maxLength={40} />
          <TextControl id="normal-sale-details-heading" label="Sale details heading" value={s.saleDetailsHeading} onChange={(v) => onChange({ saleDetailsHeading: v })} maxLength={40} />
        </div>
        <ToggleGrid
          label="Customer fields"
          items={[
            { id: 'normal-show-customer-section', label: 'Customer information', checked: s.showCustomerSection, onChange: (v) => onChange({ showCustomerSection: v }) },
            { id: 'normal-show-sale-details', label: 'Sale details', checked: s.showSaleDetails, onChange: (v) => onChange({ showSaleDetails: v }) },
            { id: 'normal-show-customer-phone', label: 'Customer phone', checked: s.showCustomerPhone, onChange: (v) => onChange({ showCustomerPhone: v }) },
            { id: 'normal-show-customer-alt-phone', label: 'Alternate phone', checked: s.showCustomerAltPhone, onChange: (v) => onChange({ showCustomerAltPhone: v }) },
            { id: 'normal-show-customer-address', label: 'Customer address', checked: s.showCustomerAddress, onChange: (v) => onChange({ showCustomerAddress: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="items" title="Item table" description="Repeat the header and keep rows whole when the invoice spans pages.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectControl
            id="normal-table-borders"
            label="Table borders"
            value={s.tableBorderStyle}
            onChange={(v) => onChange({ tableBorderStyle: v })}
            options={[
              { value: 'rows', label: 'Row lines' },
              { value: 'grid', label: 'Full grid' },
              { value: 'none', label: 'No borders' },
            ]}
          />
          <NumberControl id="normal-table-border-width" label="Border thickness" value={s.tableBorderWidthMm} onChange={(v) => onChange({ tableBorderWidthMm: v })} min={0.1} max={1} step={0.05} suffix="mm" />
          <ColorControl id="normal-table-border-color" label="Border colour" value={s.tableBorderColor} onChange={(v) => onChange({ tableBorderColor: v })} />
          <NumberControl id="normal-table-row-padding" label="Row padding" value={s.tableRowPaddingMm} onChange={(v) => onChange({ tableRowPaddingMm: v })} min={0} max={6} step={0.2} suffix="mm" />
        </div>
        <ToggleGrid
          label="Item columns"
          items={[
            { id: 'normal-show-items', label: 'Item table', checked: s.showItems, onChange: (v) => onChange({ showItems: v }) },
            { id: 'normal-items-index', label: 'Row number', checked: s.itemsShowIndex, onChange: (v) => onChange({ itemsShowIndex: v }) },
            { id: 'normal-items-sku', label: 'SKU', checked: s.itemsShowSku, onChange: (v) => onChange({ itemsShowSku: v }) },
            { id: 'normal-items-variant', label: 'Variant', checked: s.itemsShowVariant, onChange: (v) => onChange({ itemsShowVariant: v }) },
            { id: 'normal-items-quantity', label: 'Quantity', checked: s.itemsShowQuantity, onChange: (v) => onChange({ itemsShowQuantity: v }) },
            { id: 'normal-items-unit-price', label: 'Unit price', checked: s.itemsShowUnitPrice, onChange: (v) => onChange({ itemsShowUnitPrice: v }) },
            { id: 'normal-items-discount', label: 'Discount', checked: s.itemsShowDiscount, onChange: (v) => onChange({ itemsShowDiscount: v }) },
            { id: 'normal-items-line-total', label: 'Line total', checked: s.itemsShowLineTotal, onChange: (v) => onChange({ itemsShowLineTotal: v }) },
            { id: 'normal-repeat-header', label: 'Repeat table header on each page', checked: s.repeatTableHeader, onChange: (v) => onChange({ repeatTableHeader: v }) },
            { id: 'normal-avoid-row-split', label: 'Never split a row across pages', checked: s.avoidRowSplit, onChange: (v) => onChange({ avoidRowSplit: v }) },
          ]}
        />
      </SettingsGroupItem>

      <SettingsGroupItem value="totals" title="Totals" description="Each money line toggles independently and can carry its own label.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <NumberControl id="normal-totals-width" label="Totals block width" value={s.totalsWidthPercent} onChange={(v) => onChange({ totalsWidthPercent: v })} min={30} max={100} step={1} suffix="%" />
          <NumberControl id="normal-totals-size" label="Totals font" value={s.totalsFontSizePt} onChange={(v) => onChange({ totalsFontSizePt: v })} min={8} max={16} step={0.5} suffix="pt" />
        </div>
        <ToggleGrid
          label="Totals lines"
          items={[
            { id: 'normal-totals-subtotal', label: 'Subtotal', checked: s.totalsShowSubtotal, onChange: (v) => onChange({ totalsShowSubtotal: v }) },
            { id: 'normal-totals-line-discounts', label: 'Line discounts', checked: s.totalsShowLineDiscounts, onChange: (v) => onChange({ totalsShowLineDiscounts: v }) },
            { id: 'normal-totals-order-discount', label: 'Order discount', checked: s.totalsShowOrderDiscount, onChange: (v) => onChange({ totalsShowOrderDiscount: v }) },
            { id: 'normal-totals-delivery', label: 'Delivery charge', checked: s.totalsShowDelivery, onChange: (v) => onChange({ totalsShowDelivery: v }) },
            { id: 'normal-totals-payable', label: 'Total payable', checked: s.totalsShowTotalPayable, onChange: (v) => onChange({ totalsShowTotalPayable: v }) },
            { id: 'normal-totals-paid', label: 'Total paid', checked: s.totalsShowTotalPaid, onChange: (v) => onChange({ totalsShowTotalPaid: v }) },
            { id: 'normal-totals-collected', label: 'Amount collected', checked: s.totalsShowCollected, onChange: (v) => onChange({ totalsShowCollected: v }) },
            { id: 'normal-totals-cod', label: 'Courier COD amount', checked: s.totalsShowCod, onChange: (v) => onChange({ totalsShowCod: v }) },
            { id: 'normal-totals-outstanding', label: 'Outstanding', checked: s.totalsShowOutstanding, onChange: (v) => onChange({ totalsShowOutstanding: v }) },
            { id: 'normal-totals-change', label: 'Change', checked: s.totalsShowChange, onChange: (v) => onChange({ totalsShowChange: v }) },
            { id: 'normal-totals-refunded', label: 'Refunded', checked: s.totalsShowRefunded, onChange: (v) => onChange({ totalsShowRefunded: v }) },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextControl id="normal-label-subtotal" label="Subtotal label" value={s.labels.subtotal} onChange={(v) => setLabel('subtotal', v)} />
          <TextControl id="normal-label-line-discounts" label="Line discounts label" value={s.labels.lineDiscounts} onChange={(v) => setLabel('lineDiscounts', v)} />
          <TextControl id="normal-label-order-discount" label="Order discount label" value={s.labels.orderDiscount} onChange={(v) => setLabel('orderDiscount', v)} />
          <TextControl id="normal-label-delivery" label="Delivery charge label" value={s.labels.delivery} onChange={(v) => setLabel('delivery', v)} />
          <TextControl id="normal-label-total-payable" label="Total payable label" value={s.labels.totalPayable} onChange={(v) => setLabel('totalPayable', v)} />
          <TextControl id="normal-label-total-paid" label="Total paid label" value={s.labels.totalPaid} onChange={(v) => setLabel('totalPaid', v)} />
          <TextControl id="normal-label-collected" label="Amount collected label" value={s.labels.collected} onChange={(v) => setLabel('collected', v)} />
          <TextControl id="normal-label-cod" label="Courier COD label" value={s.labels.cod} onChange={(v) => setLabel('cod', v)} />
          <TextControl id="normal-label-outstanding" label="Outstanding label" value={s.labels.outstanding} onChange={(v) => setLabel('outstanding', v)} />
          <TextControl id="normal-label-change" label="Change label" value={s.labels.change} onChange={(v) => setLabel('change', v)} />
          <TextControl id="normal-label-refunded" label="Refunded label" value={s.labels.refunded} onChange={(v) => setLabel('refunded', v)} />
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="footer" title="Footer">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberControl id="normal-footer-size" label="Footer font" value={s.footerFontSizePt} onChange={(v) => onChange({ footerFontSizePt: v })} min={6} max={14} step={0.5} suffix="pt" />
          <SelectControl id="normal-footer-align" label="Footer alignment" value={s.footerAlign} onChange={(v) => onChange({ footerAlign: v })} options={ALIGN_OPTIONS} />
          <TextareaControl id="normal-footer-message" label="Footer message" value={s.footerMessage} onChange={(v) => onChange({ footerMessage: v })} maxLength={300} className="sm:col-span-2" />
          <TextareaControl id="normal-footer-note" label="Footer note" value={s.footerNote} onChange={(v) => onChange({ footerNote: v })} maxLength={300} className="sm:col-span-2" />
        </div>
        <ToggleControl id="normal-show-footer" label="Footer" checked={s.showFooter} onChange={(v) => onChange({ showFooter: v })} />
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
