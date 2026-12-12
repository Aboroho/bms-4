import { z } from 'zod';

export const PRICE_TAG_SETTINGS_KEY = 'pos.price_tag_settings';

export const priceTagSettingsSchema = z.object({
  // Physical label dimensions (mm)
  labelWidthMm: z.coerce.number().min(20).max(200).default(50),
  labelHeightMm: z.coerce.number().min(10).max(150).default(25),
  // Barcode
  barcodeHeightMm: z.coerce.number().min(4).max(80).default(10),
  // Typography (pt)
  skuFontSizePt: z.coerce.number().min(4).max(24).default(7),
  priceFontSizePt: z.coerce.number().min(6).max(36).default(10),
  barcodeNumberFontSizePt: z.coerce.number().min(4).max(18).default(7),
  // Margins inside a label (mm)
  marginXmm: z.coerce.number().min(0).max(20).default(2),
  marginYmm: z.coerce.number().min(0).max(20).default(1.5),
  // Gap between labels (mm)
  labelGapMm: z.coerce.number().min(0).max(30).default(2),
  // Page / sheet layout
  layoutMode: z.enum(['sheet', 'roll']).default('sheet'),
  pageOrientation: z.enum(['portrait', 'landscape']).default('portrait'),
  pageWidthMm: z.coerce.number().min(20).max(500).default(210),
  pageHeightMm: z.coerce.number().min(20).max(500).default(297),
  labelsPerRow: z.coerce.number().int().min(1).max(20).default(3),
  labelsPerColumn: z.coerce.number().int().min(1).max(50).default(8),
});

export type PriceTagSettings = z.infer<typeof priceTagSettingsSchema>;

export const DEFAULT_PRICE_TAG_SETTINGS: PriceTagSettings = priceTagSettingsSchema.parse({});

export function parsePriceTagSettings(value: unknown): PriceTagSettings {
  const parsed = priceTagSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : DEFAULT_PRICE_TAG_SETTINGS;
}
