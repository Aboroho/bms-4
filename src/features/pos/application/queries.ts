import 'server-only';

import { prisma } from '@/lib/db';
import { can } from '@/lib/auth/authorize';
import {
  DEFAULT_PRINTING_SETTINGS,
  LEGACY_INVOICE_SETTINGS_KEY,
  LEGACY_PRICE_TAG_SETTINGS_KEY,
  PRINTING_SETTINGS_KEY,
  getPrintDocument,
  parsePrintDocumentSettings,
  parsePrintingSettings,
  printingSettingsFromLegacy,
  type PrintDocumentId,
  type PrintDocumentSettingsMap,
  type PrintingSettings,
} from '@/features/pos/schemas/printing-settings.schema';

/**
 * Reads the stored printing configuration.
 *
 * A single key (`pos.printing_settings`) holds one configuration per document.
 * When it does not exist yet — every installation upgraded from the old pages —
 * the legacy invoice and price-tag records are mapped once into the new shape,
 * so no saved width, margin, font or footer text is lost.
 *
 * Reading can never throw: print routes and the workspace must still render
 * when a stored value is corrupt. Each document is validated on its own, so one
 * broken document cannot reset the others.
 */
export async function readPrintingSettings(): Promise<PrintingSettings> {
  try {
    const rows = await prisma.appSetting.findMany({
      where: { key: { in: [PRINTING_SETTINGS_KEY, LEGACY_INVOICE_SETTINGS_KEY, LEGACY_PRICE_TAG_SETTINGS_KEY] } },
      select: { key: true, value: true },
    });
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    if (byKey.has(PRINTING_SETTINGS_KEY)) return parsePrintingSettings(byKey.get(PRINTING_SETTINGS_KEY));
    if (byKey.size === 0) return DEFAULT_PRINTING_SETTINGS;
    return printingSettingsFromLegacy(byKey.get(LEGACY_INVOICE_SETTINGS_KEY), byKey.get(LEGACY_PRICE_TAG_SETTINGS_KEY));
  } catch {
    return DEFAULT_PRINTING_SETTINGS;
  }
}

export async function getPrintingSettings(): Promise<PrintingSettings> {
  return readPrintingSettings();
}

/** One document's configuration, validated with its own defaults. */
export async function getPrintDocumentSettings<Id extends PrintDocumentId>(document: Id): Promise<PrintDocumentSettingsMap[Id]> {
  const settings = await readPrintingSettings();
  return parsePrintDocumentSettings(document, getPrintDocument(settings, document)) as PrintDocumentSettingsMap[Id];
}
