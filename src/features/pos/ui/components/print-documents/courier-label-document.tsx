'use client';

import * as React from 'react';
import { CalendarDays } from 'lucide-react';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import {
  COURIER_LABEL_CELL_INSET_MM,
  COURIER_LABEL_HEADER_COLUMN_GAP_MM,
  COURIER_LABEL_LINE_HEIGHT,
  COURIER_LABEL_PRINTED_FOOTER_GAP_MM,
  COURIER_LABEL_ROW_GAP_MM,
  COURIER_LABEL_SMALL_TEXT_MIN_PT,
  courierLabelBarcodeValueLineMm,
  courierLabelBottomBarcodeBlockMm,
  courierLabelColumnPercents,
  courierLabelDatesText,
  courierLabelGeometry,
  courierLabelItemCells,
  courierLabelItemsAreaHeightMm,
  courierLabelPrintedFooterMm,
  courierLabelSettingsColumnWeights,
  formatCourierLabelDate,
  formatWholeTaka,
  layoutCourierLabelItems,
  measureCourierLabelHeader,
  type CourierLabelHeaderFit,
  type CourierLabelItem,
} from '@/features/pos/domain/courier-label-layout';
import { printPageCss } from '@/features/pos/domain/print-documents';
import { PrintDocumentRoot, PrintLogo } from './document-kit';
import {
  fitCode128ToWidth,
  renderCode128Svg,
  type BarcodeResult,
} from './barcodes';
import { printDocumentChunked } from '../printing/print-document';

/**
 * Measures text with a canvas in the CONFIGURED font family, memoised per
 * (size, text) for the lifetime of the measure. The renderer prints with
 * `printFontStack(settings.fontFamily)` — measuring must use the same stack or
 * the layout engine and the rendered document would disagree.
 */
export function createTextMeasure(fontStack: string = 'Arial, Helvetica, sans-serif'): (value: string, fontSizePt: number) => number {
  const fallback = (value: string, fontSizePt: number) => value.length * fontSizePt * 0.55;
  if (typeof document === 'undefined') return fallback;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return fallback;
  const cache = new Map<string, number>();
  return (value, fontSizePt) => {
    const key = `${fontSizePt}|${value}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    context.font = `${(fontSizePt * 96) / 72}px ${fontStack}`;
    const width = context.measureText(value).width;
    if (cache.size < 20000) cache.set(key, width);
    return width;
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
  /**
   * The header height this label is actually rendered at (mm) — measured
   * against the real recipient/courier content by the same geometry the
   * renderer applies. The renderer never recomputes it.
   */
  headerHeightMm: number;
  /** `null` when the barcode is switched off for this document. */
  barcode: BarcodeResult | null;
  error: string | null;
  warning: string | null;
};

/** Re-exported so every consumer reads the one shared geometry. */
export { courierLabelGeometry, courierLabelDatesText };

/**
 * One order → one or more physical label pages, plus its barcode.
 *
 * Everything here is pure: given the same order and settings it returns the
 * same pages, header height and artwork, so the preview and the print
 * document share one calculation instead of each running their own. The
 * layout engine and the renderer consume the identical geometry from
 * `courierLabelGeometry` / `courierLabelItemsAreaHeightMm`.
 */
export function prepareCourierLabel(
  order: CourierInvoicePrintRow,
  settings: CourierLabelSettings,
  measure?: (value: string, fontSizePt: number) => number,
  printedAt: Date = new Date(),
): PreparedCourierLabel {
  const measureText = measure ?? createTextMeasure(printFontStack(settings.fontFamily));
  const geometry = courierLabelGeometry(settings);

  const header: CourierLabelHeaderFit = measureCourierLabelHeader(order, settings, measureText, printedAt);

  const layout = layoutCourierLabelItems(order.items, settings, measureText, header.effectiveMm);

  const barcode: BarcodeResult | null = (() => {
    if (!settings.showBarcode) return null;
    const artwork = renderCode128Svg(order.consignmentId);
    if (artwork.svg === null) return artwork;
    return fitCode128ToWidth(artwork, geometry.barcodeAreaWidthMm);
  })();

  const warning = (() => {
    if (barcode?.warning) return barcode.warning;
    if (header.overflows) {
      return 'Recipient details do not fit the label even with the enlarged header. Increase the label height or reduce the font sizes.';
    }
    if (layout.itemOverflow) {
      return 'An item row is taller than the items area even on an empty page. Increase the label height or reduce the item font size.';
    }
    return null;
  })();

  return {
    id: order.id,
    order,
    pages: layout.pages.map((items) => ({ items, fontSizePt: layout.fontSizePt })),
    headerHeightMm: header.effectiveMm,
    barcode,
    error: barcode?.error ?? null,
    warning,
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
      order.customerPhone,
      order.customerAddress,
      order.courierName,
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
 *
 * Labels accumulate in a single mutable list — no ever-growing array is copied
 * per chunk — and each chunk publishes progress by bumping `processed`. A label
 * that throws during preparation is reported against its order code and blocks
 * readiness; nothing is silently skipped.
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
    // One measure for the whole pass, in the configured font family.
    const measure = createTextMeasure(printFontStack(settings.fontFamily));
    const labels: PreparedCourierLabel[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    let index = 0;
    setState({ labels, processed: 0, total: orders.length, errors, warnings, ready: false });
    setStateKey(key);

    const step = () => {
      if (cancelled) return;
      const end = Math.min(index + chunkSize, orders.length);
      for (; index < end; index += 1) {
        const order = orders[index]!;
        try {
          const prepared = prepareCourierLabel(order, settings, measure);
          labels.push(prepared);
          if (prepared.error) errors.push(`${order.code}: ${prepared.error}`);
          if (prepared.warning) warnings.push(`${order.code}: ${prepared.warning}`);
        } catch (error) {
          // A failed preparation blocks printing and names the affected order.
          errors.push(`${order.code}: ${error instanceof Error ? error.message : 'Label preparation failed.'}`);
        }
      }
      const done = index >= orders.length;
      setState({
        labels,
        processed: index,
        total: orders.length,
        errors: [...errors],
        warnings: [...warnings],
        ready: done && errors.length === 0,
      });
      if (!done) window.setTimeout(step, 0);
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
 * SKU | PRICE | QTY | TOTAL PRICE — one row per line item, in printing order.
 *
 * A real semantic `<table>`: one shared `<colgroup>` fixes every column for
 * header and body from the SAME geometry the layout engine measures with
 * (`courierLabelColumnPercents` / `courierLabelColumnTextWidths` — full
 * widths including padding, totalling exactly 100% of the content width).
 * Every cell carries the same balanced horizontal inset on both sides
 * (`COURIER_LABEL_CELL_INSET_MM`; neighbouring insets sum to the configured
 * column gap, edges included), so text never touches a border in any border
 * style and changing border width cannot shift a column (`border-box`).
 * SKU is left-aligned, the numeric columns right-aligned, in header and
 * body alike; numeric cells never wrap. Row height stays one text line plus
 * the shared row gap (cell padding below every row but the last), matching
 * the pagination arithmetic exactly.
 */
export function CourierLabelItemsTable({ items, settings: s }: { items: CourierLabelItem[]; settings: CourierLabelSettings }) {
  const geometry = courierLabelGeometry(s);
  const weights = courierLabelSettingsColumnWeights(s);
  const contentWidthPx = (geometry.contentWidthMm / 25.4) * 96;
  const columnPercents = courierLabelColumnPercents(contentWidthPx, weights);
  const percents = [columnPercents.sku, columnPercents.price, columnPercents.quantity, columnPercents.total];
  const headings = [s.skuHeading, s.priceHeading, s.qtyHeading, s.totalHeading];
  const border = s.tableBorderStyle === 'none' ? undefined : `${s.tableBorderWidthMm}mm solid ${s.tableBorderColor}`;
  const vertical = s.tableBorderStyle === 'full' ? border : undefined;
  const inset = `${COURIER_LABEL_CELL_INSET_MM}mm`;
  const baseCell: React.CSSProperties = { boxSizing: 'border-box', padding: 0, verticalAlign: 'top' };
  const cellFor = (column: number, lastRow: boolean): React.CSSProperties => ({
    ...baseCell,
    paddingLeft: inset,
    paddingRight: inset,
    paddingBottom: lastRow ? 0 : `${COURIER_LABEL_ROW_GAP_MM}mm`,
    textAlign: column === 0 ? 'left' : 'right',
    borderBottom: border,
    ...(column > 0 ? { borderLeft: vertical } : {}),
    ...(column === 3 ? { borderRight: vertical } : {}),
  });
  const numericCell = (column: number, lastRow: boolean): React.CSSProperties => ({
    ...cellFor(column, lastRow),
    textAlign: 'right',
    whiteSpace: 'nowrap',
  });
  // Headings may wrap inside their column (pagination counts the wrapped
  // header lines via `courierLabelHeadingLines`); body numerics never wrap.
  const headingCell = (column: number): React.CSSProperties => ({ ...cellFor(column, false), overflowWrap: 'anywhere' });
  return (
    <table
      data-print-field="itemsTable"
      style={{
        width: '100%',
        tableLayout: 'fixed',
        borderCollapse: 'separate',
        borderSpacing: 0,
        fontWeight: Number(s.itemsWeight),
      }}
    >
      <colgroup>
        {percents.map((percent, column) => (
          <col key={column} style={{ width: `${percent}%` }} />
        ))}
      </colgroup>
      <thead>
        <tr style={{ fontWeight: Number(s.columnHeadingWeight) }}>
          <th scope="col" style={headingCell(0)}>{headings[0]}</th>
          <th scope="col" style={headingCell(1)}>{headings[1]}</th>
          <th scope="col" style={headingCell(2)}>{headings[2]}</th>
          <th scope="col" style={headingCell(3)}>{headings[3]}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, index) => {
          const cells = courierLabelItemCells(item);
          const lastRow = index === items.length - 1;
          return (
            <tr key={`${item.sku}-${index}`}>
              <td data-print-field="itemSku" style={{ ...cellFor(0, lastRow), overflowWrap: 'anywhere' }}>{cells.sku}</td>
              <td style={numericCell(1, lastRow)}>{cells.price}</td>
              <td style={numericCell(2, lastRow)}>{cells.quantity}</td>
              <td style={numericCell(3, lastRow)}>{cells.total}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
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
  const headerHeightMm = label.headerHeightMm ?? geometry.headerHeightMm;
  const itemsAreaHeightMm = courierLabelItemsAreaHeightMm(s, headerHeightMm);
  const pageIndicator = s.pageIndicatorFormat === 'fraction' ? `${index + 1}/${pageCount}` : `Page ${index + 1} of ${pageCount}`;
  /*
   * The recipient/courier area is two REAL columns only when the barcode is
   * enabled AND positioned right. Otherwise the courier/consignment/COD block
   * stacks beneath the recipient in the SAME column — it can never fall into
   * an overflowing implicit grid row.
   */
  const twoColumns = geometry.twoColumnHeader;
  const gap = `${s.sectionSpacingMm}mm`;
  const datesPt = Math.max(COURIER_LABEL_SMALL_TEXT_MIN_PT, s.fontSizePt - 1);
  const barcodeValueLineMm = courierLabelBarcodeValueLineMm(s);
  const bottomBarcodeBlockMm = courierLabelBottomBarcodeBlockMm(s);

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
    flex: 'none',
  };

  const recipientSection = (
    <section data-print-field="recipient" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap }}>
      {geometry.logoBlockMm > 0 ? (
        <PrintLogo
          url={s.logoUrl}
          widthMm={Math.min(s.logoWidthMm, geometry.recipientColumnWidthMm)}
          heightMm={s.logoHeightMm}
          align={s.brandAlign}
          grayscale={s.logoGrayscale}
        />
      ) : null}
      {s.showBrand ? (
        <div
          data-print-field="brand"
          style={{
            fontSize: `${s.brandFontSizePt}pt`,
            fontWeight: Number(s.brandWeight),
            lineHeight: s.brandLineHeight,
            textAlign: s.brandAlign,
            color: s.brandColor ?? s.textColor,
            overflowWrap: 'anywhere',
          }}
        >
          {s.brandName || order.brandName || order.storeName}
        </div>
      ) : null}
      {s.showOrderCode ? (
        <div
          data-print-field="orderCode"
          style={{
            fontSize: `${s.orderFontSizePt}pt`,
            fontWeight: Number(s.orderWeight),
            lineHeight: s.orderLineHeight,
            textAlign: s.orderAlign,
            color: s.orderColor ?? s.textColor,
            overflowWrap: 'anywhere',
          }}
        >
          {order.code}
        </div>
      ) : null}
      {s.showBookedAt && order.bookedAt ? (
        <div
          data-print-field="dates"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            columnGap: '1.2mm',
            fontSize: `${s.bookedFontSizePt}pt`,
            fontWeight: Number(s.bookedWeight),
            lineHeight: s.datesLineHeight,
          }}
        >
          <span data-print-field="bookedAt" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6mm' }}>
            <CalendarDays aria-hidden style={{ width: '1em', height: '1em', flex: 'none' }} />
            <span>{s.bookedLabel} {formatCourierLabelDate(order.bookedAt)}</span>
          </span>
        </div>
      ) : null}
      {s.showCustomerName ? (
        <div
          data-print-field="customerName"
          style={{
            fontSize: `${s.customerFontSizePt}pt`,
            fontWeight: Number(s.customerWeight),
            overflowWrap: 'anywhere',
            marginTop: `${s.customerTopGapMm}mm`,
            textAlign: s.customerAlign,
            color: s.customerColor ?? s.textColor,
          }}
        >
          {order.customerName}
        </div>
      ) : null}
      {s.showPhone ? (
        <div
          data-print-field="phone"
          style={{
            fontSize: `${s.phoneFontSizePt}pt`,
            fontWeight: Number(s.phoneWeight),
            overflowWrap: 'anywhere',
            textAlign: s.phoneAlign,
            color: s.phoneColor ?? s.textColor,
          }}
        >
          {order.customerPhone || 'Phone not provided'}
        </div>
      ) : null}
      {s.showAddress ? (
        <div
          data-print-field="address"
          style={{
            fontSize: `${s.addressFontSizePt}pt`,
            fontWeight: Number(s.addressWeight),
            overflowWrap: 'anywhere',
            lineHeight: s.addressLineHeight,
            textAlign: s.addressAlign,
            color: s.addressColor ?? s.textColor,
          }}
        >
          {order.customerAddress || 'Delivery address not provided'}
        </div>
      ) : null}
    </section>
  );

  const courierSection = (
    <section data-print-field="courier-block" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap }}>
      {s.showCourierName || s.showPageIndicator ? (
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1mm' }}>
          {s.showCourierName ? (
            <strong
              data-print-field="courierName"
              style={{
                minWidth: 0,
                fontSize: `${s.fontSizePt}pt`,
                fontWeight: Number(s.courierNameWeight),
                textAlign: s.courierNameAlign,
                color: s.courierNameColor ?? s.textColor,
                overflowWrap: 'anywhere',
              }}
            >
              {order.courierName}
            </strong>
          ) : <span />}
          {s.showPageIndicator ? (
            <span data-print-field="pageIndicator" style={{ flex: 'none', fontSize: `${datesPt}pt`, fontWeight: 700, lineHeight: 1.15, whiteSpace: 'nowrap' }}>
              {pageIndicator}
            </span>
          ) : null}
        </div>
      ) : null}
      {s.showConsignment ? (
        <div
          data-print-field="consignment"
          style={{
            fontFamily: printFontStack('mono'),
            fontSize: `${s.consignmentFontSizePt}pt`,
            fontWeight: Number(s.consignmentWeight),
            lineHeight: s.consignmentLineHeight,
            textAlign: s.consignmentAlign,
            color: s.consignmentColor ?? s.textColor,
            overflowWrap: 'anywhere',
          }}
        >
          {order.consignmentId}
        </div>
      ) : null}
      {twoColumns ? <BarcodeBlock barcode={label.barcode} settings={s} heightMm={s.barcodeHeightMm} /> : null}
      {s.showCod ? (
        <div
          data-print-field="cod"
          style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '1mm', fontSize: `${s.fontSizePt}pt` }}
        >
          <span>{Number(order.codAmount) > 0 ? s.codLabel : ''}</span>
          <strong style={{ fontSize: `${s.codFontSizePt}pt`, fontWeight: Number(s.codWeight), color: s.codColor ?? s.textColor, textAlign: 'right', overflowWrap: 'anywhere' }}>
            {Number(order.codAmount) > 0 ? formatWholeTaka(order.codAmount) : s.prepaidLabel}
          </strong>
        </div>
      ) : null}
    </section>
  );

  return (
    <article
      className="print-page courier-label-page"
      data-testid="courier-label-page"
      data-order-code={order.code}
      data-order-id={order.id}
      data-page-index={index}
      style={labelStyle}
    >
      <header
        data-print-field="recipient-block"
        style={
          twoColumns
            ? {
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                columnGap: `${COURIER_LABEL_HEADER_COLUMN_GAP_MM}mm`,
                height: `${headerHeightMm}mm`,
                flex: 'none',
                minHeight: 0,
                paddingBottom: '1mm',
                borderBottom: `0.25mm solid ${s.textColor}`,
              }
            : {
                // One column: recipient first, courier block stacked below it.
                display: 'flex',
                flexDirection: 'column',
                rowGap: gap,
                height: `${headerHeightMm}mm`,
                flex: 'none',
                minHeight: 0,
                paddingBottom: '1mm',
                borderBottom: `0.25mm solid ${s.textColor}`,
              }
        }
      >
        {recipientSection}
        {courierSection}
      </header>

      {bottomBarcodeBlockMm > 0 ? (
        <div data-print-field="bottom-barcode-block" style={{ flex: 'none', height: `${bottomBarcodeBlockMm}mm`, marginTop: 0 }}>
          <div style={{ height: `${s.barcodeMarginMm}mm` }} />
          <BarcodeBlock barcode={label.barcode} settings={s} heightMm={s.barcodeHeightMm} />
          {s.barcodeShowValue ? (
            <div
              style={{
                textAlign: 'center',
                fontFamily: printFontStack('mono'),
                fontSize: `${Math.max(COURIER_LABEL_SMALL_TEXT_MIN_PT, s.consignmentFontSizePt - 1)}pt`,
                fontWeight: Number(s.barcodeValueWeight),
                lineHeight: COURIER_LABEL_LINE_HEIGHT,
                height: `${barcodeValueLineMm}mm`,
                overflow: 'hidden',
              }}
            >
              {order.consignmentId}
            </div>
          ) : null}
        </div>
      ) : null}

      {s.showItems ? (
        <section data-print-field="items" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 'none', paddingTop: `${s.itemsTopGapMm}mm` }}>
          <div
            data-print-field="itemsHeading"
            style={{
              flex: 'none',
              fontSize: `${s.itemsHeadingFontSizePt}pt`,
              fontWeight: Number(s.itemsHeadingWeight),
              letterSpacing: '0.1em',
              lineHeight: s.itemsHeadingLineHeight,
              textAlign: s.itemsHeadingAlign,
              color: s.itemsHeadingColor ?? s.textColor,
              marginBottom: `${s.itemsHeadingGapMm}mm`,
            }}
          >
            {s.itemsHeading}
          </div>
          <div
            data-print-field="itemsBody"
            style={{
              minHeight: 0,
              height: `${itemsAreaHeightMm}mm`,
              overflow: 'hidden',
              fontSize: `${page.fontSizePt}pt`,
              fontWeight: Number(s.itemsWeight),
              lineHeight: String(s.lineHeight),
            }}
          >
            {page.items.length === 0 ? (
              'No line items'
            ) : (
              <CourierLabelItemsTable items={page.items} settings={s} />
            )}
          </div>
        </section>
      ) : null}

      {s.showPrintedOn ? (
        <div
          data-print-field="printedOn"
          style={{
            flex: 'none',
            marginTop: 'auto',
            height: `${courierLabelPrintedFooterMm(s)}mm`,
            paddingTop: `${COURIER_LABEL_PRINTED_FOOTER_GAP_MM}mm`,
            boxSizing: 'border-box',
            textAlign: 'right',
            fontSize: `${s.printedOnFontSizePt}pt`,
            fontWeight: Number(s.printedOnWeight),
            lineHeight: s.printedOnLineHeight,
            color: s.printedOnColor ?? s.textColor,
            whiteSpace: 'nowrap',
          }}
        >
          {s.printedLabel} {formatCourierLabelDate(printedAt ?? new Date())}
        </div>
      ) : null}
    </article>
  );
}

/**
 * Print CSS shared by the sheet, the standalone print route and the chunked
 * print document. Screen-only preview decoration is scoped to `@media screen`
 * and explicitly removed in `@media print`, so a preview can never change the
 * physical output. Chunk wrappers are `display: contents`, keeping every label
 * page a direct participant of the page-break rules.
 */
export const COURIER_LABEL_PRINT_CSS = `
  .courier-barcode-art svg { display: block; width: 100%; height: 100%; }
  .print-chunk { display: contents; }
  .print-chunk + .print-chunk > .courier-label-page:first-child { break-before: page; page-break-before: always; }
  @media print {
    .courier-label-page { margin: 0 !important; box-shadow: none !important; outline: none !important; }
    .courier-label-preview { display: block !important; padding: 0 !important; background: transparent !important; gap: 0 !important; }
  }
`;

/** Screen-only presentation of the preview container. Never affects print. */
const COURIER_LABEL_PREVIEW_CSS = `
  @media screen {
    .courier-label-preview {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 5mm;
      padding: 4mm;
    }
    .courier-label-preview .courier-label-page {
      box-shadow: 0 1px 5px rgba(15, 23, 42, 0.25);
      outline: 1px solid rgba(15, 23, 42, 0.18);
    }
  }
`;

/**
 * Every page of every prepared label, in the order the user selected them.
 *
 * `preview` renders screen-only separation between pages (gap, subtle border
 * and shadow) on a neutral background and emits NO `@page` rule — a preview
 * must never leak a physical page size into the application document. The
 * print document and the print route render the same sheet without `preview`,
 * where each article is one physical page.
 */
export function CourierLabelSheet({
  labels,
  settings,
  printedAt,
  preview = false,
}: {
  labels: readonly PreparedCourierLabel[];
  settings: CourierLabelSettings;
  /**
   * The actual print-generation date. Captured once per sheet so every page
   * of one print job shows the same printing date; previews pass their own.
   */
  printedAt?: Date;
  /** Screen-only presentation: separated pages, no `@page` rule emitted. */
  preview?: boolean;
}) {
  const generatedAt = React.useMemo(() => printedAt ?? new Date(), [printedAt]);
  const pages = labels.map((label) => (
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
  ));

  return (
    <PrintDocumentRoot
      document="courier-label"
      settings={settings}
      pageRule={!preview}
      extraCss={`${COURIER_LABEL_PRINT_CSS}${preview ? COURIER_LABEL_PREVIEW_CSS : ''}`}
    >
      {preview ? (
        <div className="courier-label-preview" data-testid="courier-label-preview">
          {pages}
        </div>
      ) : (
        pages
      )}
    </PrintDocumentRoot>
  );
}

/** Flat page elements for one print job — the exact markup the sheet renders. */
export function courierLabelPageElements(
  labels: readonly PreparedCourierLabel[],
  settings: CourierLabelSettings,
  printedAt: Date,
): React.ReactElement[] {
  const elements: React.ReactElement[] = [];
  for (const label of labels) {
    label.pages.forEach((page, index) => {
      elements.push(
        <CourierLabelPageArtifact
          key={`${label.id}-${index}`}
          label={label}
          settings={settings}
          page={page}
          index={index}
          pageCount={label.pages.length}
          printedAt={printedAt}
        />,
      );
    });
  }
  return elements;
}

/**
 * The print-document shell: one `@page` rule for the configured label size,
 * the shared break rules and the courier-label CSS. Page chunks are mounted
 * inside its `[data-print-document]` root by the chunked printer.
 */
export function CourierLabelPrintShell({ settings }: { settings: CourierLabelSettings }) {
  return (
    <PrintDocumentRoot document="courier-label" settings={settings} extraCss={COURIER_LABEL_PRINT_CSS}>
      {null}
    </PrintDocumentRoot>
  );
}

/**
 * Prints prepared labels through the ONE shared print-generation path used by
 * every workflow (single order, bulk, print-all, settings print-test): the
 * same page elements, the same shell CSS, one authoritative `@page` rule. The
 * document renders progressively in bounded chunks and the native dialog opens
 * only once every page is in the DOM and ready.
 */
export async function printCourierLabelJob(job: {
  labels: readonly PreparedCourierLabel[];
  settings: CourierLabelSettings;
  title: string;
  printedAt?: Date;
  onProgress?: (mountedPages: number, totalPages: number) => void;
}): Promise<void> {
  const printedAt = job.printedAt ?? new Date();
  await printDocumentChunked({
    title: job.title,
    pageCss: printPageCss('courier-label', job.settings),
    shell: <CourierLabelPrintShell settings={job.settings} />,
    pages: courierLabelPageElements(job.labels, job.settings, printedAt),
    onProgress: job.onProgress,
  });
}
