import * as React from 'react';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { ThermalInvoiceSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import { formatMoney } from '@/lib/money';
import { PrintDocumentRoot, PrintDivider, PrintLogo, channelLabel, printDate } from './document-kit';
import { invoiceTotalsRows } from './invoice-totals';

/**
 * Thermal receipt. One continuous column sized by the configured paper width;
 * every section and every field is individually hideable, and the money lines
 * read their display labels from the saved configuration.
 */
export function ThermalInvoiceDocument({
  invoice,
  settings: s,
}: {
  invoice: OrderInvoiceViewModel;
  settings: ThermalInvoiceSettings;
}) {
  const contentWidth = Math.min(s.contentWidthMm, s.paperWidthMm);
  const sidePadding = Math.max(s.marginXMm, (s.paperWidthMm - contentWidth) / 2);
  const totals = invoiceTotalsRows(invoice, s, s.labels);
  const font = printFontStack(s.fontFamily);

  const divider = (
    <div style={{ marginTop: `${s.sectionSpacingMm}mm`, marginBottom: `${s.sectionSpacingMm}mm` }}>
      <PrintDivider style={s.dividerStyle} widthMm={s.dividerWidthMm} color={s.textColor} />
    </div>
  );

  const detailRow = (field: string, label: string, value: string, strong = false) => (
    <div
      key={field}
      data-print-field={field}
      style={{ display: 'flex', justifyContent: 'space-between', gap: '2mm', marginBottom: `${s.rowSpacingMm / 2}mm` }}
    >
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{label}</span>
      {/* Long customer names and dates wrap inside the roll instead of
          pushing the receipt wider than the paper. */}
      <span style={{ minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere', fontWeight: strong ? 700 : undefined }}>
        {value}
      </span>
    </div>
  );

  const itemColumns = [
    s.itemsShowQuantity ? { key: 'quantity', label: s.labels.quantity, width: '10%', align: 'right' as const } : null,
    s.itemsShowUnitPrice ? { key: 'unitPrice', label: s.labels.unitPrice, width: '24%', align: 'right' as const } : null,
    s.itemsShowLineTotal ? { key: 'lineTotal', label: s.labels.lineTotal, width: '24%', align: 'right' as const } : null,
  ].filter((column): column is NonNullable<typeof column> => column !== null);

  return (
    <PrintDocumentRoot document="thermal-invoice" settings={s}>
      <div
        className="print-page thermal-invoice"
        data-print-document="thermal-invoice"
        data-testid="thermal-invoice-document"
        style={{
          boxSizing: 'border-box',
          width: `${s.paperWidthMm}mm`,
          maxWidth: `${s.paperWidthMm}mm`,
          padding: `${s.marginTopMm}mm ${sidePadding}mm ${s.marginBottomMm}mm`,
          background: s.background,
          color: s.textColor,
          fontFamily: font,
          fontSize: `${s.fontSizePt}pt`,
          lineHeight: String(s.lineHeight),
          margin: '0 auto',
          overflowWrap: 'anywhere',
        }}
      >
        {/* Business header */}
        <header style={{ textAlign: s.headerAlign, marginBottom: `${s.sectionSpacingMm}mm` }}>
          {s.showLogo ? (
            <div style={{ marginBottom: '1.5mm' }}>
              <PrintLogo url={s.logoUrl} widthMm={s.logoWidthMm} heightMm={s.logoHeightMm} align={s.headerAlign} />
            </div>
          ) : null}
          {s.showBusinessName ? (
            <div
              data-print-field="businessName"
              style={{
                fontSize: `${s.businessNameFontSizePt}pt`,
                fontWeight: Number(s.businessNameWeight),
                lineHeight: 1.2,
              }}
            >
              {s.businessName || invoice.store.name}
            </div>
          ) : null}
          {s.showStoreName && s.businessName && invoice.store.name ? (
            <div data-print-field="storeName">{invoice.store.name}</div>
          ) : null}
          {s.showBusinessAddress && (s.businessAddress || invoice.store.address) ? (
            <div data-print-field="businessAddress">{s.businessAddress || invoice.store.address}</div>
          ) : null}
          {s.showBusinessPhone && (s.businessPhone || invoice.store.phone) ? (
            <div data-print-field="businessPhone">{s.businessPhone || invoice.store.phone}</div>
          ) : null}
        </header>

        {divider}

        {/* Title + sale details */}
        {s.showTitle ? (
          <div
            data-print-field="title"
            style={{
              fontSize: `${s.titleFontSizePt}pt`,
              fontWeight: Number(s.titleWeight),
              textAlign: s.titleAlign,
              letterSpacing: `${s.titleLetterSpacingPx}px`,
              marginBottom: '1mm',
            }}
          >
            {s.titleText}
          </div>
        ) : null}
        {s.showInvoiceNumber ? detailRow('invoiceNumber', s.labels.invoice, invoice.code, true) : null}
        {s.showDate ? detailRow('date', s.labels.date, printDate(invoice.createdAt)) : null}
        {s.showChannel ? detailRow('channel', s.labels.channel, channelLabel(invoice.channel)) : null}
        {s.showCustomer && invoice.customer.name ? detailRow('customer', s.labels.customer, invoice.customer.name) : null}
        {s.showCustomerPhone && invoice.customer.phone ? detailRow('customerPhone', s.labels.phone, invoice.customer.phone) : null}
        {s.showCashier && invoice.cashierName ? detailRow('cashier', s.labels.cashier, invoice.cashierName) : null}

        {s.showItems ? (
          <>
            {divider}
            <table
              data-print-field="items"
              style={{
                width: '100%',
                tableLayout: 'fixed',
                borderCollapse: 'collapse',
                fontSize: `${s.itemFontSizePt}pt`,
                fontWeight: Number(s.itemWeight),
              }}
            >
              <thead>
                <tr style={{ borderBottomStyle: s.dividerStyle === 'none' ? 'none' : s.dividerStyle }}>
                  <th style={{ textAlign: 'left', padding: `${s.rowSpacingMm}mm 0`, fontWeight: 700 }}>{s.labels.item}</th>
                  {itemColumns.map((column) => (
                    <th
                      key={column.key}
                      style={{
                        textAlign: column.align,
                        padding: `${s.rowSpacingMm}mm 0`,
                        fontWeight: 700,
                        overflowWrap: 'anywhere',
                        width: column.width,
                      }}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item) => (
                  <tr key={item.id} style={{ verticalAlign: 'top' }}>
                    <td style={{ padding: `${s.rowSpacingMm}mm 1mm ${s.rowSpacingMm}mm 0`, overflowWrap: 'anywhere' }}>
                      <div style={{ fontWeight: 600 }}>{item.name}</div>
                      {s.itemsShowSku ? (
                        <div data-print-field="itemSku" style={{ fontSize: '0.9em' }}>
                          {item.sku}
                          {s.itemsShowVariant && item.variantLabel ? ` · ${item.variantLabel}` : ''}
                        </div>
                      ) : null}
                      {s.itemsShowDiscount && Number(item.lineDiscount) > 0 ? (
                        <div data-print-field="itemDiscount" style={{ fontSize: '0.85em' }}>
                          {s.labels.discount ?? 'Discount'}: -{formatMoney(item.lineDiscount)}
                        </div>
                      ) : null}
                    </td>
                    {s.itemsShowQuantity ? (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap', padding: `${s.rowSpacingMm}mm 0` }}>{item.quantity}</td>
                    ) : null}
                    {s.itemsShowUnitPrice ? (
                      <td style={{ textAlign: 'right', overflowWrap: 'anywhere', padding: `${s.rowSpacingMm}mm 0` }}>
                        {formatMoney(item.unitPrice)}
                      </td>
                    ) : null}
                    {s.itemsShowLineTotal ? (
                      <td style={{ textAlign: 'right', overflowWrap: 'anywhere', padding: `${s.rowSpacingMm}mm 0` }}>
                        {formatMoney(item.lineTotal)}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}

        {totals.length > 0 ? (
          <>
            {divider}
            <section data-print-field="totals" style={{ fontSize: `${s.totalsFontSizePt}pt` }}>
              {totals.map((row) => (
                <div
                  key={row.key}
                  data-print-field={`total-${row.key}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '2mm',
                    paddingTop: row.emphasis && s.totalsBoldGrandTotal ? '1mm' : undefined,
                    borderTop: row.emphasis && s.totalsBoldGrandTotal ? `${Math.max(s.dividerWidthMm, 0.2)}mm solid ${s.textColor}` : undefined,
                    fontWeight: row.emphasis ? 700 : undefined,
                    fontSize: row.emphasis ? `${s.totalsFontSizePt * 1.05}pt` : undefined,
                  }}
                >
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{row.label}</span>
                  <span style={{ minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>
                    {row.negative ? '-' : ''}
                    {formatMoney(row.value)}
                  </span>
                </div>
              ))}
            </section>
          </>
        ) : null}

        {s.showFooter && (s.footerMessage || s.footerNote) ? (
          <>
            {divider}
            <footer
              data-print-field="footer"
              style={{
                textAlign: s.footerAlign,
                fontSize: `${s.footerFontSizePt}pt`,
                whiteSpace: 'pre-wrap',
                marginTop: `${s.sectionSpacingMm}mm`,
              }}
            >
              {s.footerMessage ? <div style={{ fontWeight: 600 }}>{s.footerMessage}</div> : null}
              {s.footerNote ? <div style={{ marginTop: '1mm' }}>{s.footerNote}</div> : null}
            </footer>
          </>
        ) : null}
      </div>
    </PrintDocumentRoot>
  );
}
