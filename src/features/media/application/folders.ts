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
  type MediaUrlConfig,
} from '../domain/keys';
import type { MediaContext } from './context';
import { labelReferences, rewriteOwnerReferencesForRenames, type MediaRenamePair } from './references';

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

/**
 * Files and folders share one namespace per parent. Every check below
 * considers rows in ANY state (including trashed): a trashed folder still
 * owns its storage prefix, so creating a same-named live file would clash
 * on restore/permanent-delete, and the unique `path`/`storageKey`
 * constraints would otherwise surface as raw database errors.
 */
async function assertSiblingNameFree(tx: Tx, parentId: string | null, name: string, excludeFolderId?: string): Promise<void> {
  const siblings = await tx.mediaFolder.findMany({
    where: { parentId },
    select: { id: true, name: true },
  });
  const clash = siblings.find((s) => s.id !== excludeFolderId && s.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    throw new ConflictError(`A folder named "${name}" already exists in this location.`, { code: 'MEDIA_NAME_CONFLICT' });
  }
}

/** True when a folder with this (case-insensitive) name exists under `parentId`, any state. */
export async function assertNoFolderNamed(tx: Tx, parentId: string | null, name: string, excludeFolderId?: string): Promise<void> {
  await assertSiblingNameFree(tx, parentId, name, excludeFolderId);
}

/** True when a file with this (case-insensitive) filename exists under `parentId`, any state. */
export async function assertNoFileNamed(tx: Tx, parentId: string | null, filename: string): Promise<void> {
  const clash = await tx.mediaAsset.findFirst({
    where: { folderId: parentId, filename: { equals: filename, mode: 'insensitive' } },
    select: { id: true },
  });
  if (clash) {
    throw new ConflictError(`A file named "${filename}" already exists in this location.`, { code: 'MEDIA_NAME_CONFLICT' });
  }
}

/** All names (folders + files, any state, lowercased) taken under a parent. */
export async function siblingTakenNames(tx: Tx, parentId: string | null): Promise<Set<string>> {
  const [folders, files] = await Promise.all([
    tx.mediaFolder.findMany({ where: { parentId }, select: { name: true } }),
    tx.mediaAsset.findMany({ where: { folderId: parentId }, select: { filename: true } }),
  ]);
  return new Set([
    ...folders.map((f) => f.name.toLowerCase()),
    ...files.map((f) => f.filename.toLowerCase()),
  ]);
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

/**
 * Builds an actionable error when files inside a folder are still
 * referenced: names the using records so the user knows what to change,
 * instead of leaving them to hunt through the whole catalogue.
 */
async function referencedFolderError(tx: Tx, folder: MediaFolder, assetIds: string[]): Promise<DomainError | null> {
  if (assetIds.length === 0) return null;
  const refs = await tx.mediaReference.findMany({ where: { assetId: { in: assetIds } } });
  if (refs.length === 0) return null;
  const labels = await labelReferences(refs);
  const preview = labels.slice(0, 3).map((l) => l.label).join(', ');
  const more = labels.length > 3 ? ` and ${labels.length - 3} more` : '';
  return new DomainError(
    `"${folder.name}" cannot be deleted yet: ${refs.length} file${refs.length === 1 ? '' : 's'} inside ${refs.length === 1 ? 'is' : 'are'} still referenced by ${preview}${more}. Remove those references first.`,
    'MEDIA_REFERENCED',
    { details: { referenceCount: refs.length, references: labels } },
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
    await assertNoFileNamed(tx, input.parentId, name);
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

/**
 * Resolves (creating as needed) a sanitized relative folder path beneath
 * `parentId` for folder uploads and archive extraction. Every segment is
 * sanitized independently (no traversal is expressible), missing folders
 * are created shallow-first, and existing ones are reused. Returns the id
 * and storage path of the deepest folder; an empty relative path returns
 * the parent itself.
 */
export async function ensureMediaFolderPath(
  user: SessionUser,
  context: MediaContext,
  input: { parentId: string | null; relativePath: string },
): Promise<{ id: string | null; path: string }> {
  const parent = input.parentId
    ? await withTransaction(async (tx) => {
        const folder = await folderById(tx, input.parentId as string);
        if (folder) await assertFolderLive(tx, folder);
        return folder;
      })
    : null;
  const segments = input.relativePath
    .split('/')
    .map((segment) => sanitizeFolderName(segment))
    .filter((segment): segment is string => Boolean(segment));
  if (segments.length === 0) return { id: parent?.id ?? null, path: parent?.path ?? '' };
  // Cap the created hierarchy: folder uploads and archives cannot exceed it.
  if (segments.length > 16) throw new DomainError('Folder paths nest deeper than the allowed 16 levels.', 'VALIDATION');
  let currentId = parent?.id ?? null;
  let currentPath = parent?.path ?? '';
  for (const segment of segments) {
    const existing = await withTransaction(async (tx) => {
      const folder = await tx.mediaFolder.findFirst({ where: { parentId: currentId, name: { equals: segment, mode: 'insensitive' } } });
      return folder && !folder.deletedAt ? folder : null;
    });
    if (existing) {
      currentId = existing.id;
      currentPath = existing.path;
      continue;
    }
    const created = await createMediaFolder(user, context, { name: segment, parentId: currentId });
    currentId = created.id;
    currentPath = created.path;
  }
  return { id: currentId, path: currentPath };
}

async function rewriteSubtreePaths(
  tx: Tx,
  folder: MediaFolder,
  newPath: string,
  newParentId: string | null,
  user: SessionUser,
  urlConfig: MediaUrlConfig,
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
  const renames: MediaRenamePair[] = [];
  for (const asset of assets) {
    const newKey = remap(asset.storageKey);
    await tx.mediaAlias.upsert({
      where: { legacyKey: asset.storageKey },
      create: { legacyKey: asset.storageKey, assetId: asset.id },
      update: { assetId: asset.id },
    });
    await tx.mediaAsset.update({ where: { id: asset.id }, data: { storageKey: newKey, updatedById: user.id } });
    renames.push({ assetId: asset.id, oldKey: asset.storageKey, newKey });
  }
  // Every referenced descendant's owner records move to the new URLs too,
  // in the same transaction (the caller compensates the prefix move on
  // failure). Folder ids stay stable — only paths/keys change.
  await rewriteOwnerReferencesForRenames(tx, renames, urlConfig);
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
    await assertNoFileNamed(tx, current.parentId, name);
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
      const updated = await rewriteSubtreePaths(tx, current, plan.newPath, current.parentId, user, context.urlConfig);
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
    await assertNoFileNamed(tx, input.parentId, folder.name);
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
      const updated = await rewriteSubtreePaths(tx, current, plan.newPath, input.parentId, user, context.urlConfig);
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
    const taken = await siblingTakenNames(tx, input.parentId);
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
      // Live descendants only: trashed folders/assets keep their keys and
      // must never be resurrected inside a copy (and a live parent keeps its
      // empty live subfolders in the copy).
      const folders = await tx.mediaFolder.findMany({ where: { path: { startsWith: `${source.path}/` }, deletedAt: null } });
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
      const assets = await tx.mediaAsset.findMany({ where: { storageKey: { startsWith: `${source.path}/` }, deletedAt: null } });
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
    await withTransaction(async (tx) => {
      await recordActivity(tx, user, {
        module: 'media', action: 'FOLDER_COPY_FAILED', entityType: 'MediaFolder', entityId: source.id, entityRef: destPath,
        afterData: { from: source.path, error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' },
      });
    }).catch(() => undefined);
    throw error;
  }
}

export async function trashMediaFolder(user: SessionUser, input: { folderId: string }): Promise<MediaFolder> {
  return withTransaction(async (tx) => {
    const folder = await folderById(tx, input.folderId);
    if (!folder) throw new NotFoundError('Media folder');
    if (folder.deletedAt) return folder;
    const blocked = await referencedFolderError(tx, folder, await subtreeAssetIds(tx, folder));
    if (blocked) throw blocked;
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

/** Restores each trashed folder (with ancestors); returns only those actually restored. */
export async function restoreMediaFolders(user: SessionUser, folderIds: string[]): Promise<MediaFolder[]> {
  const restored: MediaFolder[] = [];
  for (const folderId of folderIds) {
    const wasTrashed = await withTransaction(async (tx) => {
      const folder = await folderById(tx, folderId);
      return folder?.deletedAt != null;
    });
    if (!wasTrashed) continue;
    restored.push(await restoreMediaFolder(user, folderId));
  }
  return restored;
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
    const blocked = await referencedFolderError(tx, folder, await subtreeAssetIds(tx, folder));
    if (blocked) throw blocked;
  });
  await context.provider.removePrefix(folder.path);
  await withTransaction(async (tx) => {
    const assets = await tx.mediaAsset.findMany({ where: { storageKey: { startsWith: `${folder.path}/` } }, select: { id: true } });
    await tx.mediaAsset.deleteMany({ where: { id: { in: assets.map((a) => a.id) } } });
    // Exact identity + `path/` boundary only — a bare prefix match would
    // also delete sibling folders like `images-old` when removing `images`.
    const folders = await tx.mediaFolder.findMany({ where: { OR: [{ id: folder.id }, { path: { startsWith: `${folder.path}/` } }] }, orderBy: { path: 'desc' } });
    for (const row of folders) {
      await tx.mediaFolder.delete({ where: { id: row.id } });
    }
    await recordActivity(tx, user, {
      module: 'media', action: 'FOLDER_PERMANENTLY_DELETED', entityType: 'MediaFolder', entityId: folder.id, entityRef: folder.path,
    });
  });
}
