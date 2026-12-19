import { z } from 'zod';

export const INVOICE_SETTINGS_KEY = 'pos.invoice_settings';

export const invoiceSettingsSchema = z.object({
  // Business header
  businessName: z.string().trim().max(120).default(''),
  businessAddress: z.string().trim().max(300).default(''),
  businessPhone: z.string().trim().max(60).default(''),
  logoUrl: z.string().trim().max(1000).default(''),
  footerMessage: z.string().trim().max(300).default('Thank you for shopping with us.'),
  footerNote: z.string().trim().max(300).default(''),

  // Thermal printer settings
  thermalPaperWidthMm: z.coerce.number().min(40).max(120).default(80),
  thermalContentWidthMm: z.coerce.number().min(30).max(120).default(72),
  thermalFontSizePt: z.coerce.number().min(7).max(14).default(9),
  thermalBusinessNameFontSizePt: z.coerce.number().min(9).max(24).default(13),
  thermalTitleFontSizePt: z.coerce.number().min(8).max(20).default(10),
  thermalLineItemFontSizePt: z.coerce.number().min(7).max(14).default(9),
  thermalMarginTopMm: z.coerce.number().min(0).max(20).default(2),
  thermalMarginBottomMm: z.coerce.number().min(0).max(30).default(4),
  thermalMarginXmm: z.coerce.number().min(0).max(20).default(2),
  thermalLineSpacing: z.coerce.number().min(1).max(2.5).default(1.3),
  thermalShowLogo: z.boolean().default(false),

  // Compact courier shipping label settings (the printable page includes 2 mm internal margins).
  courierLabelWidthMm: z.coerce.number().min(40).max(300).default(100),
  courierLabelHeightMm: z.coerce.number().min(40).max(300).default(50),

  // Normal (A4/standard) printer settings
  normalPaperSize: z.enum(['A4', 'LETTER']).default('A4'),
  normalOrientation: z.enum(['portrait', 'landscape']).default('portrait'),
  normalMarginTopMm: z.coerce.number().min(5).max(50).default(15),
  normalMarginBottomMm: z.coerce.number().min(5).max(50).default(15),
  normalMarginXmm: z.coerce.number().min(5).max(50).default(15),
  normalFontSizePt: z.coerce.number().min(9).max(16).default(11),
  normalShowLogo: z.boolean().default(true),
  normalHeaderNote: z.string().trim().max(300).default(''),
  normalFooterNote: z.string().trim().max(300).default(''),
});

export type InvoiceSettings = z.infer<typeof invoiceSettingsSchema>;

export const DEFAULT_INVOICE_SETTINGS: InvoiceSettings = invoiceSettingsSchema.parse({});

export function parseInvoiceSettings(value: unknown): InvoiceSettings {
  const parsed = invoiceSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : DEFAULT_INVOICE_SETTINGS;
}
