import 'server-only';

import { z } from 'zod';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { ValidationError } from '@/lib/errors';

import {
  PRINTING_SETTINGS_KEY,
  defaultPrintDocumentSettings,
  getPrintDocument,
  mergePrintDocument,
  printDocumentSchemas,
  savePrintDocumentSettingsSchema,
  type PrintDocumentId,
  type PrintingSettings,
} from '@/features/pos/schemas/printing-settings.schema';
import { readPrintingSettings } from './queries';
import { withTransaction } from '@/lib/db-utils';
import { getMediaContext } from '@/features/media/server';
import { syncPrintSettingReferences } from '@/features/media/server';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

type SaveInput = z.infer<typeof savePrintDocumentSettingsSchema>;

function changedKeys(before: unknown, after: unknown): string[] {
  if (!before || typeof before !== 'object' || !after || typeof after !== 'object') return Object.keys((after ?? {}) as object);
  const beforeRecord = before as Record<string, unknown>;
  const afterRecord = after as Record<string, unknown>;
  return Object.keys(afterRecord).filter((key) => JSON.stringify(beforeRecord[key]) !== JSON.stringify(afterRecord[key]));
}

/**
 * Saves one document's configuration.
 *
 * The current configuration is read, the saved document is replaced and the
 * whole object is written back, so saving a courier label can never overwrite
 * the thermal receipt. Validation already happened in the action's schema; this
 * also re-parses the saved document to guarantee the stored shape.
 */
export async function savePrintingDocumentSettings(
  user: SessionUser,
  input: SaveInput,
): Promise<{ document: PrintDocumentId; saved: true }> {
  // Strict validation: an invalid document must be rejected, never silently
  // replaced with defaults (reads are lenient, writes are not).
  const parsed = printDocumentSchemas[input.document].safeParse(input.settings);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String).join('.') || 'settings';
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
    }
    throw new ValidationError(
      parsed.error.issues[0]?.message ?? 'The printing settings are not valid.',
      fieldErrors,
    );
  }
  const settings = parsed.data;

  const current = await readPrintingSettings();
  const merged: PrintingSettings = mergePrintDocument(current, input.document, settings);

  await prisma.appSetting.upsert({
    where: { key: PRINTING_SETTINGS_KEY },
    create: { key: PRINTING_SETTINGS_KEY, value: merged },
    update: { value: merged },
  });
  await withTransaction(async (tx) => {
    const mediaContext = await getMediaContext();
    await syncPrintSettingReferences(tx, mediaContext.urlConfig);
  });

  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'PRINT_SETTINGS_UPDATED',
    entityType: 'AppSetting',
    entityRef: PRINTING_SETTINGS_KEY,
    afterData: {
      document: input.document,
      changed: changedKeys(getPrintDocument(current, input.document), settings),
      settings,
    },
  });

  return { document: input.document, saved: true };
}

/** Resets one document to its defaults and leaves every other document alone. */
export async function resetPrintingDocumentSettings(
  user: SessionUser,
  document: PrintDocumentId,
): Promise<{ document: PrintDocumentId; saved: true }> {
  const current = await readPrintingSettings();
  const defaults = defaultPrintDocumentSettings(document);
  const merged: PrintingSettings = mergePrintDocument(current, document, defaults);

  await prisma.appSetting.upsert({
    where: { key: PRINTING_SETTINGS_KEY },
    create: { key: PRINTING_SETTINGS_KEY, value: merged },
    update: { value: merged },
  });
  await withTransaction(async (tx) => {
    const mediaContext = await getMediaContext();
    await syncPrintSettingReferences(tx, mediaContext.urlConfig);
  });

  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'PRINT_SETTINGS_RESET',
    entityType: 'AppSetting',
    entityRef: PRINTING_SETTINGS_KEY,
    afterData: { document, resetToDefaults: true },
  });

  return { document, saved: true };
}
