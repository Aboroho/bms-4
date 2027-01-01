import * as React from 'react';
import { formatMoney } from '@/lib/money';
import type { PriceTagDocumentSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import { labelSheetPageSize, mmToPx, paginateLabelSheet } from '@/features/pos/domain/print-documents';
import { PrintDocumentRoot } from './document-kit';
import { renderPriceTagBarcodeSvg } from './barcodes';

export type PriceTagLabelData = {
  /** Stable key for the print list row. */
  id: string;
  stockItemId?: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  barcode: string | null;
  price: string;
};

/** Every label the job prints, in print-list order (quantity expanded). */
export function expandPriceTagLabels(labels: readonly (PriceTagLabelData & { quantity: number })[]): PriceTagLabelData[] {
  const expanded: PriceTagLabelData[] = [];
  for (const label of labels) {
    const quantity = Math.max(1, Math.min(500, Math.floor(label.quantity)));
    for (let copy = 0; copy < quantity; copy += 1) {
      expanded.push({ ...label, id: `${label.id}#${copy}` });
    }
  }
  return expanded;
}

export function PriceTagLabelArtifact({
  label,
  settings: s,
  preview = false,
}: {
  label: PriceTagLabelData;
  settings: PriceTagDocumentSettings;
  preview?: boolean;
}) {
  const innerWidthMm = Math.max(4, s.labelWidthMm - s.marginXmm * 2);
  const barcodeWidthPx = mmToPx(innerWidthMm);
  const barcodeHeightPx = mmToPx(s.barcodeHeightMm);
  const artwork = s.showBarcode && label.barcode
    ? renderPriceTagBarcodeSvg(label.barcode, {
        widthPx: barcodeWidthPx,
        heightPx: barcodeHeightPx,
        showNumber: s.barcodeShowNumber,
        fontSizePx: mmToPx((s.barcodeNumberFontSizePt * 25.4) / 72),
      })
    : null;

  return (
    <div
      data-testid="price-tag-label"
      data-label-sku={label.sku}
      style={{
        width: `${s.labelWidthMm}mm`,
        height: `${s.labelHeightMm}mm`,
        padding: `${s.marginYmm}mm ${s.marginXmm}mm`,
        background: s.background,
        color: s.textColor,
        border: s.borderWidthMm > 0 ? `${s.borderWidthMm}mm solid ${s.borderColor}` : undefined,
        outline: preview && s.borderWidthMm === 0 ? '1px dashed #d4d4d8' : undefined,
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        alignItems: s.align === 'left' ? 'flex-start' : s.align === 'right' ? 'flex-end' : 'center',
        justifyContent: 'space-between',
        textAlign: s.align,
        fontFamily: printFontStack(s.fontFamily),
      }}
    >
      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '0.3mm', minHeight: 0 }}>
        {s.showProductName ? (
          <div
            data-print-field="productName"
            style={{ fontSize: `${s.productNameFontSizePt}pt`, lineHeight: 1.1, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {label.productTitle}
          </div>
        ) : null}
        {s.showSku ? (
          <div
            data-print-field="sku"
            style={{
              fontSize: `${s.skuFontSizePt}pt`,
              lineHeight: 1.1,
              fontWeight: Number(s.skuWeight),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              width: '100%',
            }}
          >
            {label.sku}
          </div>
        ) : null}
        {s.showVariant && label.variantLabel ? (
          <div
            data-print-field="variant"
            style={{ fontSize: `${s.variantFontSizePt}pt`, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', width: '100%' }}
          >
            {label.variantLabel}
          </div>
        ) : null}
      </div>

      {s.showPrice ? (
        <div
          data-print-field="price"
          style={{ width: '100%', fontSize: `${s.priceFontSizePt}pt`, lineHeight: 1.1, fontWeight: Number(s.priceWeight) }}
        >
          {s.pricePrefix ? `${s.pricePrefix} ` : ''}
          {formatMoney(label.price)}
        </div>
      ) : null}

      {s.showBarcode ? (
        <div data-print-field="barcode" style={{ width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'flex-end', overflow: 'hidden' }}>
          {artwork?.svg ? (
            <span
              style={{ display: 'block', width: '100%' }}
              dangerouslySetInnerHTML={{ __html: artwork.svg }}
            />
          ) : (
            <span data-testid="price-tag-barcode-error" style={{ fontSize: `${s.barcodeNumberFontSizePt}pt`, color: '#991b1b' }}>
              {artwork?.error ?? 'No barcode'}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Physical pages of labels: sheet grid or one-label-per-page roll. */
export function PriceTagSheetPages({
  labels,
  settings: s,
  preview = false,
}: {
  labels: readonly PriceTagLabelData[];
  settings: PriceTagDocumentSettings;
  preview?: boolean;
}) {
  const pages = paginateLabelSheet(labels, s);
  const page = labelSheetPageSize(s);
  const isRoll = s.layoutMode === 'roll';

  return (
    <PrintDocumentRoot
      document="price-tag"
      settings={s}
      extraCss={`
        @media print {
          .price-tag-page { box-shadow: none !important; margin: 0 !important; }
        }
      `}
    >
      {pages.map((labelsOnPage, pageIndex) => (
        <section
          key={pageIndex}
          className="print-page price-tag-page"
          data-testid="price-tag-page"
          data-page-index={pageIndex}
          style={{
            width: `${page.widthMm}mm`,
            minHeight: `${page.heightMm ?? 0}mm`,
            padding: isRoll ? 0 : `${s.sheetMarginYMm}mm ${s.sheetMarginXMm}mm`,
            background: s.background,
            margin: '0 auto 4mm',
            boxSizing: 'border-box',
            display: 'grid',
            gridTemplateColumns: `repeat(${isRoll ? 1 : Math.max(1, s.labelsPerRow)}, ${s.labelWidthMm}mm)`,
            gridAutoRows: `${s.labelHeightMm}mm`,
            gap: `${s.labelGapMm}mm`,
            alignContent: 'start',
            justifyContent: isRoll ? 'center' : 'start',
            boxShadow: preview ? '0 1px 4px rgba(15,23,42,0.18)' : undefined,
          }}
        >
          {labelsOnPage.map((label) => (
            <PriceTagLabelArtifact key={label.id} label={label} settings={s} preview={preview} />
          ))}
          {labelsOnPage.length === 0 ? (
            <p style={{ fontSize: '9pt', color: '#6b7280' }}>No labels selected.</p>
          ) : null}
        </section>
      ))}
    </PrintDocumentRoot>
  );
}
