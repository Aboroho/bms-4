import * as React from 'react';

import type {
  PrintTextRowSettings,
  RackLabelDocumentSettings,
  VariantLabelDocumentSettings,
} from '@/features/pos/schemas/printing-settings.schema';
import { printFontStack } from '@/features/pos/schemas/printing-settings.schema';
import { labelSheetPageSize, paginateLabelSheet } from '@/features/pos/domain/print-documents';
import { PrintDocumentRoot } from './document-kit';

/**
 * Generic formatted-text-row labels.
 *
 * A label is nothing but one or more text rows, each formatted by its own
 * `PrintTextRowSettings` from the printing settings. The page that prints
 * decides what every row says; this component decides how the rows look, so
 * the preview and the print engine always render identical output. No row
 * format knows anything about racks, SKUs or attributes.
 */

/** One label's content: the rows of text the printing page composed. */
export type TextRowLabelData = {
  /** Stable key for the print list row. */
  id: string;
  rows: string[];
  /**
   * Millimetres of vertical space above each row (index-aligned, first entry
   * unused). Omitted or missing entries mean no extra space. Composed by the
   * printing page together with the rows, so omitted optional rows leave no
   * gap behind.
   */
  gapsBefore?: number[];
};

/** Expands per-item quantities into individual labels (clamped to 1–500). */
export function expandTextRowLabels(labels: readonly (TextRowLabelData & { quantity: number })[]): TextRowLabelData[] {
  const expanded: TextRowLabelData[] = [];
  for (const label of labels) {
    const quantity = Math.max(1, Math.min(500, Math.floor(label.quantity)));
    for (let copy = 0; copy < quantity; copy += 1) {
      expanded.push({ ...label, id: `${label.id}#${copy}` });
    }
  }
  return expanded;
}

/** Label-level fields both label documents declare (same names, same engine). */
type TextRowLabelSettings = RackLabelDocumentSettings | VariantLabelDocumentSettings;

/** One formatted row of text. `textColor: null` inherits the label colour. */
function PrintTextRow({ text, format, fallbackColor, gapBeforeMm = 0 }: { text: string; format: PrintTextRowSettings; fallbackColor: string; gapBeforeMm?: number }) {
  return (
    <div
      data-print-field="text-row"
      style={{
        width: '100%',
        marginTop: gapBeforeMm > 0 ? `${gapBeforeMm}mm` : undefined,
        fontFamily: printFontStack(format.fontFamily),
        fontSize: `${format.fontSizePt}pt`,
        fontWeight: Number(format.weight),
        fontStyle: format.style,
        color: format.textColor ?? fallbackColor,
        textAlign: format.align,
        letterSpacing: `${format.letterSpacingEm}em`,
        textTransform: format.textTransform,
        lineHeight: 1.15,
        overflow: 'hidden',
      }}
    >
      {text}
    </div>
  );
}

/** A single mm-sized label whose rows are centered as a block (h + v). */
export function TextRowLabelArtifact({
  label,
  settings: s,
  rowFormats,
  preview = false,
}: {
  label: TextRowLabelData;
  settings: TextRowLabelSettings;
  rowFormats: readonly PrintTextRowSettings[];
  preview?: boolean;
}) {
  return (
    <div
      data-testid="text-row-label"
      data-label-id={label.id}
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
        alignItems: 'stretch',
        justifyContent: 'center',
      }}
    >
      {label.rows.map((text, index) => (
        <PrintTextRow
          key={index}
          text={text}
          format={rowFormats[index] ?? rowFormats[rowFormats.length - 1]}
          fallbackColor={s.textColor}
          gapBeforeMm={label.gapsBefore?.[index] ?? 0}
        />
      ))}
    </div>
  );
}

/** Physical pages of text-row labels: sheet grid or one-label-per-page roll. */
export function TextRowSheetPages({
  document,
  labels,
  settings,
  rowFormats,
  preview = false,
}: {
  document: 'rack-label' | 'variant-label';
  labels: readonly TextRowLabelData[];
  settings: TextRowLabelSettings;
  rowFormats: readonly PrintTextRowSettings[];
  preview?: boolean;
}) {
  const pages = paginateLabelSheet(labels, settings);
  const page = labelSheetPageSize(settings);
  const isRoll = settings.layoutMode === 'roll';

  return (
    <PrintDocumentRoot
      document={document}
      settings={settings}
      extraCss={`
        @media print {
          .text-row-page { box-shadow: none !important; margin: 0 !important; }
        }
      `}
    >
      {pages.map((labelsOnPage, pageIndex) => (
        <section
          key={pageIndex}
          className="print-page text-row-page"
          data-testid="text-row-page"
          data-page-index={pageIndex}
          style={{
            width: `${page.widthMm}mm`,
            minHeight: `${page.heightMm ?? 0}mm`,
            padding: isRoll ? 0 : `${settings.sheetMarginYMm}mm ${settings.sheetMarginXMm}mm`,
            background: settings.background,
            margin: '0 auto 4mm',
            boxSizing: 'border-box',
            display: 'grid',
            gridTemplateColumns: `repeat(${isRoll ? 1 : Math.max(1, settings.labelsPerRow)}, ${settings.labelWidthMm}mm)`,
            gridAutoRows: `${settings.labelHeightMm}mm`,
            gap: `${settings.labelGapMm}mm`,
            alignContent: 'start',
            justifyContent: isRoll ? 'center' : 'start',
            boxShadow: preview ? '0 1px 4px rgba(15,23,42,0.18)' : undefined,
          }}
        >
          {labelsOnPage.map((label) => (
            <TextRowLabelArtifact key={label.id} label={label} settings={settings} rowFormats={rowFormats} preview={preview} />
          ))}
          {labelsOnPage.length === 0 ? (
            <p style={{ fontSize: '9pt', color: '#6b7280' }}>No labels selected.</p>
          ) : null}
        </section>
      ))}
    </PrintDocumentRoot>
  );
}

