import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRINTING_SETTINGS,
  PRINT_DOCUMENTS,
  PRINT_SETTINGS_KEYS,
  defaultPrintDocumentSettings,
  parsePrintDocumentSettings,
  printDocumentSchemas,
  savePrintDocumentSettingsSchema,
  type PrintTextRowSettings,
} from '@/features/pos/shared';
import { pageSizeCaption, printPageCss } from '@/features/pos/domain/print-documents';
import { expandTextRowLabels, TextRowLabelData } from '@/features/pos/ui/components/print-documents/text-rows-document';
import {
  addVariantToSelection,
  buildVariantLabelPrintList,
  buildVariantLabelRows,
  collectVariantLabelProblems,
  staleVariantLabelAttributeIds,
  variantAttributeValue,
  variantLabelRow1,
  type VariantLabelVariant,
} from '@/features/pos/domain/variant-labels';
import {
  MAX_RACK_LABEL_SELECTION,
  mergeSelectedRacks,
  rackLabelContent,
  removeSelectedRacks,
  sortSelectedRacks,
} from '@/features/inventory/domain/rack-labels';

describe('generic text-row formatting settings', () => {
  it('registers the two text-row documents with distinct settings keys', () => {
    expect(PRINT_DOCUMENTS).toContain('rack-label');
    expect(PRINT_DOCUMENTS).toContain('variant-label');
    expect(PRINT_SETTINGS_KEYS['rack-label']).toBe('rackLabel');
    expect(PRINT_SETTINGS_KEYS['variant-label']).toBe('variantLabel');
    const keys = PRINT_DOCUMENTS.map((id) => PRINT_SETTINGS_KEYS[id]);
    expect(new Set(keys).size).toBe(PRINT_DOCUMENTS.length);
  });

  it('gives both documents defaults with independent rows', () => {
    const rack = defaultPrintDocumentSettings('rack-label');
    const variant = defaultPrintDocumentSettings('variant-label');

    // Rack label: exactly one row; variant label: exactly two rows.
    expect(rack.row).toMatchObject({ fontSizePt: 10, weight: '700', align: 'center', textColor: null });
    expect(variant.row1).toMatchObject({ fontSizePt: 7, weight: '700' });
    expect(variant.row2).toMatchObject({ fontSizePt: 12, weight: '400' });
    expect(rack).not.toHaveProperty('row1');
    expect(variant).not.toHaveProperty('row');

    // The same sheet geometry defaults as every label sheet.
    expect(rack).toMatchObject({ labelWidthMm: 50, labelHeightMm: 25, layoutMode: 'sheet', labelsPerRow: 3, labelsPerColumn: 8 });
  });

  it('fills partial and missing values with defaults, per row', () => {
    const variant = parsePrintDocumentSettings('variant-label', { row1: { fontSizePt: 9 } });
    expect(variant.row1.fontSizePt).toBe(9);
    expect(variant.row1.weight).toBe('700');
    expect(variant.row2).toMatchObject({ fontSizePt: 12 });
    expect(parsePrintDocumentSettings('rack-label', undefined)).toMatchObject({ row: { fontSizePt: 10 } });
    // A stored configuration that predates the text-row documents starts from defaults.
    expect(parsePrintDocumentSettings('variant-label', undefined)).toEqual(defaultPrintDocumentSettings('variant-label'));
  });

  it('keeps settings saved before row 3 and row spacing existed readable (backward compatible)', () => {
    // Simulate a pre-three-row stored document: rows 1/2 customized, no row3,
    // no spacing keys anywhere.
    const legacy = {
      ...defaultPrintDocumentSettings('variant-label'),
      row1: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row1, fontSizePt: 8 },
      row2: { ...DEFAULT_PRINTING_SETTINGS.variantLabel.row2, weight: '800' as const },
    };
    const { row3, rowSpacing12Mm, rowSpacing23Mm, ...withoutNewKeys } = legacy;
    void row3;
    void rowSpacing12Mm;
    void rowSpacing23Mm;
    const parsed = parsePrintDocumentSettings('variant-label', withoutNewKeys);
    expect(parsed.row1.fontSizePt).toBe(8);
    expect(parsed.row2.weight).toBe('800');
    // The new keys arrive with safe defaults, never an error.
    expect(parsed.row3).toEqual(DEFAULT_PRINTING_SETTINGS.variantLabel.row3);
    expect(parsed.rowSpacing12Mm).toBe(0);
    expect(parsed.rowSpacing23Mm).toBe(0);
  });

  it('validates row fields without knowing anything about content', () => {
    const parsed = printDocumentSchemas['rack-label'].safeParse({ row: { fontSizePt: 40, textColor: 'nope', letterSpacingEm: 5, textTransform: 'shout' } });
    expect(parsed.success).toBe(false);
    const paths = parsed.error!.issues.map((issue) => issue.path.map(String).join('.'));
    expect(paths).toContain('row.fontSizePt');
    expect(paths).toContain('row.textColor');
    expect(paths).toContain('row.letterSpacingEm');
    expect(paths).toContain('row.textTransform');
  });

  it('keeps a row colour override nullable so rows inherit the label colour', () => {
    const parsed = printDocumentSchemas['variant-label'].parse({ row1: { textColor: '#112233' } });
    expect(parsed.row1.textColor).toBe('#112233');
    expect(parsed.row2.textColor).toBeNull();
  });

  it('rejects sheet layouts whose labels cannot fit', () => {
    const parsed = printDocumentSchemas['rack-label'].safeParse({ labelsPerRow: 10, labelsPerColumn: 50 });
    expect(parsed.success).toBe(false);
  });

  it('emits the same @page rules and captions as every label sheet', () => {
    const rack = defaultPrintDocumentSettings('rack-label');
    expect(printPageCss('rack-label', rack)).toBe(`@page { size: 210mm 297mm; margin: 0; }`);
    expect(printPageCss('variant-label', { ...defaultPrintDocumentSettings('variant-label'), pageOrientation: 'landscape' })).toBe(
      `@page { size: 297mm 210mm; margin: 0; }`,
    );
    expect(pageSizeCaption('rack-label', { ...rack, layoutMode: 'roll' })).toBe('50 × 25 mm');
  });

  it('accepts both documents in the save schema', () => {
    expect(savePrintDocumentSettingsSchema.safeParse({ document: 'rack-label', settings: DEFAULT_PRINTING_SETTINGS.rackLabel }).success).toBe(true);
    expect(savePrintDocumentSettingsSchema.safeParse({ document: 'variant-label', settings: DEFAULT_PRINTING_SETTINGS.variantLabel }).success).toBe(true);
  });
});

describe('rack label content', () => {
  it('prints exactly R- plus the actual rack number', () => {
    expect(rackLabelContent(7)).toBe('R-7');
    expect(rackLabelContent(0)).toBe('R-0');
    expect(rackLabelContent(1234)).toBe('R-1234');
  });

  it('selects across the whole matching set without duplicates', () => {
    const firstPage = [{ id: 'r1', number: 1 }, { id: 'r2', number: 2 }];
    const secondPage = [{ id: 'r2', number: 2 }, { id: 'r3', number: 3 }];
    const merged = mergeSelectedRacks(mergeSelectedRacks([], firstPage), secondPage);
    expect(merged.map((entry) => entry.id)).toEqual(['r1', 'r2', 'r3']);
  });

  it('removes and clears selections deterministically', () => {
    const selected = [{ id: 'r1', number: 3 }, { id: 'r2', number: 1 }];
    expect(removeSelectedRacks(selected, ['r1']).map((entry) => entry.id)).toEqual(['r2']);
    expect(removeSelectedRacks(selected, ['missing'])).toHaveLength(2);
  });

  it('prints each selected rack exactly once in number order', () => {
    const selected = [{ id: 'b', number: 22 }, { id: 'a', number: 5 }, { id: 'c', number: 5 }];
    const sorted = sortSelectedRacks(selected);
    expect(sorted.map((entry) => entry.id)).toEqual(['a', 'c', 'b']);
    expect(sortSelectedRacks(selected)).toHaveLength(3);
  });

  it('caps a server-side select-all payload', () => {
    expect(MAX_RACK_LABEL_SELECTION).toBeGreaterThan(0);
  });
});

describe('variant label content', () => {
  const attributes = {
    color: 'attr-color',
    size: 'attr-size',
    material: 'attr-material',
  };
  const variant = (overrides: Partial<VariantLabelVariant> = {}): VariantLabelVariant => ({
    stockItemId: 'stock-1',
    productTitle: 'T-Shirt',
    baseSku: 'TS-02',
    variantSku: 'TS-02-RED-M',
    attributeValues: [
      { attributeId: attributes.color, attributeName: 'Colour', value: 'Red' },
      { attributeId: attributes.size, attributeName: 'Size', value: 'M' },
    ],
    ...overrides,
  });

  it('uses the base SKU alone when no extra attributes are configured', () => {
    expect(variantLabelRow1('TS-02', [])).toBe('TS-02');
    expect(buildVariantLabelRows(variant(), [], attributes.color, null)).toEqual({ row1: 'TS-02', row2: 'Red', row3: null });
  });

  it('joins ordered attribute values with single spaces', () => {
    expect(variantLabelRow1('TS-02', ['Red', 'M'])).toBe('TS-02 Red M');
    // Order follows the configuration, not the variant's stored order.
    expect(buildVariantLabelRows(variant(), [attributes.size, attributes.color], attributes.color, null)).toEqual({
      row1: 'TS-02 M Red',
      row2: 'Red',
      row3: null,
    });
  });

  it('allows the same attribute in both rows and keeps the rows independent', () => {
    const rows = buildVariantLabelRows(variant(), [attributes.color], attributes.size, null);
    expect(rows).toEqual({ row1: 'TS-02 Red', row2: 'M', row3: null });
    expect(variantAttributeValue(variant(), attributes.material)).toBeNull();
  });

  it('blocks printing and names the variant when a value is missing', () => {
    const noMaterial = variant();
    const problems = collectVariantLabelProblems(
      [noMaterial],
      [attributes.color, attributes.material],
      attributes.size,
      null,
      new Map([[attributes.material, 'Material']]),
    );
    expect(problems).toEqual(['T-Shirt (TS-02-RED-M): no Material value.']);
  });

  it('names the Row 2 attribute too, and stays silent when everything is present', () => {
    const problems = collectVariantLabelProblems([variant()], [attributes.color], attributes.material, null, new Map([[attributes.material, 'Material']]));
    expect(problems).toEqual(['T-Shirt (TS-02-RED-M): no Material value.']);
    expect(collectVariantLabelProblems([variant()], [attributes.color, attributes.size], attributes.size, null, attributeNames(attributes))).toEqual([]);
  });

  it('treats the optional rows independently: either, both, or neither may be configured', () => {
    // Neither row configured: just Row 1, no gaps.
    const onlyRow1 = buildVariantLabelPrintList([{ ...variant(), stockItemId: 's0', quantity: 1 }], [attributes.color], null, null);
    expect(onlyRow1[0].rows).toEqual(['TS-02 Red']);
    expect(onlyRow1[0].gapsBefore).toEqual([0]);
    // Row 3 configured while Row 2 is not: row 3 follows row 1 with the row-1→row-2 spacing.
    const row3Only = buildVariantLabelPrintList([{ ...variant(), stockItemId: 's1', quantity: 1 }], [attributes.color], null, attributes.size, { row12Mm: 1.5, row23Mm: 3 });
    expect(row3Only[0].rows).toEqual(['TS-02 Red', 'M']);
    expect(row3Only[0].gapsBefore).toEqual([0, 1.5]);
    // Row 2 configured while Row 3 is not: no trailing gap after row 2.
    const row2Only = buildVariantLabelPrintList([{ ...variant(), stockItemId: 's2', quantity: 1 }], [attributes.color], attributes.size, null, { row12Mm: 1.5, row23Mm: 3 });
    expect(row2Only[0].rows).toEqual(['TS-02 Red', 'M']);
    expect(row2Only[0].gapsBefore).toEqual([0, 1.5]);
    // Both configured: each gap applies to its own position.
    const both = buildVariantLabelPrintList([{ ...variant(), stockItemId: 's3', quantity: 1 }], [attributes.color], attributes.color, attributes.size, { row12Mm: 1.5, row23Mm: 3 });
    expect(both[0].rows).toEqual(['TS-02 Red', 'Red', 'M']);
    expect(both[0].gapsBefore).toEqual([0, 1.5, 3]);
  });

  it('treats configuration that outlives a deleted attribute as stale', () => {
    expect(staleVariantLabelAttributeIds([attributes.color, attributes.material], [attributes.color, attributes.size])).toEqual([attributes.material]);
    expect(staleVariantLabelAttributeIds([attributes.color], [attributes.color, attributes.size])).toEqual([]);
  });

  it('builds the exact print list with quantities', () => {
    const list = buildVariantLabelPrintList([variant({ stockItemId: 's1' }), variant({ stockItemId: 's1' })].map((entry, index) => ({ ...entry, quantity: index + 1 })), [attributes.size], attributes.color, null);
    // Same stockItemId twice would be a client-side duplication bug; here both print.
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({ id: 's1', rows: ['TS-02 M', 'Red'], gapsBefore: [0, 0], quantity: 1 });
    expect(list[1]).toEqual({ id: 's1', rows: ['TS-02 M', 'Red'], gapsBefore: [0, 0], quantity: 2 });
  });

  it('prevents duplicate variants in the selection', () => {
    const first = { ...variant(), quantity: 3 };
    const again = { ...variant(), quantity: 9 };
    const selection = addVariantToSelection([first], again);
    expect(selection).toHaveLength(1);
    expect(selection[0].quantity).toBe(3);
    const other = variant({ stockItemId: 'stock-2', variantSku: 'TS-02-BLU-L' });
    expect(addVariantToSelection([first], other)).toHaveLength(2);
  });
});

describe('text-row label expansion', () => {
  const label = (id: string, rows: string[]): TextRowLabelData & { quantity: number } => ({ id, rows, quantity: 1 });

  it('expands quantities into individual labels with stable ids', () => {
    const expanded = expandTextRowLabels([label('a', ['RACK-1']), { ...label('b', ['TS-02', 'Red']), quantity: 3 }]);
    expect(expanded.map((entry) => entry.id)).toEqual(['a#0', 'b#0', 'b#1', 'b#2']);
    expect(expanded[1].rows).toEqual(['TS-02', 'Red']);
  });

  it('clamps quantities to the 1–500 range', () => {
    expect(expandTextRowLabels([{ ...label('a', ['x']), quantity: 0 }])).toHaveLength(1);
    expect(expandTextRowLabels([{ ...label('a', ['x']), quantity: 501 }])).toHaveLength(500);
    expect(expandTextRowLabels([{ ...label('a', ['x']), quantity: 2.9 }])).toHaveLength(2);
  });
});

function attributeNames(map: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(map).map(([name, id]) => [id, name]));
}

describe('row formats reach the label renderer in print order', () => {
  it('keeps rack rows and variant rows structurally distinct', () => {
    const row: PrintTextRowSettings = DEFAULT_PRINTING_SETTINGS.rackLabel.row;
    expect(DEFAULT_PRINTING_SETTINGS.variantLabel.row1).not.toEqual(DEFAULT_PRINTING_SETTINGS.variantLabel.row2);
    expect(row.textColor).toBeNull();
  });
});
