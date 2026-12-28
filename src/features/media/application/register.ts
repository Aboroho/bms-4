import 'server-only';

import type { Prisma } from '@prisma/client';

import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import {
  extensionOf,
  mimeTypeForExtension,
  normalizeStorageKey,
  PRIVATE_STORAGE_PREFIX,
  splitStorageKey,
} from '../domain/keys';
import type { MediaContext } from './context';
import { rebuildAllMediaReferences } from './references';

type Tx = Prisma.TransactionClient;

/**
 * Backfill: registers objects that already exist in the active storage
 * backend (legacy `/api/uploads/…` flat files included) as catalogued
 * folders/assets — without moving or altering any physical file — then
 * rebuilds the reference table from current entity values. Safe to re-run:
 * known keys are skipped.
 */
export async function registerExistingMediaFiles(
  context: MediaContext,
  userId: string | null,
): Promise<{ foldersCreated: number; assetsCreated: number; skipped: number }> {
  const entries = await context.provider.listPrefix('');
  let foldersCreated = 0;
  let assetsCreated = 0;
  let skipped = 0;

  const ensureFolderPath = async (tx: Tx, folderPath: string): Promise<string | null> => {
    if (!folderPath) return null;
    const existing = await tx.mediaFolder.findUnique({ where: { path: folderPath }, select: { id: true } });
    if (existing) return existing.id;
    const { folderPath: parentPath, filename: name } = splitStorageKey(folderPath);
    const parent = await tx.mediaFolder.findUnique({ where: { path: parentPath }, select: { id: true } });
    if (parentPath && !parent) {
      await ensureFolderPath(tx, parentPath);
    }
    const parentRow = parentPath ? await tx.mediaFolder.findUnique({ where: { path: parentPath }, select: { id: true } }) : null;
    const created = await tx.mediaFolder.create({
      data: { name, parentId: parentRow?.id ?? null, path: folderPath, createdById: userId, updatedById: userId },
    });
    foldersCreated += 1;
    await context.provider.createFolder(folderPath).catch(() => undefined);
    return created.id;
  };

  for (const entry of entries) {
    const key = normalizeStorageKey(entry.key);
    if (!key || key.startsWith(PRIVATE_STORAGE_PREFIX)) {
      skipped += 1;
      continue;
    }
    if (key.endsWith('/.folder')) continue; // S3 folder markers are structure, not files
    const already = await prisma.mediaAsset.findUnique({ where: { storageKey: key }, select: { id: true } });
    if (already) {
      skipped += 1;
      continue;
    }
    const { folderPath, filename } = splitStorageKey(key);
    const extension = extensionOf(filename);
    await withTransaction(async (tx) => {
      const folderId = await ensureFolderPath(tx, folderPath);
      await tx.mediaAsset.create({
        data: {
          folderId,
          originalFilename: filename,
          filename,
          storageKey: key,
          extension,
          mimeType: mimeTypeForExtension(extension),
          sizeBytes: entry.sizeBytes,
          checksum: '',
          storageProvider: context.provider.kind,
          createdById: userId,
          updatedById: userId,
        },
      });
    });
    assetsCreated += 1;
  }
  await rebuildAllMediaReferences(context);
  return { foldersCreated, assetsCreated, skipped };
}
