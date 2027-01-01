import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import { DEFAULT_PRINTING_SETTINGS, type RackLabelDocumentSettings, type VariantLabelDocumentSettings } from '@/features/pos/shared';
import { TextRowLabelArtifact, TextRowSheetPages } from '@/features/pos/ui/components/print-documents/text-rows-document';

const rackSettings: RackLabelDocumentSettings = { ...DEFAULT_PRINTING_SETTINGS.rackLabel, labelWidthMm: 50, labelHeightMm: 25 };
const variantSettings: VariantLabelDocumentSettings = {
  ...DEFAULT_PRINTING_SETTINGS.variantLabel,
  labelWidthMm: 50,
  labelHeightMm: 30,
  row1: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row1, align: 'left', textColor: '#112233', textTransform: 'uppercase' },
  row2: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row2, align: 'center', weight: '800', fontSizePt: 14 },
};

describe('TextRowLabelArtifact', () => {
  it('renders a rack label as exactly one row, centered horizontally and vertically', () => {
    const { getByTestId } = render(
      <TextRowLabelArtifact label={{ id: 'rack-1', rows: ['RACK-12'] }} settings={rackSettings} rowFormats={[rackSettings.row]} preview />,
    );
    const label = getByTestId('text-row-label');
    expect(label.style.width).toBe('50mm');
    expect(label.style.height).toBe('25mm');
    expect(label.style.justifyContent).toBe('center');
    // Exactly one text row and nothing else — no headings, store, or barcode.
    expect(label.querySelectorAll('[data-print-field="text-row"]')).toHaveLength(1);
    const row = label.querySelector('[data-print-field="text-row"]') as HTMLElement;
    expect(row.textContent).toBe('RACK-12');
    expect(row.style.textAlign).toBe('center');
    expect(row.style.color).toBe('rgb(0, 0, 0)');
  });

  it('renders two rows with fully independent formatting', () => {
    const { getByTestId } = render(
      <TextRowLabelArtifact label={{ id: 'v1', rows: ['TS-02 Black', 'Black'] }} settings={variantSettings} rowFormats={[variantSettings.row1, variantSettings.row2]} preview />,
    );
    const rows = Array.from(getByTestId('text-row-label').querySelectorAll('[data-print-field="text-row"]')) as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toBe('TS-02 Black');
    expect(rows[0].style.textAlign).toBe('left');
    expect(rows[0].style.color).toBe('rgb(17, 34, 51)');
    expect(rows[0].style.textTransform).toBe('uppercase');
    expect(rows[0].style.fontWeight).toBe(String(Number(variantSettings.row1.weight)));
    expect(rows[1].textContent).toBe('Black');
    expect(rows[1].style.textAlign).toBe('center');
    expect(rows[1].style.color).toBe('rgb(0, 0, 0)');
    expect(rows[1].style.fontWeight).toBe('800');
    expect(rows[1].style.fontSize).toBe('14pt');
  });

  it('renders three rows with per-row spacing in millimetres and collapses omitted rows', () => {
    const withRow3: VariantLabelDocumentSettings = {
      ...variantSettings,
      row3: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row2, align: 'right', fontSizePt: 10 },
      rowSpacing12Mm: 1.5,
      rowSpacing23Mm: 3,
    };
    const { getByTestId } = render(
      <TextRowLabelArtifact
        label={{ id: 'v3', rows: ['TS-02 Black', 'Black', 'M'], gapsBefore: [0, 1.5, 3] }}
        settings={withRow3}
        rowFormats={[withRow3.row1, withRow3.row2, withRow3.row3]}
        preview
      />,
    );
    const rows = Array.from(getByTestId('text-row-label').querySelectorAll('[data-print-field="text-row"]')) as HTMLElement[];
    expect(rows).toHaveLength(3);
    expect(rows[0].style.marginTop).toBe('');
    expect(rows[1].style.marginTop).toBe('1.5mm');
    expect(rows[2].style.marginTop).toBe('3mm');
    expect(rows[2].style.textAlign).toBe('right');
  });

  it('omitted optional rows reserve no space: the third row follows the first with the row-1 spacing', () => {
    const { getByTestId } = render(
      // Row 2 omitted → rows contain only [row1, row3]; row 3 rides the 1→2 gap.
      <TextRowLabelArtifact
        label={{ id: 'v2', rows: ['TS-02 Black', 'M'], gapsBefore: [0, 1.5] }}
        settings={variantSettings}
        rowFormats={[variantSettings.row1, variantSettings.row2, variantSettings.row2]}
        preview
      />,
    );
    const rows = Array.from(getByTestId('text-row-label').querySelectorAll('[data-print-field="text-row"]')) as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[1].style.marginTop).toBe('1.5mm');
  });

  it('keeps preview and print output identical apart from the preview outline', () => {
    const previewRender = render(
      <TextRowLabelArtifact label={{ id: 'a', rows: ['RACK-3'] }} settings={rackSettings} rowFormats={[rackSettings.row]} preview />,
    );
    const preview = previewRender.container.querySelector('[data-testid="text-row-label"]') as HTMLElement;
    const printRender = render(
      <TextRowLabelArtifact label={{ id: 'a', rows: ['RACK-3'] }} settings={rackSettings} rowFormats={[rackSettings.row]} />,
    );
    const print = printRender.container.querySelector('[data-testid="text-row-label"]') as HTMLElement;
    // The only difference is the dashed guide outline drawn on screen.
    expect(preview.style.outline).toBeTruthy();
    expect(print.style.outline).toBeFalsy();
    for (const property of ['width', 'height', 'padding', 'background', 'color', 'border', 'boxSizing', 'display', 'flexDirection', 'justifyContent'] as const) {
      expect(preview.style[property]).toBe(print.style[property]);
    }
    previewRender.unmount();
    printRender.unmount();
  });
});

describe('TextRowSheetPages', () => {
  it('paginates labels into sheet pages with the shared engine', () => {
    const labels = Array.from({ length: 5 }, (_, index) => ({ id: `r${index}`, rows: [`RACK-${index + 1}`] }));
    const { getAllByTestId } = render(
      <TextRowSheetPages document="rack-label" labels={labels} settings={rackSettings} rowFormats={[rackSettings.row]} preview />,
    );
    // 3 labels per row × 8 per column → 24 per page → all 5 on one page.
    const pages = getAllByTestId('text-row-page');
    expect(pages).toHaveLength(1);
    expect(pages[0].querySelectorAll('[data-testid="text-row-label"]')).toHaveLength(5);
    expect(pages[0].style.width).toBe('210mm');
  });

  it('keeps a page per roll label', () => {
    const settings = { ...rackSettings, layoutMode: 'roll' as const };
    const { getAllByTestId } = render(
      <TextRowSheetPages document="variant-label" labels={[{ id: 'a', rows: ['TS-02', 'Black'] }, { id: 'b', rows: ['TS-03', 'Blue'] }]} settings={settings} rowFormats={[settings.row, settings.row]} preview />,
    );
    expect(getAllByTestId('text-row-page')).toHaveLength(2);
  });
});
