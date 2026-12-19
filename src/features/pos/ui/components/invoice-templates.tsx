import * as React from 'react';
import { formatMoney } from '@/lib/money';
import type { OrderInvoiceViewModel } from '@/features/pos/application/queries/invoice';
import type { InvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';

function fmtDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
}

function money(value: string) {
  return formatMoney(value);
}

function discountLabel(type: string | null, value: string | null, amount: string) {
  if (!type || !value) return money(amount);
  if (type === 'PERCENT') return `${value}% (${money(amount)})`;
  return money(amount);
}

type Props = { invoice: OrderInvoiceViewModel; settings: InvoiceSettings };

export function ThermalInvoice({ invoice, settings }: Props) {
  const s = settings;
  const width = s.thermalPaperWidthMm;
  const contentWidth = Math.min(s.thermalContentWidthMm, width);
  const sideMargin = Math.max(0, (width - contentWidth) / 2);

  return (
    <div
      className="thermal-invoice"
      style={{
        width: `${width}mm`,
        maxWidth: `${width}mm`,
        margin: '0 auto',
        padding: `${s.thermalMarginTopMm}mm ${sideMargin}mm ${s.thermalMarginBottomMm}mm ${sideMargin}mm`,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: `${s.thermalFontSizePt}pt`,
        lineHeight: String(s.thermalLineSpacing),
        color: '#000',
        background: '#fff',
      }}
    >
      <style>{`
        @page { size: ${width}mm auto; margin: 0; }
        @media print {
          html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .no-print { display: none !important; }
        }
        .thermal-invoice * { box-sizing: border-box; }
        .thermal-hr { border: 0; border-top: 1px dashed #000; margin: 2mm 0; }
        .thermal-row { display: flex; justify-content: space-between; gap: 2mm; }
        .thermal-row > span:last-child { text-align: right; white-space: nowrap; }
        .thermal-center { text-align: center; }
        .thermal-items { width: 100%; border-collapse: collapse; }
        .thermal-items th, .thermal-items td { padding: 0.6mm 0; vertical-align: top; }
        .thermal-items th { border-bottom: 1px dashed #000; font-weight: 700; }
        .thermal-items td.qty, .thermal-items th.qty { text-align: right; white-space: nowrap; width: 10%; }
        .thermal-items td.price, .thermal-items th.price { text-align: right; white-space: nowrap; width: 24%; }
        .thermal-items td.total, .thermal-items th.total { text-align: right; white-space: nowrap; width: 24%; }
      `}</style>

      <div className="thermal-center" style={{ marginBottom: '2mm' }}>
        {s.thermalShowLogo && s.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={s.logoUrl} alt="" style={{ maxHeight: '14mm', maxWidth: '40mm', objectFit: 'contain', margin: '0 auto 1.5mm', display: 'block' }} />
        ) : null}
        <div style={{ fontSize: `${s.thermalBusinessNameFontSizePt}pt`, fontWeight: 700, lineHeight: 1.2 }}>
          {s.businessName || invoice.store.name}
        </div>
        {invoice.store.name && s.businessName ? <div>{invoice.store.name}</div> : null}
        {(s.businessAddress || invoice.store.address) ? <div>{s.businessAddress || invoice.store.address}</div> : null}
        {(s.businessPhone || invoice.store.phone) ? <div>{s.businessPhone || invoice.store.phone}</div> : null}
      </div>

      <hr className="thermal-hr" />

      <div style={{ fontSize: `${s.thermalTitleFontSizePt}pt`, fontWeight: 700, textAlign: 'center', marginBottom: '1mm' }}>INVOICE</div>
      <div className="thermal-row"><span>Invoice</span><span style={{ fontWeight: 700 }}>{invoice.code}</span></div>
      <div className="thermal-row"><span>Date</span><span>{fmtDate(invoice.createdAt)}</span></div>
      <div className="thermal-row"><span>Channel</span><span>{invoice.isInStore ? 'In-store sale' : invoice.channel === 'FACEBOOK' ? 'Facebook' : invoice.channel === 'WEBSITE' ? 'Website' : 'Other'}</span></div>
      {invoice.customer.name ? <div className="thermal-row"><span>Customer</span><span>{invoice.customer.name}</span></div> : null}
      {invoice.customer.phone ? <div className="thermal-row"><span>Phone</span><span>{invoice.customer.phone}</span></div> : null}
      {invoice.cashierName ? <div className="thermal-row"><span>Cashier</span><span>{invoice.cashierName}</span></div> : null}

      <hr className="thermal-hr" />

      <table className="thermal-items" style={{ fontSize: `${s.thermalLineItemFontSizePt}pt` }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left' }}>Item</th>
            <th className="qty">Qty</th>
            <th className="price">Price</th>
            <th className="total">Total</th>
          </tr>
        </thead>
        <tbody>
          {invoice.items.map((item) => (
            <React.Fragment key={item.id}>
              <tr>
                <td style={{ paddingRight: '1mm' }}>
                  <div style={{ fontWeight: 600, wordBreak: 'break-word' }}>{item.name}</div>
                  <div style={{ fontSize: '0.9em', color: '#222' }}>
                    {item.sku}{item.variantLabel ? ` · ${item.variantLabel}` : ''}
                  </div>
                  {Number(item.lineDiscount) > 0 ? (
                    <div style={{ fontSize: '0.85em' }}>Disc: -{money(item.lineDiscount)}</div>
                  ) : null}
                </td>
                <td className="qty">{item.quantity}</td>
                <td className="price">{money(item.unitPrice)}</td>
                <td className="total">{money(item.lineTotal)}</td>
              </tr>
            </React.Fragment>
          ))}
        </tbody>
      </table>

      <hr className="thermal-hr" />

      <div className="thermal-row"><span>Subtotal (products)</span><span>{money(invoice.grossAmount)}</span></div>
      {Number(invoice.lineDiscountTotal) > 0 ? <div className="thermal-row"><span>Line discounts</span><span>-{money(invoice.lineDiscountTotal)}</span></div> : null}
      {Number(invoice.orderDiscountAmount) > 0 ? (
        <div className="thermal-row">
          <span>Order discount{invoice.orderDiscountType === 'PERCENT' && invoice.orderDiscountValue ? ` (${invoice.orderDiscountValue}%)` : ''}</span>
          <span>-{money(invoice.orderDiscountAmount)}</span>
        </div>
      ) : null}
      {Number(invoice.deliveryCharge) > 0 ? <div className="thermal-row"><span>Delivery charge</span><span>{money(invoice.deliveryCharge)}</span></div> : null}
      <div className="thermal-row" style={{ fontWeight: 700, fontSize: '1.05em', borderTop: '1px solid #000', marginTop: '1mm', paddingTop: '1mm' }}>
        <span>Total payable</span><span>{money(invoice.customerCollectable)}</span>
      </div>
      <div className="thermal-row"><span>Total paid</span><span>{money(invoice.amountPaid)}</span></div>
      {invoice.isInStore ? (
        <div className="thermal-row" style={{ fontWeight: 700 }}><span>Amount collected</span><span>{money(invoice.collectedAmount)}</span></div>
      ) : (
        <div className="thermal-row" style={{ fontWeight: 700 }}><span>Courier collectable (COD)</span><span>{money(invoice.courierCollectableAmount)}</span></div>
      )}
      {Number(invoice.outstandingAmount) > 0 ? <div className="thermal-row"><span>Outstanding</span><span>{money(invoice.outstandingAmount)}</span></div> : null}
      {Number(invoice.changeAmount) > 0 ? <div className="thermal-row"><span>Change</span><span>{money(invoice.changeAmount)}</span></div> : null}
      {Number(invoice.refundedAmount) > 0 ? <div className="thermal-row"><span>Refunded</span><span>{money(invoice.refundedAmount)}</span></div> : null}

      <hr className="thermal-hr" />

      <div className="thermal-center" style={{ marginTop: '2mm', whiteSpace: 'pre-wrap' }}>
        {s.footerMessage ? <div style={{ fontWeight: 600 }}>{s.footerMessage}</div> : null}
        {s.footerNote ? <div style={{ marginTop: '1mm', fontSize: '0.9em' }}>{s.footerNote}</div> : null}
      </div>
    </div>
  );
}

export function NormalInvoice({ invoice, settings }: Props) {
  const s = settings;
  const pageW = s.normalPaperSize === 'LETTER' ? '8.5in' : '210mm';
  const pageH = s.normalPaperSize === 'LETTER' ? '11in' : '297mm';
  const size = s.normalOrientation === 'landscape' ? `${pageH} ${pageW}` : `${pageW} ${pageH}`;

  return (
    <div
      className="normal-invoice"
      style={{
        maxWidth: s.normalOrientation === 'landscape' ? '277mm' : '180mm',
        margin: '0 auto',
        padding: `${s.normalMarginTopMm}mm ${s.normalMarginXmm}mm ${s.normalMarginBottomMm}mm ${s.normalMarginXmm}mm`,
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif',
        fontSize: `${s.normalFontSizePt}pt`,
        lineHeight: 1.4,
        color: '#111',
        background: '#fff',
      }}
    >
      <style>{`
        @page { size: ${size}; margin: 0; }
        @media print {
          html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .no-print { display: none !important; }
        }
        .normal-invoice * { box-sizing: border-box; }
        .n-row { display: flex; justify-content: space-between; gap: 12px; }
        .n-muted { color: #555; }
        .n-table { width: 100%; border-collapse: collapse; margin-top: 6mm; }
        .n-table th, .n-table td { padding: 2.2mm 1.5mm; vertical-align: top; border-bottom: 1px solid #ddd; }
        .n-table th { text-align: left; font-size: 0.9em; text-transform: uppercase; letter-spacing: 0.03em; color: #444; border-bottom: 1px solid #999; }
        .n-right { text-align: right; white-space: nowrap; }
        .n-total-box { margin-top: 6mm; margin-left: auto; width: min(100%, 90mm); }
        .n-total-box .n-row { padding: 1.2mm 0; }
        .n-total-box .grand { border-top: 1px solid #111; margin-top: 1.5mm; padding-top: 2mm; font-weight: 700; font-size: 1.1em; }
      `}</style>

      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8mm', alignItems: 'flex-start', borderBottom: '1px solid #999', paddingBottom: '4mm' }}>
        <div style={{ minWidth: 0 }}>
          {s.normalShowLogo && s.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={s.logoUrl} alt="" style={{ maxHeight: '18mm', maxWidth: '50mm', objectFit: 'contain', marginBottom: '2mm', display: 'block' }} />
          ) : null}
          <div style={{ fontSize: '1.7em', fontWeight: 700, lineHeight: 1.15 }}>{s.businessName || invoice.store.name}</div>
          {invoice.store.name && s.businessName ? <div style={{ marginTop: '1mm', fontWeight: 600 }}>{invoice.store.name}</div> : null}
          {(s.businessAddress || invoice.store.address) ? <div className="n-muted" style={{ marginTop: '1mm' }}>{s.businessAddress || invoice.store.address}</div> : null}
          {(s.businessPhone || invoice.store.phone) ? <div className="n-muted">{s.businessPhone || invoice.store.phone}</div> : null}
          {s.normalHeaderNote ? <div className="n-muted" style={{ marginTop: '1mm' }}>{s.normalHeaderNote}</div> : null}
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: '1.5em', fontWeight: 700, letterSpacing: '0.02em' }}>INVOICE</div>
          <div style={{ marginTop: '2mm' }}><span className="n-muted">Invoice # </span><span style={{ fontWeight: 700, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{invoice.code}</span></div>
          <div><span className="n-muted">Date: </span>{fmtDate(invoice.createdAt)}</div>
          <div><span className="n-muted">Channel: </span>{invoice.isInStore ? 'In-store sale' : invoice.channel === 'FACEBOOK' ? 'Facebook' : invoice.channel === 'WEBSITE' ? 'Website' : 'Other'}</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8mm', marginTop: '5mm' }}>
        <div>
          <div style={{ fontSize: '0.85em', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#555', marginBottom: '1.5mm' }}>Bill to</div>
          <div style={{ fontWeight: 600 }}>{invoice.customer.name || 'Walk-in customer'}</div>
          {invoice.customer.phone ? <div>{invoice.customer.phone}</div> : null}
          {invoice.customer.altPhone ? <div className="n-muted">Alt: {invoice.customer.altPhone}</div> : null}
          {invoice.customer.address ? <div className="n-muted">{invoice.customer.address}</div> : null}
          {(invoice.customer.upazila || invoice.customer.district) ? (
            <div className="n-muted">{[invoice.customer.upazila, invoice.customer.district].filter(Boolean).join(', ')}</div>
          ) : null}
        </div>
        <div>
          <div style={{ fontSize: '0.85em', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#555', marginBottom: '1.5mm' }}>Sale details</div>
          {invoice.cashierName ? <div><span className="n-muted">Cashier: </span>{invoice.cashierName}</div> : null}
          <div><span className="n-muted">Order status: </span>{invoice.status.replaceAll('_', ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</div>
          <div><span className="n-muted">Payment: </span>{invoice.paymentStatus}</div>
        </div>
      </div>

      <table className="n-table">
        <thead>
          <tr>
            <th style={{ width: '5%' }}>#</th>
            <th style={{ width: '43%' }}>Item</th>
            <th className="n-right" style={{ width: '10%' }}>Qty</th>
            <th className="n-right" style={{ width: '16%' }}>Unit price</th>
            <th className="n-right" style={{ width: '12%' }}>Discount</th>
            <th className="n-right" style={{ width: '14%' }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {invoice.items.map((item, index) => (
            <tr key={item.id}>
              <td className="n-muted">{index + 1}</td>
              <td>
                <div style={{ fontWeight: 500 }}>{item.name}</div>
                <div className="n-muted" style={{ fontSize: '0.88em', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                  {item.sku}{item.variantLabel ? ` · ${item.variantLabel}` : ''}
                </div>
              </td>
              <td className="n-right">{item.quantity}</td>
              <td className="n-right">{money(item.unitPrice)}</td>
              <td className="n-right">{Number(item.lineDiscount) > 0 ? discountLabel(item.discountType, item.discountValue, item.lineDiscount) : <span className="n-muted">—</span>}</td>
              <td className="n-right" style={{ fontWeight: 500 }}>{money(item.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="n-total-box">
        <div className="n-row"><span className="n-muted">Total product price</span><span>{money(invoice.grossAmount)}</span></div>
        {Number(invoice.lineDiscountTotal) > 0 ? <div className="n-row"><span className="n-muted">Line-item discounts</span><span>-{money(invoice.lineDiscountTotal)}</span></div> : null}
        {Number(invoice.orderDiscountAmount) > 0 ? (
          <div className="n-row">
            <span className="n-muted">Order-level discount{invoice.orderDiscountType === 'PERCENT' && invoice.orderDiscountValue ? ` (${invoice.orderDiscountValue}%)` : ''}</span>
            <span>-{money(invoice.orderDiscountAmount)}</span>
          </div>
        ) : null}
        {Number(invoice.deliveryCharge) > 0 ? <div className="n-row"><span className="n-muted">Delivery charge</span><span>{money(invoice.deliveryCharge)}</span></div> : null}
        <div className="n-row grand"><span>Total payable</span><span>{money(invoice.customerCollectable)}</span></div>
        <div className="n-row"><span className="n-muted">Total amount paid</span><span>{money(invoice.amountPaid)}</span></div>
        {invoice.isInStore ? (
          <div className="n-row"><span className="n-muted">Amount collected</span><span style={{ fontWeight: 600 }}>{money(invoice.collectedAmount)}</span></div>
        ) : (
          <div className="n-row"><span className="n-muted">Courier collectable (COD)</span><span style={{ fontWeight: 600 }}>{money(invoice.courierCollectableAmount)}</span></div>
        )}
        {Number(invoice.outstandingAmount) > 0 ? <div className="n-row"><span className="n-muted">Outstanding</span><span>{money(invoice.outstandingAmount)}</span></div> : null}
        {Number(invoice.changeAmount) > 0 ? <div className="n-row"><span className="n-muted">Change</span><span>{money(invoice.changeAmount)}</span></div> : null}
        {Number(invoice.refundedAmount) > 0 ? <div className="n-row"><span className="n-muted">Refunded</span><span>{money(invoice.refundedAmount)}</span></div> : null}
      </div>

      <div style={{ marginTop: '12mm', borderTop: '1px solid #ddd', paddingTop: '4mm', fontSize: '0.92em' }}>
        {s.footerMessage ? <p style={{ margin: 0, fontWeight: 600 }}>{s.footerMessage}</p> : null}
        {s.normalFooterNote ? <p style={{ margin: '1.5mm 0 0', color: '#555', whiteSpace: 'pre-wrap' }}>{s.normalFooterNote}</p> : s.footerNote ? <p style={{ margin: '1.5mm 0 0', color: '#555', whiteSpace: 'pre-wrap' }}>{s.footerNote}</p> : null}
      </div>
    </div>
  );
}
