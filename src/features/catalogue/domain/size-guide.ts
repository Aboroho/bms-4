import { z } from 'zod';

/**
 * Size guides — informational charts only. Purchasable sizes remain variant
 * attributes; a size guide just tells the customer what the variant labels
 * mean. Charts are structured { columns, rows } tables, which covers apparel
 * charts (Size / Chest / Waist) and footwear tables (EU / UK / US / foot
 * length cm) with the same validated shape. Guides live on categories
 * (CategorySizeGuide) and can be overridden per product
 * (Product.sizeGuideOverride) with the identical shape.
 */

export const MAX_SIZE_GUIDE_COLUMNS = 6;
export const MAX_SIZE_GUIDE_ROWS = 40;
export const MAX_SIZE_GUIDE_CELL_LENGTH = 40;

export const sizeGuideChartSchema = z
  .object({
    /** Column headers, e.g. ["EU", "UK", "US", "Foot length (cm)"]. */
    columns: z.array(z.string().trim().min(1, 'Column headers cannot be empty').max(MAX_SIZE_GUIDE_CELL_LENGTH)).min(1, 'A size chart needs at least one column').max(MAX_SIZE_GUIDE_COLUMNS),
    /** Row cells; every row must have exactly one cell per column. */
    rows: z
      .array(z.array(z.string().trim().max(MAX_SIZE_GUIDE_CELL_LENGTH)))
      .min(1, 'A size chart needs at least one row')
      .max(MAX_SIZE_GUIDE_ROWS),
  })
  .superRefine((chart, ctx) => {
    chart.rows.forEach((row, index) => {
      if (row.length !== chart.columns.length) {
        ctx.addIssue({ code: 'custom', path: ['rows', index], message: `Row ${index + 1} must have exactly ${chart.columns.length} cells.` });
      }
    });
    const firstCells = chart.rows.map((row) => row[0] ?? '');
    if (new Set(firstCells).size !== firstCells.length) {
      ctx.addIssue({ code: 'custom', path: ['rows'], message: 'The first column values must be unique.' });
    }
  });

export type SizeGuideChart = z.infer<typeof sizeGuideChartSchema>;

export const sizeGuideInputSchema = z.object({
  title: z.string().trim().max(150).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  chart: sizeGuideChartSchema,
});

export type SizeGuideInput = z.infer<typeof sizeGuideInputSchema>;

/** Blank chart used when an editor starts a new guide. */
export function emptySizeGuideChart(): SizeGuideChart {
  return { columns: ['Size'], rows: [['']] };
}

/**
 * Footwear preset requested for the shop: EU / UK / US sizes with the foot
 * length in centimetres, ready to fill in. Purely a starting template — the
 * values are placeholders, not authoritative conversions.
 */
export const FOOTWEAR_SIZE_GUIDE_PRESET: SizeGuideChart = {
  columns: ['EU', 'UK', 'US', 'Foot length (cm)'],
  rows: [
    ['38', '5', '6', '24.0'],
    ['39', '6', '7', '24.5'],
    ['40', '6.5', '7.5', '25.0'],
    ['41', '7', '8', '25.5'],
    ['42', '8', '9', '26.5'],
    ['43', '9', '10', '27.5'],
    ['44', '9.5', '10.5', '28.0'],
    ['45', '10.5', '11.5', '29.0'],
  ],
};

/** Apparel preset for clothing categories. */
export const APPAREL_SIZE_GUIDE_PRESET: SizeGuideChart = {
  columns: ['Size', 'Chest (in)', 'Waist (in)'],
  rows: [
    ['S', '36', '30'],
    ['M', '38', '32'],
    ['L', '40', '34'],
    ['XL', '42', '36'],
  ],
};

export type EffectiveSizeGuide = {
  source: 'PRODUCT' | 'CATEGORY';
  title: string | null;
  notes: string | null;
  chart: SizeGuideChart;
  categoryName?: string;
};

/**
 * Resolves the size guide a customer should see for a product: the product
 * override when present and valid, otherwise the category guide, otherwise
 * none. Invalid stored JSON (hand-edited rows) is treated as absent rather
 * than breaking the storefront.
 */
export function resolveEffectiveSizeGuide(input: {
  productOverride: unknown;
  categoryGuide: { title: string | null; notes: string | null; chart: unknown; categoryName?: string } | null;
}): EffectiveSizeGuide | null {
  const override = sizeGuideChartSchema.safeParse(
    input.productOverride && typeof input.productOverride === 'object' && 'chart' in (input.productOverride as object)
      ? (input.productOverride as { chart: unknown }).chart
      : null,
  );
  if (override.success) {
    const raw = input.productOverride as { title?: unknown; notes?: unknown };
    return {
      source: 'PRODUCT',
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : null,
      notes: typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : null,
      chart: override.data,
    };
  }
  if (input.categoryGuide) {
    const parsed = sizeGuideChartSchema.safeParse(input.categoryGuide.chart);
    if (parsed.success) {
      return {
        source: 'CATEGORY',
        title: input.categoryGuide.title,
        notes: input.categoryGuide.notes,
        chart: parsed.data,
        categoryName: input.categoryGuide.categoryName,
      };
    }
  }
  return null;
}
