'use client';

import type { PrintTextRowSettings, RackLabelDocumentSettings, VariantLabelDocumentSettings } from '@/features/pos/schemas/printing-settings.schema';
import {
  ALIGN_OPTIONS,
  ColorControl,
  FONT_OPTIONS,
  NumberControl,
  SelectControl,
  SettingsGroupItem,
  SettingsGroups,
  WEIGHT_OPTIONS,
} from './controls';

/**
 * Settings controls for the text-row label documents (rack label, variant
 * label). Every control below is pure typography or sheet geometry — none of
 * them knows what the printed text means. The pages that print compose the
 * row contents; these panels only decide how each row looks, which is why ONE
 * control set serves every text-row document and every row in it.
 */

const STYLE_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'italic', label: 'Italic' },
] as const;

const TRANSFORM_OPTIONS = [
  { value: 'none', label: 'As typed' },
  { value: 'uppercase', label: 'UPPERCASE' },
  { value: 'lowercase', label: 'lowercase' },
  { value: 'capitalize', label: 'Capitalize' },
] as const;

/** All formatting controls for ONE text row. Row identity comes from `rowLabel`. */
export function TextRowFormatControls({
  prefix,
  value,
  onChange,
}: {
  /** Unique id prefix so every row's inputs stay distinct in the DOM. */
  prefix: string;
  value: PrintTextRowSettings;
  onChange: (patch: Partial<PrintTextRowSettings>) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <SelectControl id={`${prefix}-font-family`} label="Font" value={value.fontFamily} onChange={(v) => onChange({ fontFamily: v })} options={FONT_OPTIONS} />
      <NumberControl id={`${prefix}-font-size`} label="Font size" value={value.fontSizePt} onChange={(v) => onChange({ fontSizePt: v })} min={4} max={36} step={0.5} suffix="pt" />
      <SelectControl id={`${prefix}-weight`} label="Weight" value={value.weight} onChange={(v) => onChange({ weight: v })} options={WEIGHT_OPTIONS} />
      <SelectControl id={`${prefix}-style`} label="Style" value={value.style} onChange={(v) => onChange({ style: v })} options={STYLE_OPTIONS} />
      <SelectControl id={`${prefix}-align`} label="Alignment" value={value.align} onChange={(v) => onChange({ align: v })} options={ALIGN_OPTIONS} />
      <ColorControl id={`${prefix}-text-color`} label="Text colour" value={value.textColor ?? '#000000'} onChange={(v) => onChange({ textColor: v })} />
      <NumberControl id={`${prefix}-letter-spacing`} label="Letter spacing" value={value.letterSpacingEm} onChange={(v) => onChange({ letterSpacingEm: v })} min={0} max={0.5} step={0.02} suffix="em" />
      <SelectControl id={`${prefix}-transform`} label="Letter case" value={value.textTransform} onChange={(v) => onChange({ textTransform: v })} options={TRANSFORM_OPTIONS} />
    </div>
  );
}

/** Physical label dimensions and colours, shared by every sheet/roll label document. */
export function LabelSheetControls({
  prefix,
  value,
  onChange,
}: {
  prefix: string;
  value: RackLabelDocumentSettings | VariantLabelDocumentSettings;
  onChange: (patch: Partial<RackLabelDocumentSettings & VariantLabelDocumentSettings>) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <NumberControl id={`${prefix}-label-width`} label="Label width" value={value.labelWidthMm} onChange={(v) => onChange({ labelWidthMm: v })} min={20} max={200} step={0.5} suffix="mm" />
      <NumberControl id={`${prefix}-label-height`} label="Label height" value={value.labelHeightMm} onChange={(v) => onChange({ labelHeightMm: v })} min={10} max={150} step={0.5} suffix="mm" />
      <NumberControl id={`${prefix}-margin-x`} label="Side margin" value={value.marginXmm} onChange={(v) => onChange({ marginXmm: v })} min={0} max={20} step={0.5} suffix="mm" />
      <NumberControl id={`${prefix}-margin-y`} label="Top/bottom margin" value={value.marginYmm} onChange={(v) => onChange({ marginYmm: v })} min={0} max={20} step={0.5} suffix="mm" />
      <NumberControl id={`${prefix}-border-width`} label="Border thickness" value={value.borderWidthMm} onChange={(v) => onChange({ borderWidthMm: v })} min={0} max={2} step={0.1} suffix="mm" />
      <ColorControl id={`${prefix}-border-color`} label="Border colour" value={value.borderColor} onChange={(v) => onChange({ borderColor: v })} />
      <ColorControl id={`${prefix}-text-color`} label="Text colour" value={value.textColor} onChange={(v) => onChange({ textColor: v })} />
      <ColorControl id={`${prefix}-background`} label="Background" value={value.background} onChange={(v) => onChange({ background: v })} />
    </div>
  );
}

/** Sheet / roll page layout, shared by every sheet/roll label document. */
export function LabelSheetLayoutControls({
  prefix,
  value,
  onChange,
}: {
  prefix: string;
  value: RackLabelDocumentSettings | VariantLabelDocumentSettings;
  onChange: (patch: Partial<RackLabelDocumentSettings & VariantLabelDocumentSettings>) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <SelectControl
        id={`${prefix}-layout-mode`}
        label="Layout mode"
        value={value.layoutMode}
        onChange={(v) => onChange({ layoutMode: v })}
        options={[{ value: 'sheet', label: 'Sheet (rows × columns)' }, { value: 'roll', label: 'Roll (one label per page)' }]}
      />
      <SelectControl
        id={`${prefix}-page-orientation`}
        label="Page orientation"
        value={value.pageOrientation}
        onChange={(v) => onChange({ pageOrientation: v })}
        options={[{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]}
      />
      <NumberControl id={`${prefix}-page-width`} label="Page width" value={value.pageWidthMm} onChange={(v) => onChange({ pageWidthMm: v })} min={20} max={500} step={1} suffix="mm" description="Portrait sheet; landscape swaps the sides." />
      <NumberControl id={`${prefix}-page-height`} label="Page height" value={value.pageHeightMm} onChange={(v) => onChange({ pageHeightMm: v })} min={20} max={500} step={1} suffix="mm" />
      <NumberControl id={`${prefix}-labels-per-row`} label="Labels per row" value={value.labelsPerRow} onChange={(v) => onChange({ labelsPerRow: Math.max(1, Math.round(v)) })} min={1} max={20} step={1} />
      <NumberControl id={`${prefix}-labels-per-column`} label="Labels per column" value={value.labelsPerColumn} onChange={(v) => onChange({ labelsPerColumn: Math.max(1, Math.round(v)) })} min={1} max={50} step={1} />
      <NumberControl id={`${prefix}-label-gap`} label="Gap between labels" value={value.labelGapMm} onChange={(v) => onChange({ labelGapMm: v })} min={0} max={30} step={0.5} suffix="mm" />
      <NumberControl id={`${prefix}-sheet-margin-x`} label="Sheet side margin" value={value.sheetMarginXMm} onChange={(v) => onChange({ sheetMarginXMm: v })} min={0} max={40} step={1} suffix="mm" />
      <NumberControl id={`${prefix}-sheet-margin-y`} label="Sheet top/bottom margin" value={value.sheetMarginYMm} onChange={(v) => onChange({ sheetMarginYMm: v })} min={0} max={40} step={1} suffix="mm" />
    </div>
  );
}

/** Rack label configuration: label + one centered text row + sheet layout. */
export function RackLabelPanel({
  settings: s,
  onChange,
}: {
  settings: RackLabelDocumentSettings;
  onChange: (patch: Partial<RackLabelDocumentSettings>) => void;
}) {
  return (
    <SettingsGroups defaultValue={['row']}>
      <SettingsGroupItem value="label" title="Label size and margins" description="Physical label dimensions in millimetres, measured edge to edge.">
        <LabelSheetControls prefix="rack-label" value={s} onChange={onChange} />
      </SettingsGroupItem>

      <SettingsGroupItem value="row" title="Row 1 text" description="The label's single text row and how it is formatted.">
        <TextRowFormatControls prefix="rack-label-row" value={s.row} onChange={(patch) => onChange({ row: { ...s.row, ...patch } })} />
      </SettingsGroupItem>

      <SettingsGroupItem value="layout" title="Sheet or roll layout" description="Orientation rotates the sheet; labels per row and column decide where page breaks fall.">
        <LabelSheetLayoutControls prefix="rack-label" value={s} onChange={onChange} />
      </SettingsGroupItem>
    </SettingsGroups>
  );
}

/** Variant label configuration: label + three independently formatted rows + spacing + sheet layout. */
export function VariantLabelPanel({
  settings: s,
  onChange,
}: {
  settings: VariantLabelDocumentSettings;
  onChange: (patch: Partial<VariantLabelDocumentSettings>) => void;
}) {
  return (
    <SettingsGroups defaultValue={['rows']}>
      <SettingsGroupItem value="label" title="Label size and margins" description="Physical label dimensions in millimetres, measured edge to edge.">
        <LabelSheetControls prefix="variant-label" value={s} onChange={onChange} />
      </SettingsGroupItem>

      <SettingsGroupItem value="rows" title="Row formatting" description="Three stacked rows, each formatted independently. Rows 2 and 3 are optional on the printing page — an empty row prints nothing and takes no space.">
        <div className="space-y-5">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Row 1 (top)</p>
            <TextRowFormatControls prefix="variant-label-row1" value={s.row1} onChange={(patch) => onChange({ row1: { ...s.row1, ...patch } })} />
          </div>
          <div className="space-y-3 border-t pt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Row 2 (optional)</p>
            <TextRowFormatControls prefix="variant-label-row2" value={s.row2} onChange={(patch) => onChange({ row2: { ...s.row2, ...patch } })} />
          </div>
          <div className="space-y-3 border-t pt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Row 3 (optional)</p>
            <TextRowFormatControls prefix="variant-label-row3" value={s.row3} onChange={(patch) => onChange({ row3: { ...s.row3, ...patch } })} />
          </div>
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="spacing" title="Row spacing" description="Vertical space between the printed rows, in millimetres. Empty optional rows leave no gap — the rows below close up.">
        <div className="space-y-4">
          <NumberControl id="variant-label-spacing-12" label="Space between Row 1 and Row 2" value={s.rowSpacing12Mm} onChange={(v) => onChange({ rowSpacing12Mm: v })} min={0} max={20} step={0.5} suffix="mm" />
          <NumberControl id="variant-label-spacing-23" label="Space between Row 2 and Row 3" value={s.rowSpacing23Mm} onChange={(v) => onChange({ rowSpacing23Mm: v })} min={0} max={20} step={0.5} suffix="mm" />
          <p className="text-xs text-muted-foreground">If Row 2 is not used, Row 3 follows Row 1 with the Row 1 → Row 2 spacing.</p>
        </div>
      </SettingsGroupItem>

      <SettingsGroupItem value="layout" title="Sheet or roll layout" description="Orientation rotates the sheet; labels per row and column decide where page breaks fall.">
        <LabelSheetLayoutControls prefix="variant-label" value={s} onChange={onChange} />
      </SettingsGroupItem>
    </SettingsGroups>
  );
}
