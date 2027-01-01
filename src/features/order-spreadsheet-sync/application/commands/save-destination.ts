import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { getSpreadsheetService, type SpreadsheetService } from '@/features/integrations/server';
import {
  columnIndexToLetter,
  validateDestinationMapping,
  type SpreadsheetColumnMapping,
} from '../../domain/mapping-policy';
import { reviveParkedSpreadsheetSyncWork } from '../../infrastructure/sync-outbox';
import {
  validateWorksheetConfig,
  type WorksheetPlanConfig,
  type WorksheetRowGeneration,
} from '@/features/spreadsheet-automation/domain/worksheet-config';
import { normalizeRowGenerationInput, type RowGenerationInput } from '../../schemas/order-spreadsheet-sync.schema';
import { ORDERS_SPREADSHEET_ADAPTER } from '../../domain/orders-adapter';

const OWNERSHIP_MESSAGE =
  'That worksheet is already configured for another BMS store. A Google worksheet can belong to only one store \u2014 choose a different worksheet.';

export type SpreadsheetCommandDeps = {
  /** Test injection: a fake provider-agnostic spreadsheet service. */
  service?: SpreadsheetService;
};

export type SaveDestinationInput = {
  storeId: string;
  connectionId: string;
  spreadsheetId: string;
  worksheetId: number;
  headerRow: number;
  dataStartRow: number;
  matchingColumnIndex: number;
  mappings: SpreadsheetColumnMapping[];
  /**
   * Engine mode: the reserved hidden key column. Null/absent = legacy
   * one-row-per-order mode (mappings only, unchanged behavior).
   */
  keyColumnIndex?: number | null;
  /** Engine row-generation configuration (wire shape); required when keyColumnIndex is set. */
  rowGeneration?: RowGenerationInput | null;
  /** Present when editing an existing destination. */
  destinationId?: string | null;
  isEnabled?: boolean;
};

export type SavedDestination = {
  id: string;
  spreadsheetId: string;
  spreadsheetTitle: string | null;
  worksheetId: number;
  worksheetTitle: string;
  connectionId: string;
  configVersion: number;
};

async function requireActiveStoreRow(storeId: string) {
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { id: true, isActive: true, deletedAt: true },
  });
  if (!store) throw new ValidationError('Choose a store that exists.');
  if (store.deletedAt) throw new ValidationError('That store has been deleted.');
  if (!store.isActive) throw new ValidationError('That store is inactive.');
  return store;
}

/**
 * Creates or edits one worksheet destination. The connection and workbook
 * are re-validated through the integrations framework on every save —
 * a browser-supplied connection/workbook/worksheet id is never trusted.
 * Saving one destination never touches the store's other destinations.
 */
export async function saveDestination(
  user: SessionUser,
  input: SaveDestinationInput,
  deps: SpreadsheetCommandDeps = {},
): Promise<SavedDestination> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  await requireActiveStoreRow(input.storeId);

  const engineMode = input.keyColumnIndex != null;
  let rowGenerationJson: WorksheetRowGeneration | null = null;
  if (engineMode) {
    // Engine mode: the worksheet configuration is validated against the
    // module adapter (unknown fields/functions, loop context, matching
    // column identity, duplicate columns, geometry, row bounds) BEFORE any
    // write. The legacy per-mapping validation does not apply here.
    const generation = input.rowGeneration;
    if (!generation || !Array.isArray(generation.templates) || generation.templates.length === 0) {
      throw new ValidationError('Add at least one row template before saving.');
    }
    const normalizedGeneration = normalizeRowGenerationInput(generation);
    const planConfig: WorksheetPlanConfig = {
      worksheetId: input.worksheetId,
      worksheetTitle: '',
      headerRow: input.headerRow,
      dataStartRow: input.dataStartRow,
      matchingColumnIndex: input.matchingColumnIndex,
      keyColumnIndex: input.keyColumnIndex!,
      rowGeneration: normalizedGeneration,
    };
    const issues = validateWorksheetConfig(planConfig, ORDERS_SPREADSHEET_ADAPTER);
    if (issues.length > 0) {
      throw new ValidationError(issues.join(' '));
    }
    rowGenerationJson = normalizedGeneration;
  } else {
    const mappingErrors = validateDestinationMapping({
      mappings: input.mappings,
      matchingColumnIndex: input.matchingColumnIndex,
      headerRow: input.headerRow,
      dataStartRow: input.dataStartRow,
    });
    if (mappingErrors.length > 0) {
      throw new ValidationError(mappingErrors.join(' '));
    }
  }

  const service =
    deps.service ??
    (await getSpreadsheetService(user, { connectionId: input.connectionId, storeId: input.storeId }));
  const metadata = await service.getSpreadsheetMetadata(input.spreadsheetId);
  const worksheet = metadata.worksheets.find((w) => w.sheetId === input.worksheetId);
  if (!worksheet) {
    throw new ValidationError('That worksheet no longer exists in the selected workbook. Choose the worksheets again.');
  }

  const sortedMappings = [...input.mappings].sort((a, b) => a.columnIndex - b.columnIndex);

  return prisma
    .$transaction(async (tx) => {
    const profile = await tx.orderSpreadsheetProfile.upsert({
      where: { storeId: input.storeId },
      create: { storeId: input.storeId, enabled: true, createdById: user.id },
      update: { updatedById: user.id },
      select: { id: true },
    });

    // Global worksheet ownership: one BMS store per workbook+worksheet,
    // enforced here for a friendly message and by the database unique index
    // against concurrent saves (P2002 translated below).
    const existingByWorksheet = await tx.orderSpreadsheetDestination.findUnique({
      where: {
        spreadsheetId_worksheetId: {
          spreadsheetId: input.spreadsheetId,
          worksheetId: input.worksheetId,
        },
      },
      select: { id: true, profile: { select: { storeId: true } } },
    });
    if (existingByWorksheet && !(input.destinationId && existingByWorksheet.id === input.destinationId)) {
      if (existingByWorksheet.profile.storeId !== input.storeId) {
        throw new ValidationError(OWNERSHIP_MESSAGE);
      }
      throw new ValidationError('That worksheet is already configured as a destination for this store. Edit the existing destination instead.');
    }

    const existing = input.destinationId
      ? await tx.orderSpreadsheetDestination.findUnique({
          where: { id: input.destinationId },
          select: {
            id: true,
            profileId: true,
            connectionId: true,
            spreadsheetId: true,
            worksheetId: true,
            matchingColumnIndex: true,
            headerRow: true,
            dataStartRow: true,
            mappings: true,
            keyColumnIndex: true,
            rowGeneration: true,
            isEnabled: true,
          },
        })
      : null;
    if (input.destinationId && (!existing || existing.profileId !== profile.id)) {
      throw new NotFoundError('Spreadsheet destination');
    }

    const mappingChanged =
      !existing ||
      JSON.stringify(existing.mappings) !== JSON.stringify(sortedMappings) ||
      existing.connectionId !== input.connectionId ||
      existing.spreadsheetId !== input.spreadsheetId ||
      existing.worksheetId !== input.worksheetId ||
      existing.matchingColumnIndex !== input.matchingColumnIndex ||
      existing.headerRow !== input.headerRow ||
      existing.dataStartRow !== input.dataStartRow ||
      (existing.keyColumnIndex ?? null) !== (input.keyColumnIndex ?? null) ||
      JSON.stringify(existing.rowGeneration ?? null) !== JSON.stringify(rowGenerationJson);

    const data = {
      connectionId: input.connectionId,
      spreadsheetId: input.spreadsheetId,
      spreadsheetTitle: metadata.title || null,
      worksheetId: input.worksheetId,
      worksheetTitle: worksheet.title,
      headerRow: input.headerRow,
      dataStartRow: input.dataStartRow,
      matchingColumnIndex: input.matchingColumnIndex,
      mappings: sortedMappings,
      keyColumnIndex: input.keyColumnIndex ?? null,
      rowGeneration: rowGenerationJson
        ? (rowGenerationJson as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      isEnabled: input.isEnabled ?? existing?.isEnabled ?? true,
    };

    const saved = existing
      ? await tx.orderSpreadsheetDestination.update({
          where: { id: existing.id },
          data: mappingChanged ? { ...data, configVersion: { increment: 1 } } : data,
          select: { id: true, spreadsheetId: true, spreadsheetTitle: true, worksheetId: true, worksheetTitle: true, connectionId: true, configVersion: true },
        })
      : await tx.orderSpreadsheetDestination.create({
          data: { profileId: profile.id, ...data },
          select: { id: true, spreadsheetId: true, spreadsheetTitle: true, worksheetId: true, worksheetTitle: true, connectionId: true, configVersion: true },
        });

    // A corrected configuration revives parked failures for this destination.
    await reviveParkedSpreadsheetSyncWork(tx, saved.id);

    await recordActivity(tx, user, {
      module: 'orders',
      action: input.destinationId ? 'SPREADSHEET_DESTINATION_UPDATE' : 'SPREADSHEET_DESTINATION_CREATE',
      entityType: 'OrderSpreadsheetDestination',
      entityId: saved.id,
      storeId: input.storeId,
      afterData: {
        spreadsheetId: saved.spreadsheetId,
        worksheetId: saved.worksheetId,
        matchingColumnIndex: input.matchingColumnIndex,
        mappedColumns: sortedMappings.map((m) => m.columnIndex),
      },
    });
    return saved;
    })
    .catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ValidationError(OWNERSHIP_MESSAGE);
      }
      throw error;
    });
}

export async function setDestinationEnabled(
  user: SessionUser,
  input: { storeId: string; destinationId: string; isEnabled: boolean },
): Promise<{ id: string; isEnabled: boolean }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  return prisma.$transaction(async (tx) => {
    const destination = await tx.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { id: true, profile: { select: { storeId: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
    const updated = await tx.orderSpreadsheetDestination.update({
      where: { id: destination.id },
      data: { isEnabled: input.isEnabled },
      select: { id: true, isEnabled: true },
    });
    if (input.isEnabled) {
      await reviveParkedSpreadsheetSyncWork(tx, destination.id);
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: input.isEnabled ? 'SPREADSHEET_DESTINATION_ENABLE' : 'SPREADSHEET_DESTINATION_DISABLE',
      entityType: 'OrderSpreadsheetDestination',
      entityId: destination.id,
      storeId: input.storeId,
    });
    return updated;
  });
}

export async function setProfileEnabled(
  user: SessionUser,
  input: { storeId: string; enabled: boolean },
): Promise<{ enabled: boolean }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  return prisma.$transaction(async (tx) => {
    const profile = await tx.orderSpreadsheetProfile.upsert({
      where: { storeId: input.storeId },
      create: { storeId: input.storeId, enabled: input.enabled, createdById: user.id },
      update: { enabled: input.enabled, updatedById: user.id },
      select: { id: true, enabled: true },
    });
    if (input.enabled) {
      const destinations = await tx.orderSpreadsheetDestination.findMany({
        where: { profileId: profile.id },
        select: { id: true },
      });
      for (const destination of destinations) {
        await reviveParkedSpreadsheetSyncWork(tx, destination.id);
      }
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: input.enabled ? 'SPREADSHEET_PROFILE_ENABLE' : 'SPREADSHEET_PROFILE_DISABLE',
      entityType: 'OrderSpreadsheetProfile',
      entityId: profile.id,
      storeId: input.storeId,
    });
    return { enabled: profile.enabled };
  });
}

/**
 * Removes a destination configuration only. Spreadsheet rows are external
 * records and are never deleted by BMS.
 */
export async function removeDestination(
  user: SessionUser,
  input: { storeId: string; destinationId: string },
): Promise<{ id: string }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  return prisma.$transaction(async (tx) => {
    const destination = await tx.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { id: true, profile: { select: { storeId: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
    await tx.orderSpreadsheetDestination.delete({ where: { id: destination.id } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'SPREADSHEET_DESTINATION_REMOVE',
      entityType: 'OrderSpreadsheetDestination',
      entityId: destination.id,
      storeId: input.storeId,
      reason: 'Configuration removed; spreadsheet rows were left untouched.',
    });
    return { id: destination.id };
  });
}

export type TestDestinationResult = {
  ok: boolean;
  message: string;
  worksheetTitle: string | null;
  populatedMatchingRows: number | null;
};

/**
 * Verifies a saved destination end-to-end (read-only): the connection still
 * resolves for this user, the workbook/worksheet still exist, and the
 * matching column is readable. Writes nothing to Google Sheets.
 */
export async function testDestination(
  user: SessionUser,
  input: { storeId: string; destinationId: string },
  deps: SpreadsheetCommandDeps = {},
): Promise<TestDestinationResult> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  const destination = await prisma.orderSpreadsheetDestination.findUnique({
    where: { id: input.destinationId },
    select: {
      connectionId: true,
      spreadsheetId: true,
      worksheetId: true,
      worksheetTitle: true,
      dataStartRow: true,
      matchingColumnIndex: true,
      profile: { select: { storeId: true } },
    },
  });
  if (!destination || destination.profile.storeId !== input.storeId) {
    throw new NotFoundError('Spreadsheet destination');
  }
  const service =
    deps.service ??
    (await getSpreadsheetService(user, { connectionId: destination.connectionId, storeId: input.storeId }));
  const metadata = await service.getSpreadsheetMetadata(destination.spreadsheetId);
  const worksheet = metadata.worksheets.find((w) => w.sheetId === destination.worksheetId);
  if (!worksheet) {
    return {
      ok: false,
      message: 'That worksheet no longer exists in the workbook. Edit the destination to choose it again.',
      worksheetTitle: null,
      populatedMatchingRows: null,
    };
  }
  const letter = columnIndexToLetter(destination.matchingColumnIndex);
  const result = await service.readRange({
    spreadsheetId: destination.spreadsheetId,
    range: `'${worksheet.title.replace(/'/g, "''")}'!${letter}${destination.dataStartRow}:${letter}`,
  });
  const populated = result.values.filter((row) => row[0] !== null && row[0] !== undefined && String(row[0]).trim() !== '').length;
  return {
    ok: true,
    message: `Connected. The matching column already contains ${populated} order code${populated === 1 ? '' : 's'}.`,
    worksheetTitle: worksheet.title,
    populatedMatchingRows: populated,
  };
}
