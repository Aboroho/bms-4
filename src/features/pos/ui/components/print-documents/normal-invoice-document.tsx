import * as React from 'react';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { NormalInvoiceSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import { normalPageSize } from '@/features/pos/domain/print-documents';
import { PrintDocumentRoot, PrintLogo, channelLabel, printDate } from './document-kit';
import { invoiceTotalsRows } from './invoice-totals';
import { formatMoney } from '@/lib/money';

/**
 * A4 / Letter invoice.
 *
 * The page box is the physical sheet with the configured margins as padding.
 * In print, the same margins move to `@page` so a long invoice paginates with
 * correct margins on every sheet; the header row repeats and no table row is
 * allowed to split across pages unless that behaviour is turned off.
 */
export function NormalInvoiceDocument({
  invoice,
  settings: s,
}: {
  invoice: OrderInvoiceViewModel;
  settings: NormalInvoiceSettings;
}) {
  const page = normalPageSize(s);
  const totals = invoiceTotalsRows(invoice, s, s.labels);
  const font = printFontStack(s.fontFamily);
  const muted = s.mutedColor;
  const cellBorder = s.tableBorderStyle === 'none'
    ? undefined
    : `${s.tableBorderWidthMm}mm solid ${s.tableBorderColor}`;
  const cellPadding = `${s.tableRowPaddingMm}mm 1.5mm`;

  const extraCss = `
    @media print {
      .normal-invoice-page { width: auto !important; min-height: 0 !important; padding: 0 !important; box-shadow: none !important; }
    }
    @page { margin: ${s.marginTopMm}mm ${s.marginXMm}mm ${s.marginBottomMm}mm; }
  `;

  const itemHeaders = [
    s.itemsShowIndex ? { key: 'index', label: '#', width: '5%' } : null,
    { key: 'item', label: s.labels.item, width: '43%' },
    s.itemsShowQuantity ? { key: 'quantity', label: s.labels.quantity, width: '10%' } : null,
    s.itemsShowUnitPrice ? { key: 'unitPrice', label: s.labels.unitPrice, width: '16%' } : null,
    s.itemsShowDiscount ? { key: 'discount', label: s.labels.discount, width: '12%' } : null,
    s.itemsShowLineTotal ? { key: 'lineTotal', label: s.labels.lineTotal, width: '14%' } : null,
  ].filter((column): column is NonNullable<typeof column> => column !== null);

  const numericKeys = new Set(['quantity', 'unitPrice', 'discount', 'lineTotal']);

  return (
    <PrintDocumentRoot document="normal-invoice" settings={s} extraCss={extraCss}>
      <div
        className="print-page normal-invoice-page"
        data-testid="normal-invoice-document"
        style={{
          width: `${page.widthMm}mm`,
          minHeight: `${page.heightMm}mm`,
          padding: `${s.marginTopMm}mm ${s.marginXMm}mm ${s.marginBottomMm}mm`,
          margin: '0 auto',
          background: s.background,
          color: s.textColor,
          fontFamily: font,
          fontSize: `${s.fontSizePt}pt`,
          lineHeight: String(s.lineHeight),
          overflowWrap: 'anywhere',
        }}
      >
        <div style={{ width: `${s.contentWidthPercent}%`, margin: '0 auto' }}>
          <header
            data-print-field="header"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: '8mm',
              textAlign: s.headerAlign,
              borderBottom: `${s.tableBorderWidthMm}mm solid ${s.tableBorderColor}`,
              paddingBottom: `${s.sectionSpacingMm / 2}mm`,
            }}
          >
            <div style={{ minWidth: 0, flex: '1 1 auto' }}>
              {s.showLogo ? (
                <div style={{ marginBottom: '2mm' }}>
                  <PrintLogo url={s.logoUrl} widthMm={s.logoWidthMm} heightMm={s.logoHeightMm} align={s.headerAlign} />
                </div>
              ) : null}
              {s.showBusinessName ? (
                <div
                  data-print-field="businessName"
                  style={{ fontSize: `${s.businessNameFontSizePt}pt`, fontWeight: Number(s.businessNameWeight), lineHeight: 1.15 }}
                >
                  {s.businessName || invoice.store.name}
                </div>
              ) : null}
              {s.showStoreName && s.businessName && invoice.store.name ? (
                <div data-print-field="storeName" style={{ marginTop: '1mm', fontWeight: 600 }}>
                  {invoice.store.name}
                </div>
              ) : null}
              {s.showBusinessAddress && (s.businessAddress || invoice.store.address) ? (
                <div data-print-field="businessAddress" style={{ marginTop: '1mm', color: muted }}>
                  {s.businessAddress || invoice.store.address}
                </div>
              ) : null}
              {s.showBusinessPhone && (s.businessPhone || invoice.store.phone) ? (
                <div data-print-field="businessPhone" style={{ color: muted }}>
                  {s.businessPhone || invoice.store.phone}
                </div>
              ) : null}
              {s.showHeaderNote && s.headerNote ? (
                <div data-print-field="headerNote" style={{ marginTop: '1mm', color: muted }}>
                  {s.headerNote}
                </div>
              ) : null}
            </div>
            <div style={{ textAlign: s.titleAlign, flexShrink: 0 }}>
              {s.showTitle ? (
                <div
                  data-print-field="title"
                  style={{ fontSize: `${s.titleFontSizePt}pt`, fontWeight: Number(s.titleWeight), letterSpacing: '0.02em' }}
                >
                  {s.titleText}
                </div>
              ) : null}
              <div style={{ marginTop: '2mm' }}>
                {s.showInvoiceNumber ? (
                  <div data-print-field="invoiceNumber">
                    <span style={{ color: muted }}>{s.labels.invoiceNumber} </span>
                    <span style={{ fontWeight: 700, fontFamily: printFontStack('mono') }}>{invoice.code}</span>
                  </div>
                ) : null}
                {s.showDate ? (
                  <div data-print-field="date">
                    <span style={{ color: muted }}>{s.labels.date}: </span>
                    {printDate(invoice.createdAt)}
                  </div>
                ) : null}
                {s.showChannel ? (
                  <div data-print-field="channel">
                    <span style={{ color: muted }}>{s.labels.channel}: </span>
                    {channelLabel(invoice.channel)}
                  </div>
                ) : null}
              </div>
            </div>
          </header>

          {s.showCustomerSection || s.showSaleDetails ? (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: s.showCustomerSection && s.showSaleDetails ? '1fr 1fr' : '1fr',
                gap: '8mm',
                marginTop: `${s.sectionSpacingMm}mm`,
              }}
            >
              {s.showCustomerSection ? (
                <section data-print-field="customer">
                  <div style={{ fontSize: '0.85em', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: muted, marginBottom: '1.5mm' }}>
                    {s.customerHeading}
                  </div>
                  <div style={{ fontWeight: 600 }}>{invoice.customer.name || 'Walk-in customer'}</div>
                  {s.showCustomerPhone && invoice.customer.phone ? <div>{invoice.customer.phone}</div> : null}
                  {s.showCustomerAltPhone && invoice.customer.altPhone ? <div style={{ color: muted }}>Alt: {invoice.customer.altPhone}</div> : null}
                  {s.showCustomerAddress && invoice.customer.address ? <div style={{ color: muted }}>{invoice.customer.address}</div> : null}
                  {s.showCustomerAddress && (invoice.customer.upazila || invoice.customer.district) ? (
                    <div style={{ color: muted }}>{[invoice.customer.upazila, invoice.customer.district].filter(Boolean).join(', ')}</div>
                  ) : null}
                </section>
              ) : null}
              {s.showSaleDetails ? (
                <section data-print-field="saleDetails">
                  <div style={{ fontSize: '0.85em', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: muted, marginBottom: '1.5mm' }}>
                    {s.saleDetailsHeading}
                  </div>
                  {s.showCashier && invoice.cashierName ? (
                    <div data-print-field="cashier">
                      <span style={{ color: muted }}>{s.labels.cashier}: </span>
                      {invoice.cashierName}
                    </div>
                  ) : null}
                  {s.showOrderStatus ? (
                    <div data-print-field="orderStatus">
                      <span style={{ color: muted }}>{s.labels.orderStatus}: </span>
                      {invoice.status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (character) => character.toUpperCase())}
                    </div>
                  ) : null}
                  {s.showPaymentStatus ? (
                    <div data-print-field="paymentStatus">
                      <span style={{ color: muted }}>{s.labels.paymentStatus}: </span>
                      {invoice.paymentStatus}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          ) : null}

          {s.showItems ? (
            <table
              data-print-field="items"
              className={`${s.repeatTableHeader ? 'print-repeat-header' : ''} ${s.avoidRowSplit ? 'print-avoid-row-split' : ''}`}
              style={{ width: '100%', borderCollapse: 'collapse', marginTop: `${s.sectionSpacingMm}mm` }}
            >
              <thead>
                <tr>
                  {itemHeaders.map((column) => (
                    <th
                      key={column.key}
                      style={{
                        width: column.width,
                        textAlign: numericKeys.has(column.key) ? 'right' : 'left',
                        fontSize: '0.9em',
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        color: muted,
                        padding: cellPadding,
                        borderBottom: `${Math.max(s.tableBorderWidthMm, 0.2)}mm solid ${s.tableBorderColor}`,
                      }}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item, index) => (
                  <tr key={item.id} style={{ verticalAlign: 'top' }}>
                    {s.itemsShowIndex ? (
                      <td style={{ padding: cellPadding, color: muted, borderBottom: cellBorder }}>{index + 1}</td>
                    ) : null}
                    <td style={{ padding: cellPadding, borderBottom: cellBorder }}>
                      <div style={{ fontWeight: 500 }}>{item.name}</div>
                      {s.itemsShowSku ? (
                        <div data-print-field="itemSku" style={{ color: muted, fontSize: '0.88em', fontFamily: printFontStack('mono') }}>
                          {item.sku}
                          {s.itemsShowVariant && item.variantLabel ? ` · ${item.variantLabel}` : ''}
                        </div>
                      ) : null}
                    </td>
                    {s.itemsShowQuantity ? (
                      <td style={{ padding: cellPadding, borderBottom: cellBorder, textAlign: 'right', whiteSpace: 'nowrap' }}>{item.quantity}</td>
                    ) : null}
                    {s.itemsShowUnitPrice ? (
                      <td style={{ padding: cellPadding, borderBottom: cellBorder, textAlign: 'right', whiteSpace: 'nowrap' }}>{formatMoney(item.unitPrice)}</td>
                    ) : null}
                    {s.itemsShowDiscount ? (
                      <td style={{ padding: cellPadding, borderBottom: cellBorder, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {Number(item.lineDiscount) > 0
                          ? item.discountType === 'PERCENT' && item.discountValue
                            ? `${item.discountValue}% (${formatMoney(item.lineDiscount)})`
                            : formatMoney(item.lineDiscount)
                          : <span style={{ color: muted }}>—</span>}
                      </td>
                    ) : null}
                    {s.itemsShowLineTotal ? (
                      <td style={{ padding: cellPadding, borderBottom: cellBorder, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 500 }}>
                        {formatMoney(item.lineTotal)}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {totals.length > 0 ? (
            <section
              data-print-field="totals"
              style={{ marginTop: `${s.sectionSpacingMm}mm`, marginLeft: 'auto', width: `${s.totalsWidthPercent}%`, fontSize: `${s.totalsFontSizePt}pt` }}
            >
              {totals.map((row) => (
                <div
                  key={row.key}
                  data-print-field={`total-${row.key}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '3mm',
                    padding: '1.2mm 0',
                    borderTop: row.emphasis ? `${Math.max(s.tableBorderWidthMm, 0.2)}mm solid ${s.textColor}` : undefined,
                    marginTop: row.emphasis ? '1.5mm' : undefined,
                    paddingTop: row.emphasis ? '2mm' : undefined,
                    fontWeight: row.emphasis ? 700 : undefined,
                    fontSize: row.emphasis ? '1.05em' : undefined,
                  }}
                >
                  <span>{row.label}</span>
                  <span style={{ whiteSpace: 'nowrap' }}>
                    {row.negative ? '-' : ''}
                    {formatMoney(row.value)}
                  </span>
                </div>
              ))}
            </section>
          ) : null}

          {s.showFooter && (s.footerMessage || s.footerNote) ? (
            <footer
              data-print-field="footer"
              style={{
                marginTop: '12mm',
                borderTop: `${s.tableBorderWidthMm}mm solid ${s.tableBorderColor}`,
                paddingTop: '4mm',
                fontSize: `${s.footerFontSizePt}pt`,
                textAlign: s.footerAlign,
              }}
            >
              {s.footerMessage ? <p style={{ margin: 0, fontWeight: 600 }}>{s.footerMessage}</p> : null}
              {s.footerNote ? <p style={{ margin: '1.5mm 0 0', color: muted, whiteSpace: 'pre-wrap' }}>{s.footerNote}</p> : null}
            </footer>
          ) : null}
        </div>
      </div>
    </PrintDocumentRoot>
  );
}
