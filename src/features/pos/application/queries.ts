import 'server-only';

import { prisma } from '@/lib/db';
import { DEFAULT_PRICE_TAG_SETTINGS, PRICE_TAG_SETTINGS_KEY, parsePriceTagSettings, type PriceTagSettings } from '@/features/pos/schemas/price-tag-settings.schema';
import { DEFAULT_INVOICE_SETTINGS, INVOICE_SETTINGS_KEY, parseInvoiceSettings, type InvoiceSettings } from '@/features/pos/schemas/invoice-settings.schema';

export async function getPriceTagSettings(): Promise<PriceTagSettings> {
  const row = await prisma.appSetting.findUnique({ where: { key: PRICE_TAG_SETTINGS_KEY }, select: { value: true } });
  if (!row) return DEFAULT_PRICE_TAG_SETTINGS;
  return parsePriceTagSettings(row.value);
}

export async function getInvoiceSettings(): Promise<InvoiceSettings> {
  const row = await prisma.appSetting.findUnique({ where: { key: INVOICE_SETTINGS_KEY }, select: { value: true } });
  if (!row) return DEFAULT_INVOICE_SETTINGS;
  return parseInvoiceSettings(row.value);
}

export async function getPosPrintingSettings() {
  const [priceTags, invoice] = await Promise.all([getPriceTagSettings(), getInvoiceSettings()]);
  return { priceTags, invoice };
}
