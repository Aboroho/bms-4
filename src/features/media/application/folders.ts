import 'server-only';

import type { MediaFolder, Prisma } from '@prisma/client';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { ConflictError, DomainError, NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import {
  isSameOrInsideFolder,
  normalizeStorageKey,
  sanitizeFolderName,
  splitStorageKey,
} from '../domain/keys';
import type { MediaContext } from './context';

type Tx = Prisma.TransactionClient;

export async function folderById(tx: Tx, folderId: string | null): Promise<MediaFolder | null> {
  if (!folderId) return null;
  const folder = await tx.mediaFolder.findUnique({ where: { id: folderId } });
  if (!folder) throw new NotFoundError('Media folder');
  return folder;
}

/** True when the folder or any ancestor is in the recycle bin. */
export async function isFolderTrashed(tx: Tx, folder: MediaFolder): Promise<boolean> {
  let current: MediaFolder | null = folder;
  const seen = new Set<string>();
  while (current) {
    if (current.deletedAt) return true;
    if (!current.parentId || seen.has(current.id)) return false;
    seen.add(current.id);
    current = await tx.mediaFolder.findUnique({ where: { id: current.parentId } });
  }
  return false;
}

export async function assertFolderLive(tx: Tx, folder: MediaFolder): Promise<void> {
  if (await isFolderTrashed(tx, folder)) {
    throw new DomainError(`Folder "${folder.name}" is in the recycle bin.`, 'MEDIA_FOLDER_TRASHED');
  }
}

export function folderPath(folder: MediaFolder | null): string {
  return folder?.path ?? '';
}

async function assertSiblingNameFree(tx: Tx, parentId: string | null, name: string, excludeFolderId?: string): Promise<void> {
  const siblings = await tx.mediaFolder.findMany({
    where: { parentId, deletedAt: null },
    select: { id: true, name: true },
  });
  const clash = siblings.find((s) => s.id !== excludeFolderId && s.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    throw new ConflictError(`A folder named "${name}" already exists in this location.`, { code: 'MEDIA_NAME_CONFLICT' });
  }
}

async function descendantFolders(tx: Tx, folder: MediaFolder): Promise<MediaFolder[]> {
  const rows = await tx.mediaFolder.findMany({ where: { path: { startsWith: `${folder.path}/` } } });
  return rows.sort((a, b) => a.path.length - b.path.length);
}

async function subtreeAssetIds(tx: Tx, folder: MediaFolder): Promise<string[]> {
  const assets = await tx.mediaAsset.findMany({
    where: { storageKey: { startsWith: `${folder.path}/` } },
    select: { id: true },
  });
  return assets.map((a) => a.id);
}

async function referencedBlockers(tx: Tx, assetIds: string[]): Promise<number> {
  if (assetIds.length === 0) return 0;
  return tx.mediaReference.count({ where: { assetId: { in: assetIds } } });
}

function referencedError(count: number): DomainError {
  return new DomainError(
    `This item is still referenced by ${count} application record${count === 1 ? '' : 's'}. Remove those references before deleting it.`,
    'MEDIA_REFERENCED',
    { details: { referenceCount: count } },
  );
}

export async function createMediaFolder(
  user: SessionUser,
  context: MediaContext,
  input: { name: string; parentId: string | null },
): Promise<MediaFolder> {
  const name = sanitizeFolderName(input.name);
  if (!name) throw new DomainError('Enter a valid folder name.', 'VALIDATION');
  await context.provider.verify().catch(() => undefined);
  return withTransaction(async (tx) => {
    const parent = await folderById(tx, input.parentId);
    if (parent) await assertFolderLive(tx, parent);
    await assertSiblingNameFree(tx, input.parentId, name);
    const path = parent ? `${parent.path}/${name}` : name;
    const normalizedPath = normalizeStorageKey(path);
    if (normalizedPath === null || normalizedPath === '') throw new DomainError('Invalid folder path.', 'VALIDATION');
    const created = await tx.mediaFolder.create({
      data: { name, parentId: input.parentId, path: normalizedPath, createdById: user.id, updatedById: user.id },
    });
    await recordActivity(tx, user, {
      module: 'media', action: 'FOLDER_CREATED', entityType: 'MediaFolder', entityId: created.id, entityRef: normalizedPath,
    });
    return created;
  }).then(async (folder) => {
    // Physical directory (local) / marker object (S3). DB row already exists,
    // so a provider hiccup here is recoverable by recreating the folder.
    await context.provider.createFolder(folder.path).catch(() => undefined);
    return folder;
  });
}

async function rewriteSubtreePaths(
  tx: Tx,
  folder: MediaFolder,
  newPath: string,
  newParentId: string | null,
  user: SessionUser,
): Promise<MediaFolder> {
  const oldPath = folder.path;
  const descendants = await descendantFolders(tx, folder);
  const assets = await tx.mediaAsset.findMany({
    where: { storageKey: { startsWith: `${oldPath}/` } },
    select: { id: true, storageKey: true },
  });
  const remap = (key: string) => `${newPath}${key.slice(oldPath.length)}`;
  await tx.mediaFolder.update({
    where: { id: folder.id },
    data: { name: splitStorageKey(newPath).filename, path: newPath, parentId: newParentId, updatedById: user.id },
  });
  for (const descendant of descendants) {
    await tx.mediaFolder.update({ where: { id: descendant.id }, data: { path: remap(descendant.path) } });
  }
  for (const asset of assets) {
    const newKey = remap(asset.storageKey);
    await tx.mediaAlias.upsert({
      where: { legacyKey: asset.storageKey },
      create: { legacyKey: asset.storageKey, assetId: asset.id },
      update: { assetId: asset.id },
    });
    await tx.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: newKey, updatedById: user.id } });
  }
  const updated = await tx.mediaFolder.findUnique({ where: { id: folder.id } });
  return updated ?? folder;
}

export async function renameMediaFolder(
  user: SessionUser,
  context: MediaContext,
  input: { folderId: string; name: string },
): Promise<MediaFolder> {
  const name = sanitizeFolderName(input.name);
  if (!name) throw new DomainError('Enter a valid folder name.', 'VALIDATION');
  const plan = await withTransaction(async (tx) => {
    const current = await folderById(tx, input.folderId);
    if (!current) throw new NotFoundError('Media folder');
    await assertFolderLive(tx, current);
    if (current.name.toLowerCase() === name.toLowerCase()) return null;
    await assertSiblingNameFree(tx, current.parentId, name, current.id);
    const parentPath = current.parentId ? (await folderById(tx, current.parentId))?.path ?? '' : '';
    const newPath = parentPath ? `${parentPath}/${name}` : name;
    return { folder: current, newPath };
  });
  if (!plan) {
    const current = await withTransaction(async (tx) => folderById(tx, input.folderId));
    return current as MediaFolder;
  }
  await context.provider.movePrefix(plan.folder.path, plan.newPath);
  try {
    return await withTransaction(async (tx) => {
      const current = await folderById(tx, input.folderId);
      if (!current) throw new NotFoundError('Media folder');
      const updated = await rewriteSubtreePaths(tx, current, plan.newPath, current.parentId, user);
      await recordActivity(tx, user, {
        module: 'media', action: 'FOLDER_RENAMED', entityType: 'MediaFolder', entityId: current.id, entityRef: plan.newPath,
        afterData: { from: plan.folder.path },
      });
      return updated;
    });
  } catch (error) {
    await context.provider.movePrefix(plan.newPath, plan.folder.path).catch(() => undefined);
    throw error;
  }
}

export async function moveMediaFolder(
  user: SessionUser,
  context: MediaContext,
  input: { folderId: string; parentId: string | null },
): Promise<MediaFolder> {
  const plan = await withTransaction(async (tx) => {
    const folder = await folderById(tx, input.folderId);
    if (!folder) throw new NotFoundError('Media folder');
    await assertFolderLive(tx, folder);
    const targetParent = await folderById(tx, input.parentId);
    if (targetParent) {
      await assertFolderLive(tx, targetParent);
      if (isSameOrInsideFolder(targetParent.path, folder.path)) {
        throw new DomainError('A folder cannot be moved into itself or one of its descendants.', 'MEDIA_INVALID_MOVE');
      }
    }
    if (folder.parentId === input.parentId) return null;
    await assertSiblingNameFree(tx, input.parentId, folder.name, folder.id);
    const newPath = targetParent ? `${targetParent.path}/${folder.name}` : folder.name;
    return { folder, newPath };
  });
  if (!plan) {
    const current = await withTransaction(async (tx) => folderById(tx, input.folderId));
    return current as MediaFolder;
  }
  await context.provider.movePrefix(plan.folder.path, plan.newPath);
  try {
    return await withTransaction(async (tx) => {
      const current = await folderById(tx, input.folderId);
      if (!current) throw new NotFoundError('Media folder');
      const updated = await rewriteSubtreePaths(tx, current, plan.newPath, input.parentId, user);
      await recordActivity(tx, user, {
        module: 'media', action: 'FOLDER_MOVED', entityType: 'MediaFolder', entityId: current.id, entityRef: plan.newPath,
        afterData: { from: plan.folder.path },
      });
      return updated;
    });
  } catch (error) {
    await context.provider.movePrefix(plan.newPath, plan.folder.path).catch(() => undefined);
    throw error;
  }
}

export async function copyMediaFolder(
  user: SessionUser,
  context: MediaContext,
  input: { folderId: string; parentId: string | null },
): Promise<MediaFolder> {
  const source = await withTransaction(async (tx) => folderById(tx, input.folderId));
  if (!source) throw new NotFoundError('Media folder');
  const targetParent = await withTransaction(async (tx) => folderById(tx, input.parentId));
  const basePath = targetParent ? `${targetParent.path}/${source.name}` : source.name;
  // Append " (copy)" until the destination name is free.
  let destName = source.name;
  let destPath = basePath;
  await withTransaction(async (tx) => {
    await assertFolderLive(tx, source);
    if (targetParent) await assertFolderLive(tx, targetParent);
    const siblings = await tx.mediaFolder.findMany({ where: { parentId: input.parentId, deletedAt: null }, select: { name: true } });
    const taken = new Set(siblings.map((s) => s.name.toLowerCase()));
    let n = 1;
    while (taken.has(destName.toLowerCase())) {
      n += 1;
      destName = `${source.name} (${n === 2 ? 'copy' : `copy ${n}`})`;
      destPath = targetParent ? `${targetParent.path}/${destName}` : destName;
    }
  });
  await context.provider.copyPrefix(source.path, destPath);
  try {
    return await withTransaction(async (tx) => {
      const folders = await tx.mediaFolder.findMany({ where: { path: { startsWith: `${source.path}/` } } });
      const all = [source, ...folders.sort((a, b) => a.path.length - b.path.length)];
      const idMap = new Map<string, string>();
      let rootCopy: MediaFolder | null = null;
      for (const folder of all) {
        const relative = folder.path.slice(source.path.length);
        const newFolderPath = `${destPath}${relative}`;
        const created = await tx.mediaFolder.create({
          data: {
            name: splitStorageKey(newFolderPath).filename,
            parentId: folder.id === source.id ? input.parentId : idMap.get(folder.parentId ?? '') ?? input.parentId,
            path: newFolderPath,
            createdById: user.id,
            updatedById: user.id,
          },
        });
        idMap.set(folder.id, created.id);
        if (folder.id === source.id) rootCopy = created;
      }
      const assets = await tx.mediaAsset.findMany({ where: { storageKey: { startsWith: `${source.path}/` } } });
      for (const asset of assets) {
        const newKey = `${destPath}${asset.storageKey.slice(source.path.length)}`;
        const { folderPath: assetFolderPath } = splitStorageKey(asset.storageKey);
        const newFolderId = assetFolderPath === source.path
          ? rootCopy?.id ?? null
          : idMap.get((await tx.mediaFolder.findUnique({ where: { path: assetFolderPath }, select: { id: true } }))?.id ?? '') ?? null;
        await tx.mediaAsset.create({
          data: {
            folderId: newFolderId,
            originalFilename: asset.originalFilename,
            filename: asset.filename,
            storageKey: newKey,
            extension: asset.extension,
            mimeType: asset.mimeType,
            sizeBytes: asset.sizeBytes,
            checksum: asset.checksum,
            altText: asset.altText,
            storageProvider: asset.storageProvider,
            createdById: user.id,
            updatedById: user.id,
          },
        });
      }
      await recordActivity(tx, user, {
        module: 'media', action: 'FOLDER_COPIED', entityType: 'MediaFolder', entityId: rootCopy?.id ?? source.id, entityRef: destPath,
        afterData: { from: source.path },
      });
      return rootCopy ?? source;
    });
  } catch (error) {
    await context.provider.removePrefix(destPath).catch(() => undefined);
    throw error;
  }
}

export async function trashMediaFolder(user: SessionUser, input: { folderId: string }): Promise<MediaFolder> {
  return withTransaction(async (tx) => {
    const folder = await folderById(tx, input.folderId);
    if (!folder) throw new NotFoundError('Media folder');
    if (folder.deletedAt) return folder;
    const blockers = await referencedBlockers(tx, await subtreeAssetIds(tx, folder));
    if (blockers > 0) throw referencedError(blockers);
    const updated = await tx.mediaFolder.update({
      where: { id: folder.id },
      data: { deletedAt: new Date(), deletedById: user.id, updatedById: user.id },
    });
    await recordActivity(tx, user, {
      module: 'media', action: 'FOLDER_TRASHED', entityType: 'MediaFolder', entityId: folder.id, entityRef: folder.path,
    });
    return updated;
  });
}

export async function restoreMediaFolder(user: SessionUser, folderId: string): Promise<MediaFolder> {
  return withTransaction(async (tx) => {
    const folder = await folderById(tx, folderId);
    if (!folder) throw new NotFoundError('Media folder');
    // Restoring a folder also restores any trashed ancestors, otherwise the
    // folder would remain hidden inside the recycle bin.
    let current: MediaFolder | null = folder;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.deletedAt) {
        await tx.mediaFolder.update({ where: { id: current.id }, data: { deletedAt: null, deletedById: null, updatedById: user.id } });
      }
      current = current.parentId ? await tx.mediaFolder.findUnique({ where: { id: current.parentId } }) : null;
    }
    await recordActivity(tx, user, {
      module: 'media', action: 'FOLDER_RESTORED', entityType: 'MediaFolder', entityId: folder.id, entityRef: folder.path,
    });
    return (await tx.mediaFolder.findUnique({ where: { id: folderId } })) ?? folder;
  });
}

export async function permanentDeleteMediaFolder(
  user: SessionUser | null,
  context: MediaContext,
  folderId: string,
): Promise<void> {
  const folder = await withTransaction(async (tx) => folderById(tx, folderId));
  if (!folder) throw new NotFoundError('Media folder');
  if (!folder.deletedAt) {
    throw new DomainError('Move the folder to the recycle bin before permanently deleting it.', 'MEDIA_NOT_TRASHED');
  }
  await withTransaction(async (tx) => {
    const blockers = await referencedBlockers(tx, await subtreeAssetIds(tx, folder));
    if (blockers > 0) throw referencedError(blockers);
  });
  await context.provider.removePrefix(folder.path);
  await withTransaction(async (tx) => {
    const assets = await tx.mediaAsset.findMany({ where: { storageKey: { startsWith: `${folder.path}/` } }, select: { id: true } });
    await tx.mediaAsset.deleteMany({ where: { id: { in: assets.map((a) => a.id) } } });
    const folders = await tx.mediaFolder.findMany({ where: { path: { startsWith: folder.path } }, orderBy: { path: 'desc' } });
    for (const row of folders) {
      await tx.mediaFolder.delete({ where: { id: row.id } });
    }
    await recordActivity(tx, user, {
      module: 'media', action: 'FOLDER_PERMANENTLY_DELETED', entityType: 'MediaFolder', entityId: folder.id, entityRef: folder.path,
    });
  });
}
