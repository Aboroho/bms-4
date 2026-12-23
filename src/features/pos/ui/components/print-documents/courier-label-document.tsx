'use client';

import * as React from 'react';
import { CalendarDays, Printer } from 'lucide-react';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import {
  COURIER_LABEL_COLUMNS,
  COURIER_LABEL_COLUMN_WEIGHTS,
  courierLabelItemCells,
  formatWholeTaka,
  layoutCourierLabelItems,
  wrappedCourierTextLines,
  type CourierLabelItem,
} from '@/features/pos/domain/courier-label-layout';
import { formatDate } from '@/lib/dates';
import { mmToPx } from '@/features/pos/domain/print-documents';
import { PrintDocumentRoot } from './document-kit';
import {
  fitCode128ToWidth,
  renderCode128Svg,
  type BarcodeResult,
} from './barcodes';

/** Measure text with a canvas when the browser provides one. */
export function createTextMeasure(): (value: string, fontSizePt: number) => number {
  if (typeof document === 'undefined') {
    return (value, fontSizePt) => value.length * fontSizePt * 0.55;
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return (value, fontSizePt) => value.length * fontSizePt * 0.55;
  return (value, fontSizePt) => {
    context.font = `${(fontSizePt * 96) / 72}px Arial, Helvetica, sans-serif`;
    return context.measureText(value).width;
  };
}

export type PreparedCourierLabelPage = {
  items: CourierLabelItem[];
  fontSizePt: number;
};

export type PreparedCourierLabel = {
  id: string;
  order: CourierInvoicePrintRow;
  pages: PreparedCourierLabelPage[];
  /** `null` when the barcode is switched off for this document. */
  barcode: BarcodeResult | null;
  error: string | null;
  warning: string | null;
};

/** Shared geometry so the layout engine, the fit check and the renderer agree. */
export function courierLabelGeometry(settings: CourierLabelSettings) {
  const innerWidthMm = Math.max(1, settings.labelWidthMm - settings.safeMarginMm * 2);
  const innerHeightMm = Math.max(1, settings.labelHeightMm - settings.safeMarginMm * 2);
  const barcodeAreaWidthMm = Math.max(
    1,
    (settings.barcodePosition === 'right' ? (innerWidthMm - 2) / 2 : innerWidthMm) - settings.barcodeQuietZoneMm * 2,
  );
  return {
    innerWidthMm,
    innerHeightMm,
    headerHeightMm: innerHeightMm * (settings.headerRatioPercent / 100),
    itemsHeightMm: innerHeightMm * (1 - settings.headerRatioPercent / 100),
    barcodeAreaWidthMm,
  };
}

/** Top spacing before the customer name on the recipient block (mm). */
export const COURIER_LABEL_CUSTOMER_GAP_MM = 1.2;

/** The combined dates line as plain text — used for fit estimation and tests. */
export function courierLabelDatesText(order: Pick<CourierInvoicePrintRow, 'bookedAt'>, printedAt: Date): string {
  const booked = order.bookedAt ? `Booked ${formatDate(order.bookedAt)}` : null;
  const printed = `Printed ${formatDate(printedAt)}`;
  return booked ? `${booked} · ${printed}` : printed;
}

/** Estimated wrapped height of the recipient block, used to flag clipping. */
function recipientBlockFits(
  order: CourierInvoicePrintRow,
  settings: CourierLabelSettings,
  widthMm: number,
  heightMm: number,
  measure: (value: string, fontSizePt: number) => number,
  headingMm: number,
): boolean {
  const widthPx = mmToPx(widthMm);
  const pxPt = (pt: number) => (pt * 96) / 72;
  const dateSize = Math.max(5, settings.fontSizePt - 1);
  const lines = [
    { text: order.code, size: settings.orderFontSizePt },
    // The booking date and the printing date share one compact line beneath
    // the order number (it wraps as a unit on narrow labels).
    { text: courierLabelDatesText(order, new Date()), size: dateSize },
    { text: order.customerName, size: settings.customerFontSizePt },
    { text: order.customerPhone ?? '', size: settings.phoneFontSizePt },
    { text: order.customerAddress, size: settings.addressFontSizePt },
  ];
  let usedMm = headingMm + COURIER_LABEL_CUSTOMER_GAP_MM;
  // Points → millimetres: pt × 25.4 / 72. (The previous estimate multiplied
  // by 96/72 — pixels — and treated the result as millimetres, inflating the
  // block by ~10 mm and flagging labels that actually fit.)
  if (settings.showBrand) usedMm += ((settings.brandFontSizePt * 25.4) / 72) * settings.lineHeight;
  for (const line of lines) {
    if (!line.text) continue;
    const count = wrappedCourierTextLines(line.text, widthPx, (value) => measure(value, line.size));
    usedMm += count * (pxPt(line.size) * settings.lineHeight * 25.4) / 96;
  }
  return usedMm <= heightMm + 0.01;
}

/**
 * One order → one or more physical label pages, plus its barcode.
 *
 * Everything here is pure: given the same order and settings it returns the
 * same pages and the same artwork, so the preview and the print document share
 * one calculation instead of each running their own.
 */
export function prepareCourierLabel(
  order: CourierInvoicePrintRow,
  settings: CourierLabelSettings,
  measure: (value: string, fontSizePt: number) => number,
): PreparedCourierLabel {
  const geometry = courierLabelGeometry(settings);
  const layout = layoutCourierLabelItems(
    order.items,
    settings.labelWidthMm,
    settings.labelHeightMm,
    measure,
    {
      safeMarginMm: settings.safeMarginMm,
      headerRatioPercent: settings.headerRatioPercent,
      itemsHeadingMm: mmToPx(settings.itemsHeadingFontSizePt * 1.3) * 25.4 / 96 + settings.sectionSpacingMm * 2,
      lineHeight: settings.lineHeight,
    },
  );

  const barcode: BarcodeResult | null = (() => {
    if (!settings.showBarcode) return null;
    const artwork = renderCode128Svg(order.consignmentId);
    if (artwork.svg === null) return artwork;
    return fitCode128ToWidth(artwork, geometry.barcodeAreaWidthMm);
  })();

  const recipientWidthMm = settings.barcodePosition === 'right' ? (geometry.innerWidthMm - 2) / 2 : geometry.innerWidthMm;
  const fits = recipientBlockFits(
    order,
    settings,
    recipientWidthMm,
    geometry.headerHeightMm,
    measure,
    settings.sectionSpacingMm,
  );

  return {
    id: order.id,
    order,
    pages: layout.pages.map((items) => ({ items, fontSizePt: layout.fontSizePt })),
    barcode,
    error: barcode?.error ?? null,
    warning: barcode?.warning ?? (fits ? null : 'Recipient details may be clipped. Increase the header share, reduce the font size, or widen the label.'),
  };
}

/** Stable signature of everything that changes a prepared label. */
export function courierPreparationKey(orders: readonly CourierInvoicePrintRow[], settings: CourierLabelSettings): string {
  return JSON.stringify({
    settings,
    orders: orders.map((order) => [
      order.id,
      order.consignmentId,
      order.customerName,
      order.customerAddress,
      order.codAmount,
      order.bookedAt,
      order.items.map((item) => [item.sku, item.quantity, item.unitPrice, item.lineTotal]),
    ]),
  });
}

export type CourierPreparationState = {
  labels: PreparedCourierLabel[];
  processed: number;
  total: number;
  errors: string[];
  warnings: string[];
  ready: boolean;
};

const IDLE_STATE: CourierPreparationState = { labels: [], processed: 0, total: 0, errors: [], warnings: [], ready: false };

/**
 * Prepares a whole print job in small chunks so a 500-label batch never blocks
 * the UI thread, and is only `ready` once every label has its pages, artwork
 * and no unresolved error. Readiness is derived from the work, not from a timer.
 */
export function useCourierLabelPreparation(
  orders: readonly CourierInvoicePrintRow[],
  settings: CourierLabelSettings,
  chunkSize = 20,
  /**
   * Explicit re-run counter: bumping it restarts the pass for the same input,
   * which is how the bulk dialog offers “Retry preparation” after an error.
   */
  attempt = 0,
): CourierPreparationState {
  const key = React.useMemo(() => courierPreparationKey(orders, settings), [orders, settings]);
  const [state, setState] = React.useState<CourierPreparationState>(IDLE_STATE);
  const [stateKey, setStateKey] = React.useState('');

  React.useEffect(() => {
    if (orders.length === 0) {
      setState(IDLE_STATE);
      setStateKey(key);
      return;
    }
    let cancelled = false;
    const measure = createTextMeasure();
    let index = 0;
    setState({ labels: [], processed: 0, total: orders.length, errors: [], warnings: [], ready: false });
    setStateKey(key);

    const step = () => {
      if (cancelled) return;
      const end = Math.min(index + chunkSize, orders.length);
      const labels: PreparedCourierLabel[] = [];
      const errors: string[] = [];
      const warnings: string[] = [];
      for (; index < end; index += 1) {
        const order = orders[index]!;
        const prepared = prepareCourierLabel(order, settings, measure);
        labels.push(prepared);
        if (prepared.error) errors.push(`${order.code}: ${prepared.error}`);
        if (prepared.warning) warnings.push(`${order.code}: ${prepared.warning}`);
      }
      setState((previous) => ({
        labels: [...previous.labels, ...labels],
        processed: index,
        total: orders.length,
        errors: [...previous.errors, ...errors],
        warnings: [...previous.warnings, ...warnings],
        ready: false,
      }));
      if (index < orders.length) window.setTimeout(step, 0);
      else {
        setState((previous) => ({
          ...previous,
          ready: previous.processed === orders.length && previous.errors.length === 0,
        }));
      }
    };
    step();
    return () => {
      cancelled = true;
    };
  }, [attempt, chunkSize, key, orders, settings]);

  if (orders.length === 0) return { ...IDLE_STATE, total: 0, ready: false };
  return stateKey === key ? state : { ...IDLE_STATE, total: orders.length };
}

function BarcodeBlock({
  barcode,
  settings,
  heightMm,
}: {
  barcode: BarcodeResult | null;
  settings: CourierLabelSettings;
  heightMm: number;
}) {
  if (!settings.showBarcode || !barcode) return null;
  return (
    <div
      data-print-field="barcode"
      aria-label={`Code 128 barcode for ${settings.barcodeShowValue ? 'consignment' : 'this label'}`}
      style={{
        position: 'relative',
        width: '100%',
        height: `${heightMm}mm`,
        paddingInline: `${settings.barcodeQuietZoneMm}mm`,
        background: '#ffffff',
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {barcode.svg ? (
        <span
          // The artwork is generated locally from the consignment ID.
          dangerouslySetInnerHTML={{ __html: barcode.svg }}
          style={{ display: 'block', width: '100%', height: '100%' }}
          className="courier-barcode-art"
        />
      ) : (
        <span data-print-field="barcode-error" style={{ fontSize: `${settings.fontSizePt}pt`, fontWeight: 700 }}>
          {barcode.error ?? 'Barcode unavailable'}
        </span>
      )}
    </div>
  );
}

/**
 * The item table: one row per line item under the column headings
 * `SKU | PRICE | QTY | TOTAL PRICE`. The numeric columns keep fixed shares of
 * the width and right-align their values, so columns stay aligned whatever
 * the SKU length; monetary amounts print as whole integers.
 */
export function CourierLabelItemsTable({ items }: { items: CourierLabelItem[] }) {
  const template = `minmax(0, 1fr) ${COURIER_LABEL_COLUMN_WEIGHTS.price}fr ${COURIER_LABEL_COLUMN_WEIGHTS.quantity}fr ${COURIER_LABEL_COLUMN_WEIGHTS.total}fr`;
  const cell: React.CSSProperties = { minWidth: 0, overflowWrap: 'anywhere' };
  const numeric: React.CSSProperties = { ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
  return (
    <div role="table" aria-label="Line items" style={{ display: 'flex', flexDirection: 'column', gap: '0.2mm' }}>
      <div role="row" data-print-field="itemsHeader" style={{ display: 'grid', gridTemplateColumns: template, columnGap: '1.5mm', fontWeight: 700 }}>
        {COURIER_LABEL_COLUMNS.map((column, columnIndex) => (
          <span key={column} role="columnheader" style={columnIndex === 0 ? cell : numeric}>
            {column}
          </span>
        ))}
      </div>
      {items.map((item, itemIndex) => {
        const cells = courierLabelItemCells(item);
        return (
          <div role="row" key={`${item.sku}-${itemIndex}`} data-print-field="itemRow" data-item-sku={item.sku} style={{ display: 'grid', gridTemplateColumns: template, columnGap: '1.5mm' }}>
            <span role="cell" style={cell}>{cells.sku}</span>
            <span role="cell" style={numeric}>{cells.price}</span>
            <span role="cell" style={numeric}>{cells.quantity}</span>
            <span role="cell" style={numeric}>{cells.total}</span>
          </div>
        );
      })}
    </div>
  );
}

export function CourierLabelPageArtifact({
  label,
  settings: s,
  page,
  index,
  pageCount,
  printedAt,
}: {
  label: PreparedCourierLabel;
  settings: CourierLabelSettings;
  page: PreparedCourierLabelPage;
  index: number;
  pageCount: number;
  /** The actual print-generation date shown beneath the order number. */
  printedAt?: Date;
}) {
  const order = label.order;
  const geometry = courierLabelGeometry(s);
  const pageIndicator = s.pageIndicatorFormat === 'fraction' ? `${index + 1}/${pageCount}` : `Page ${index + 1} of ${pageCount}`;
  const columnGap = 2;

  const labelStyle: React.CSSProperties = {
    width: `${s.labelWidthMm}mm`,
    height: `${s.labelHeightMm}mm`,
    padding: `${s.safeMarginMm}mm`,
    background: s.background,
    color: s.textColor,
    fontFamily: printFontStack(s.fontFamily),
    fontSize: `${s.fontSizePt}pt`,
    lineHeight: String(s.lineHeight),
    border: s.borderWidthMm > 0 ? `${s.borderWidthMm}mm solid ${s.borderColor}` : undefined,
    overflow: 'hidden',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
  };

  return (
    <article
      className="print-page courier-label-page"
      data-testid="courier-label-page"
      data-order-code={order.code}
      data-order-id={order.id}
      data-page-index={index}
      style={labelStyle}
    >
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
        <header
          data-print-field="recipient-block"
          style={{
            display: 'grid',
            gridTemplateColumns: s.barcodePosition === 'right' && s.showBarcode ? `minmax(0, 1fr) minmax(0, 1fr)` : 'minmax(0, 1fr)',
            columnGap: `${columnGap}mm`,
            height: `${geometry.headerHeightMm}mm`,
            flex: 'none',
            minHeight: 0,
            paddingBottom: '1mm',
            borderBottom: `0.25mm solid ${s.textColor}`,
          }}
        >
          <section style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: `${s.sectionSpacingMm}mm` }}>
            {s.showBrand ? (
              <div
                data-print-field="brand"
                style={{ fontSize: `${s.brandFontSizePt}pt`, fontWeight: Number(s.brandWeight), lineHeight: 1.05, overflowWrap: 'anywhere' }}
              >
                {s.brandName || order.brandName || order.storeName}
              </div>
            ) : null}
            {s.showOrderCode ? (
              <div
                data-print-field="orderCode"
                style={{ fontSize: `${s.orderFontSizePt}pt`, fontWeight: Number(s.orderWeight), lineHeight: 1.1, overflowWrap: 'anywhere' }}
              >
                {order.code}
              </div>
            ) : null}
            <div
              data-print-field="dates"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                columnGap: '1.2mm',
                fontSize: `${Math.max(5, s.fontSizePt - 1)}pt`,
                lineHeight: 1.15,
              }}
            >
              {order.bookedAt ? (
                <span data-print-field="bookedAt" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6mm' }}>
                  <CalendarDays aria-hidden style={{ width: '1em', height: '1em', flex: 'none' }} />
                  <span>Booked {formatDate(order.bookedAt)}</span>
                </span>
              ) : null}
              {order.bookedAt ? <span aria-hidden>·</span> : null}
              <span data-print-field="printedAt" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6mm' }}>
                <Printer aria-hidden style={{ width: '1em', height: '1em', flex: 'none' }} />
                <span>Printed {formatDate(printedAt ?? new Date())}</span>
              </span>
            </div>
            {s.showCustomerName ? (
              <div
                data-print-field="customerName"
                style={{ fontSize: `${s.customerFontSizePt}pt`, fontWeight: Number(s.customerWeight), overflowWrap: 'anywhere', marginTop: `${COURIER_LABEL_CUSTOMER_GAP_MM}mm` }}
              >
                {order.customerName}
              </div>
            ) : null}
            {s.showPhone ? (
              <div data-print-field="phone" style={{ fontSize: `${s.phoneFontSizePt}pt`, overflowWrap: 'anywhere' }}>
                {order.customerPhone || 'Phone not provided'}
              </div>
            ) : null}
            {s.showAddress ? (
              <div data-print-field="address" style={{ fontSize: `${s.addressFontSizePt}pt`, overflowWrap: 'anywhere', lineHeight: 1.08 }}>
                {order.customerAddress || 'Delivery address not provided'}
              </div>
            ) : null}
          </section>

          <section style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: `${s.sectionSpacingMm}mm` }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1mm' }}>
              {s.showCourierName ? (
                <strong data-print-field="courierName" style={{ minWidth: 0, fontSize: `${s.fontSizePt}pt`, overflowWrap: 'anywhere' }}>
                  {order.courierName}
                </strong>
              ) : <span />}
              {s.showPageIndicator ? (
                <span data-print-field="pageIndicator" style={{ flex: 'none', fontSize: `${Math.max(5, s.fontSizePt - 1)}pt`, fontWeight: 700, whiteSpace: 'nowrap' }}>
                  {pageIndicator}
                </span>
              ) : null}
            </div>
            {s.showConsignment ? (
              <div
                data-print-field="consignment"
                style={{
                  fontFamily: printFontStack('mono'),
                  fontSize: `${s.consignmentFontSizePt}pt`,
                  fontWeight: 800,
                  lineHeight: 1.05,
                  overflowWrap: 'anywhere',
                }}
              >
                {order.consignmentId}
              </div>
            ) : null}
            {s.barcodePosition === 'right' ? <BarcodeBlock barcode={label.barcode} settings={s} heightMm={s.barcodeHeightMm} /> : null}
            {s.showCod ? (
              <div
                data-print-field="cod"
                style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '1mm', fontSize: `${s.fontSizePt}pt` }}
              >
                <span>{Number(order.codAmount) > 0 ? s.codLabel : ''}</span>
                <strong style={{ fontSize: `${s.codFontSizePt}pt`, fontWeight: 800, textAlign: 'right', overflowWrap: 'anywhere' }}>
                  {Number(order.codAmount) > 0 ? formatWholeTaka(order.codAmount) : s.prepaidLabel}
                </strong>
              </div>
            ) : null}
          </section>
        </header>

        {s.barcodePosition === 'bottom' && s.showBarcode ? (
          <div style={{ flex: 'none', marginTop: `${s.barcodeMarginMm}mm` }}>
            <BarcodeBlock barcode={label.barcode} settings={s} heightMm={s.barcodeHeightMm} />
            {s.barcodeShowValue ? (
              <div style={{ textAlign: 'center', fontFamily: printFontStack('mono'), fontSize: `${Math.max(5, s.consignmentFontSizePt - 1)}pt` }}>
                {order.consignmentId}
              </div>
            ) : null}
          </div>
        ) : null}

        {s.showItems ? (
          <section data-print-field="items" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, paddingTop: `${s.sectionSpacingMm}mm` }}>
            <div
              data-print-field="itemsHeading"
              style={{ flex: 'none', fontSize: `${s.itemsHeadingFontSizePt}pt`, fontWeight: 800, letterSpacing: '0.1em' }}
            >
              {s.itemsHeading}
            </div>
            <div
              data-print-field="itemsBody"
              style={{
                minHeight: 0,
                flex: 1,
                overflow: 'hidden',
                fontSize: `${page.fontSizePt}pt`,
                lineHeight: String(s.lineHeight),
              }}
            >
              {page.items.length === 0 ? (
                'No line items'
              ) : (
                <CourierLabelItemsTable items={page.items} />
              )}
            </div>
          </section>
        ) : null}
      </div>
    </article>
  );
}

/** Every page of every prepared label, in the order the user selected them. */
export function CourierLabelSheet({
  labels,
  settings,
  printedAt,
}: {
  labels: readonly PreparedCourierLabel[];
  settings: CourierLabelSettings;
  /**
   * The actual print-generation date. Captured once per sheet so every page
   * of one print job shows the same printing date; previews pass their own.
   */
  printedAt?: Date;
}) {
  const generatedAt = React.useMemo(() => printedAt ?? new Date(), [printedAt]);
  return (
    <PrintDocumentRoot
      document="courier-label"
      settings={settings}
      extraCss={`
        .courier-barcode-art svg { display: block; width: 100%; height: 100%; }
        @media print { .courier-label-page { margin: 0 !important; box-shadow: none !important; } }
      `}
    >
      {labels.map((label) => (
        <React.Fragment key={label.id}>
          {label.pages.map((page, index) => (
            <CourierLabelPageArtifact
              key={`${label.id}-${index}`}
              label={label}
              settings={settings}
              page={page}
              index={index}
              pageCount={label.pages.length}
              printedAt={generatedAt}
            />
          ))}
        </React.Fragment>
      ))}
    </PrintDocumentRoot>
  );
}
