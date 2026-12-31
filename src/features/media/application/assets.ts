import 'server-only';

import crypto from 'node:crypto';

import type { MediaAsset, Prisma } from '@prisma/client';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { ConflictError, DomainError, NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { MediaSettings } from '@/lib/settings';
import {
  extensionOf,
  isTextExtension,
  looksLikeText,
  mimeTypeForExtension,
  nextFreeFilename,
  OLE_OFFICE_MIME,
  resolveRenameFilename,
  sanitizeFilename,
  sniffContentType,
  splitStorageKey,
  ZIP_ARCHIVE_EXTENSION,
  ZIP_ARCHIVE_MIME,
  ZIP_OFFICE_EXTENSIONS,
} from '../domain/keys';
import type { MediaContext } from './context';
import { assertFolderLive, assertNoFolderNamed, folderById, folderPath, siblingTakenNames } from './folders';
import { labelReferences, rewriteOwnerReferencesForRenames } from './references';
import { fetchMediaUrl } from '../infrastructure/safe-fetch';

type Tx = Prisma.TransactionClient;

/**
 * Upload validation: magic bytes are authoritative. The sniffed type must
 * match the filename extension family and both must be allow-listed in
 * settings. Returns the canonical mime/ext to store.
 */
export function validateUploadContent(input: {
  filename: string;
  declaredMimeType: string;
  head: Uint8Array;
  sizeBytes: number;
  settings: MediaSettings;
}): { mimeType: string; extension: string } {
  const extension = extensionOf(input.filename);
  const settings = input.settings;
  if (input.sizeBytes > settings.maxFileSizeBytes) {
    throw new DomainError(
      `File is too large — files must be ${formatBytes(settings.maxFileSizeBytes)} or smaller.`,
      'MEDIA_FILE_TOO_LARGE',
    );
  }
  if (!extension || !settings.allowedExtensions.map((e) => e.toLowerCase().replace(/^\./, '')).includes(extension)) {
    throw new DomainError(`Files with extension ".${extension || '?'}" are not allowed.`, 'MEDIA_TYPE_NOT_ALLOWED');
  }
  const sniffed = sniffContentType(input.head);
  const allowedMime = new Set(settings.allowedMimeTypes.map((m) => m.toLowerCase()));
  if (isTextExtension(extension)) {
    if (!looksLikeText(input.head)) {
      throw new DomainError('The file content does not match its text/document extension.', 'MEDIA_TYPE_NOT_ALLOWED');
    }
    const mimeType = mimeTypeForExtension(extension).split(';')[0].trim();
    if (!allowedMime.has(mimeType)) throw new DomainError('This file type is not allowed.', 'MEDIA_TYPE_NOT_ALLOWED');
    return { mimeType, extension };
  }
  if (!sniffed) {
    throw new DomainError('The file content could not be verified as an allowed media type.', 'MEDIA_TYPE_NOT_ALLOWED');
  }
  // ZIP family: OOXML office formats take their exact mime from the
  // extension; a generic .zip archive is accepted only when the settings
  // allow-list carries application/zip. Either way the zip SIGNATURE has
  // already been verified by the sniffer — the declared client MIME is
  // never trusted.
  if (sniffed.mimeType === 'application/zip') {
    const mimeType = extension === ZIP_ARCHIVE_EXTENSION
      ? ZIP_ARCHIVE_MIME
      : ZIP_OFFICE_EXTENSIONS[extension];
    if (!mimeType || !allowedMime.has(mimeType)) {
      throw new DomainError('This file type is not allowed.', 'MEDIA_TYPE_NOT_ALLOWED');
    }
    return { mimeType, extension };
  }
  if (sniffed.mimeType === 'application/msword') {
    const mimeType = OLE_OFFICE_MIME[extension];
    if (!mimeType || !allowedMime.has(mimeType)) {
      throw new DomainError('This file type is not allowed.', 'MEDIA_TYPE_NOT_ALLOWED');
    }
    return { mimeType, extension };
  }
  // Direct-signature formats must agree with the extension family.
  const compatible =
    (sniffed.mimeType === 'image/jpeg' && (extension === 'jpg' || extension === 'jpeg')) ||
    sniffed.extension === extension ||
    (sniffed.mimeType === 'audio/ogg' && extension === 'ogv') ||
    (sniffed.mimeType === 'video/mp4' && extension === 'm4v');
  if (!compatible) {
    throw new DomainError('The file content does not match its extension.', 'MEDIA_TYPE_NOT_ALLOWED');
  }
  if (!allowedMime.has(sniffed.mimeType)) {
    throw new DomainError('This file type is not allowed.', 'MEDIA_TYPE_NOT_ALLOWED');
  }
  return { mimeType: sniffed.mimeType, extension };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
  return `${bytes} bytes`;
}

/**
 * Actionable "still referenced" error naming the using records, or null
 * when the asset is unreferenced. Shared by trash and permanent delete.
 */
async function referencedErrorForAsset(tx: Tx, asset: MediaAsset, verb: 'deleted' | 'permanently deleted'): Promise<DomainError | null> {
  const refs = await tx.mediaReference.findMany({ where: { assetId: asset.id } });
  if (refs.length === 0) return null;
  const labels = await labelReferences(refs);
  const preview = labels.slice(0, 3).map((l) => l.label).join(', ');
  const more = labels.length > 3 ? ` and ${labels.length - 3} more` : '';
  return new DomainError(
    `"${asset.filename}" is still referenced by ${refs.length} application record${refs.length === 1 ? '' : 's'} (${preview}${more}) and cannot be ${verb} yet. Remove those references first.`,
    'MEDIA_REFERENCED',
    { details: { assetId: asset.id, referenceCount: refs.length, references: labels } },
  );
}

export type UploadAssetInput = {
  folderId: string | null;
  filename: string;
  declaredMimeType: string;
  body: Buffer;
  altText?: string | null;
};

/**
 * Stores one in-memory upload: validate → write object → insert row.
 * The object write happens first; a failed insert deletes the object again,
 * so storage and catalogue never drift apart silently.
 */
export async function uploadAssetBuffer(
  user: SessionUser,
  context: MediaContext,
  input: UploadAssetInput,
): Promise<MediaAsset> {
  const sanitized = sanitizeFilename(input.filename);
  if (!sanitized) throw new DomainError('Enter a valid file name.', 'VALIDATION');
  const validated = validateUploadContent({
    filename: sanitized,
    declaredMimeType: input.declaredMimeType,
    head: new Uint8Array(input.body.subarray(0, 4096)),
    sizeBytes: input.body.byteLength,
    settings: context.settings,
  });
  const checksum = crypto.createHash('sha256').update(input.body).digest('hex');
  // One planning transaction: the target folder must be live, and the chosen
  // name must avoid every sibling — files AND folders, live or trashed —
  // plus any existing storage key. Picking a trashed file's name here would
  // overwrite its bytes and then fail on the unique key, destroying data.
  const { filename, storageKey } = await withTransaction(async (tx) => {
    const folder = await folderById(tx, input.folderId);
    if (folder) await assertFolderLive(tx, folder);
    const parentPath = folderPath(folder);
    const taken = await siblingTakenNames(tx, input.folderId);
    let candidate = nextFreeFilename(sanitized, taken);
    let key = parentPath ? `${parentPath}/${candidate}` : candidate;
    while (await tx.mediaAsset.findUnique({ where: { storageKey: key }, select: { id: true } })) {
      taken.add(candidate.toLowerCase());
      candidate = nextFreeFilename(sanitized, taken);
      key = parentPath ? `${parentPath}/${candidate}` : candidate;
    }
    return { filename: candidate, storageKey: key };
  });
  await context.provider.put(storageKey, input.body, validated.mimeType);
  try {
    return await withTransaction(async (tx) => {
      await folderById(tx, input.folderId);
      const created = await tx.mediaAsset.create({
        data: {
          folderId: input.folderId,
          originalFilename: input.filename.slice(0, 300),
          filename,
          storageKey,
          extension: validated.extension,
          mimeType: validated.mimeType,
          sizeBytes: input.body.byteLength,
          checksum,
          altText: input.altText?.trim().slice(0, 500) || null,
          storageProvider: context.provider.kind,
          createdById: user.id,
          updatedById: user.id,
        },
      });
      await recordActivity(tx, user, {
        module: 'media', action: 'UPLOADED', entityType: 'MediaAsset', entityId: created.id, entityRef: storageKey,
        afterData: { sizeBytes: created.sizeBytes, mimeType: created.mimeType },
      });
      return created;
    });
  } catch (error) {
    await context.provider.delete(storageKey).catch(() => undefined);
    throw error;
  }
}

async function assetById(tx: Tx, assetId: string): Promise<MediaAsset> {
  const asset = await tx.mediaAsset.findUnique({ where: { id: assetId } });
  if (!asset) throw new NotFoundError('Media file');
  return asset;
}

/**
 * Files and folders share one namespace, and trashed rows still own their
 * names/keys — so the free-name check covers every sibling in any state,
 * plus the folder namespace.
 */
async function assertFilenameFreeInFolder(
  tx: Tx,
  folderId: string | null,
  filename: string,
  excludeAssetId?: string,
): Promise<void> {
  const clash = await tx.mediaAsset.findFirst({
    where: { folderId, filename: { equals: filename, mode: 'insensitive' }, ...(excludeAssetId ? { id: { not: excludeAssetId } } : {}) },
    select: { id: true },
  });
  if (clash) {
    throw new ConflictError(`A file named "${filename}" already exists in this folder.`, { code: 'MEDIA_NAME_CONFLICT' });
  }
  await assertNoFolderNamed(tx, folderId, filename);
}

export async function renameMediaAsset(
  user: SessionUser,
  context: MediaContext,
  input: { assetId: string; filename: string },
): Promise<MediaAsset> {
  const plan = await withTransaction(async (tx) => {
    const asset = await assetById(tx, input.assetId);
    if (asset.deletedAt) throw new DomainError('Restore the file from the recycle bin before renaming it.', 'MEDIA_ASSET_TRASHED');
    // Server-authoritative rename rules: an omitted extension keeps the
    // asset's existing one; a different extension must map to the same MIME
    // type; separators/control characters are rejected, never rewritten.
    const resolved = resolveRenameFilename({
      requested: input.filename,
      currentExtension: asset.extension,
      currentMimeType: asset.mimeType,
    });
    if (!resolved.ok) {
      if (resolved.reason === 'type-change') {
        throw new DomainError(
          'Renaming must not change the file type. Leave the extension unchanged, or use an equivalent one (for example ".jpg" ↔ ".jpeg").',
          'MEDIA_TYPE_CHANGE',
        );
      }
      throw new DomainError('Enter a valid file name — it cannot be empty or contain slashes or control characters.', 'VALIDATION');
    }
    const sanitized = resolved.filename;
    await assertFilenameFreeInFolder(tx, asset.folderId, sanitized, asset.id);
    const { folderPath: parent } = splitStorageKey(asset.storageKey);
    const newKey = parent ? `${parent}/${sanitized}` : sanitized;
    if (newKey !== asset.storageKey) {
      const keyOwner = await tx.mediaAsset.findUnique({ where: { storageKey: newKey }, select: { id: true } });
      if (keyOwner && keyOwner.id !== asset.id) {
        throw new ConflictError(`A file named "${sanitized}" already exists in this folder.`, { code: 'MEDIA_NAME_CONFLICT' });
      }
    }
    return { asset, newKey, sanitized };
  });
  if (plan.asset.storageKey === plan.newKey) return plan.asset;
  await context.provider.move(plan.asset.storageKey, plan.newKey);
  try {
    return await withTransaction(async (tx) => {
      const updated = await tx.mediaAsset.update({
        where: { id: plan.asset.id },
        data: { filename: plan.sanitized, storageKey: plan.newKey, extension: extensionOf(plan.sanitized), updatedById: user.id },
      });
      await tx.mediaAlias.upsert({
        where: { legacyKey: plan.asset.storageKey },
        create: { legacyKey: plan.asset.storageKey, assetId: plan.asset.id },
        update: { assetId: plan.asset.id },
      });
      // Owner records must point at the new canonical URL, not merely keep
      // resolving through the alias (same transaction — a failure here
      // rolls the rename back and the physical move is compensated).
      await rewriteOwnerReferencesForRenames(
        tx,
        [{ assetId: plan.asset.id, oldKey: plan.asset.storageKey, newKey: plan.newKey }],
        context.urlConfig,
      );
      await recordActivity(tx, user, {
        module: 'media', action: 'RENAMED', entityType: 'MediaAsset', entityId: plan.asset.id, entityRef: plan.newKey,
        afterData: { from: plan.asset.storageKey },
      });
      return updated;
    });
  } catch (error) {
    await context.provider.move(plan.newKey, plan.asset.storageKey).catch(() => undefined);
    throw error;
  }
}

export async function moveMediaAssets(
  user: SessionUser,
  context: MediaContext,
  input: { assetIds: string[]; folderId: string | null },
): Promise<MediaAsset[]> {
  type PlannedMove = { asset: MediaAsset; toKey: string };
  // Validate everything before touching storage: trashed sources, name
  // collisions (files and folders share the destination namespace, trashed
  // rows included) and intra-batch duplicates are all reported together,
  // and nothing moves when the plan is rejected.
  const plan = await withTransaction(async (tx) => {
    const target = await folderById(tx, input.folderId);
    if (target) await assertFolderLive(tx, target);
    const targetPath = folderPath(target);
    const targetAssets = await tx.mediaAsset.findMany({
      where: { folderId: input.folderId },
      select: { id: true, filename: true },
    });
    const targetNameOwner = new Map(targetAssets.map((a) => [a.filename.toLowerCase(), a.id]));
    const targetFolderNames = new Set(
      (await tx.mediaFolder.findMany({ where: { parentId: input.folderId }, select: { name: true } })).map((f) => f.name.toLowerCase()),
    );
    const problems: string[] = [];
    const moves: PlannedMove[] = [];
    const plannedNames = new Set<string>();
    for (const assetId of input.assetIds) {
      const asset = await assetById(tx, assetId);
      if (asset.deletedAt) {
        problems.push(`"${asset.filename}" is in the recycle bin — restore it before moving.`);
        continue;
      }
      const toKey = targetPath ? `${targetPath}/${asset.filename}` : asset.filename;
      if (toKey === asset.storageKey) {
        moves.push({ asset, toKey });
        continue;
      }
      const lower = asset.filename.toLowerCase();
      if (plannedNames.has(lower)) {
        problems.push(`Two selected files are both named "${asset.filename}" — only one can live in the destination.`);
      } else if (targetFolderNames.has(lower) || (targetNameOwner.has(lower) && targetNameOwner.get(lower) !== asset.id)) {
        problems.push(`A file or folder named "${asset.filename}" already exists in the destination.`);
      }
      plannedNames.add(lower);
      moves.push({ asset, toKey });
    }
    if (problems.length > 0) {
      const preview = problems.slice(0, 5).join(' ');
      throw new DomainError(
        `Nothing was moved. ${preview}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ''}`,
        'MEDIA_MOVE_CONFLICT',
        { details: { problems } },
      );
    }
    return moves;
  });
  // Physical moves first (compensated in reverse on failure), then rows.
  const completed: Array<{ from: string; to: string }> = [];
  try {
    for (const step of plan) {
      if (step.toKey !== step.asset.storageKey) {
        await context.provider.move(step.asset.storageKey, step.toKey);
        completed.push({ from: step.asset.storageKey, to: step.toKey });
      }
    }
  } catch (error) {
    for (const step of completed.reverse()) {
      await context.provider.move(step.to, step.from).catch(() => undefined);
    }
    throw error;
  }
  try {
    return await withTransaction(async (tx) => {
      const results: MediaAsset[] = [];
      for (const step of plan) {
        const { asset, toKey } = step;
        if (toKey !== asset.storageKey) {
          await tx.mediaAlias.upsert({
            where: { legacyKey: asset.storageKey },
            create: { legacyKey: asset.storageKey, assetId: asset.id },
            update: { assetId: asset.id },
          });
        }
        const updated = await tx.mediaAsset.update({
          where: { id: asset.id },
          data: { folderId: input.folderId, storageKey: toKey, updatedById: user.id },
        });
        results.push(updated);
        await recordActivity(tx, user, {
          module: 'media', action: 'MOVED', entityType: 'MediaAsset', entityId: asset.id, entityRef: toKey,
          afterData: { from: asset.storageKey },
        });
      }
      await rewriteOwnerReferencesForRenames(
        tx,
        plan
          .filter((step) => step.toKey !== step.asset.storageKey)
          .map((step) => ({ assetId: step.asset.id, oldKey: step.asset.storageKey, newKey: step.toKey })),
        context.urlConfig,
      );
      return results;
    });
  } catch (error) {
    for (const step of completed.reverse()) {
      await context.provider.move(step.to, step.from).catch(() => undefined);
    }
    throw error;
  }
}

export async function copyMediaAssets(
  user: SessionUser,
  context: MediaContext,
  input: { assetIds: string[]; folderId: string | null },
): Promise<MediaAsset[]> {
  type PlannedCopy = { asset: MediaAsset; filename: string; toKey: string };
  // Copying never overwrites. Every taken name in the destination (files
  // and folders, any state) plus names claimed earlier in this batch steer
  // the `-2`, `-3` suffixing, so copying into the source folder produces
  // suffixed copies instead of clobbering the originals.
  const plan = await withTransaction(async (tx) => {
    const target = await folderById(tx, input.folderId);
    if (target) await assertFolderLive(tx, target);
    const targetPath = folderPath(target);
    const taken = await siblingTakenNames(tx, input.folderId);
    const problems: string[] = [];
    const copies: PlannedCopy[] = [];
    for (const assetId of input.assetIds) {
      const asset = await assetById(tx, assetId);
      if (asset.deletedAt) {
        problems.push(`"${asset.filename}" is in the recycle bin — restore it before copying.`);
        continue;
      }
      let filename = nextFreeFilename(asset.filename, taken);
      let toKey = targetPath ? `${targetPath}/${filename}` : filename;
      while (await tx.mediaAsset.findUnique({ where: { storageKey: toKey }, select: { id: true } })) {
        taken.add(filename.toLowerCase());
        filename = nextFreeFilename(asset.filename, taken);
        toKey = targetPath ? `${targetPath}/${filename}` : filename;
      }
      taken.add(filename.toLowerCase());
      copies.push({ asset, filename, toKey });
    }
    if (problems.length > 0) {
      const preview = problems.slice(0, 5).join(' ');
      throw new DomainError(
        `Nothing was copied. ${preview}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ''}`,
        'MEDIA_COPY_CONFLICT',
        { details: { problems } },
      );
    }
    return copies;
  });
  const createdKeys: string[] = [];
  try {
    for (const step of plan) {
      await context.provider.copy(step.asset.storageKey, step.toKey);
      createdKeys.push(step.toKey);
    }
  } catch (error) {
    for (const key of createdKeys) await context.provider.delete(key).catch(() => undefined);
    throw error;
  }
  try {
    return await withTransaction(async (tx) => {
      const results: MediaAsset[] = [];
      for (const step of plan) {
        const created = await tx.mediaAsset.create({
          data: {
            folderId: input.folderId,
            originalFilename: step.asset.originalFilename,
            filename: step.filename,
            storageKey: step.toKey,
            extension: step.asset.extension,
            mimeType: step.asset.mimeType,
            sizeBytes: step.asset.sizeBytes,
            checksum: step.asset.checksum,
            altText: step.asset.altText,
            storageProvider: context.provider.kind,
            createdById: user.id,
            updatedById: user.id,
          },
        });
        results.push(created);
        await recordActivity(tx, user, {
          module: 'media', action: 'COPIED', entityType: 'MediaAsset', entityId: created.id, entityRef: step.toKey,
          afterData: { from: step.asset.storageKey },
        });
      }
      return results;
    });
  } catch (error) {
    for (const key of createdKeys) await context.provider.delete(key).catch(() => undefined);
    throw error;
  }
}

export async function updateMediaAssetMetadata(
  user: SessionUser,
  input: { assetId: string; altText: string | null },
): Promise<MediaAsset> {
  return withTransaction(async (tx) => {
    const asset = await assetById(tx, input.assetId);
    const updated = await tx.mediaAsset.update({
      where: { id: asset.id },
      data: { altText: input.altText?.trim().slice(0, 500) || null, updatedById: user.id },
    });
    await recordActivity(tx, user, {
      module: 'media', action: 'METADATA_UPDATED', entityType: 'MediaAsset', entityId: asset.id, entityRef: asset.storageKey,
    });
    return updated;
  });
}

export async function trashMediaAssets(user: SessionUser, assetIds: string[]): Promise<MediaAsset[]> {
  return withTransaction(async (tx) => {
    // Validate the whole batch first (one transaction covers the soft
    // deletes, so either everything is trashed or nothing is): collect
    // every referenced file before refusing, with the using records named.
    const live: MediaAsset[] = [];
    for (const assetId of assetIds) {
      const asset = await assetById(tx, assetId);
      if (!asset.deletedAt) live.push(asset);
    }
    const blocked: Array<{ asset: MediaAsset; error: DomainError }> = [];
    for (const asset of live) {
      const error = await referencedErrorForAsset(tx, asset, 'deleted');
      if (error) blocked.push({ asset, error });
    }
    if (blocked.length === 1) throw blocked[0].error;
    if (blocked.length > 1) {
      throw new DomainError(
        `${blocked.length} of these files are still referenced and cannot be deleted: ${blocked.map((b) => `"${b.asset.filename}"`).join(', ')}. Remove those references first — nothing was deleted.`,
        'MEDIA_REFERENCED',
        { details: { blockedAssetIds: blocked.map((b) => b.asset.id) } },
      );
    }
    const results: MediaAsset[] = [];
    for (const asset of live) {
      results.push(await tx.mediaAsset.update({
        where: { id: asset.id },
        data: { deletedAt: new Date(), deletedById: user.id, updatedById: user.id },
      }));
      await recordActivity(tx, user, {
        module: 'media', action: 'TRASHED', entityType: 'MediaAsset', entityId: asset.id, entityRef: asset.storageKey,
      });
    }
    return results;
  });
}

export async function restoreMediaAssets(user: SessionUser, assetIds: string[]): Promise<MediaAsset[]> {
  return withTransaction(async (tx) => {
    const results: MediaAsset[] = [];
    for (const assetId of assetIds) {
      const asset = await assetById(tx, assetId);
      if (!asset.deletedAt) continue;
      // Restoring into a trashed folder restores the folder chain as well.
      let folder = asset.folderId ? await tx.mediaFolder.findUnique({ where: { id: asset.folderId } }) : null;
      const seen = new Set<string>();
      while (folder && !seen.has(folder.id)) {
        seen.add(folder.id);
        if (folder.deletedAt) {
          await tx.mediaFolder.update({ where: { id: folder.id }, data: { deletedAt: null, deletedById: null, updatedById: user.id } });
        }
        folder = folder.parentId ? await tx.mediaFolder.findUnique({ where: { id: folder.parentId } }) : null;
      }
      results.push(await tx.mediaAsset.update({
        where: { id: asset.id },
        data: { deletedAt: null, deletedById: null, updatedById: user.id },
      }));
      await recordActivity(tx, user, {
        module: 'media', action: 'RESTORED', entityType: 'MediaAsset', entityId: asset.id, entityRef: asset.storageKey,
      });
    }
    return results;
  });
}

export async function permanentDeleteMediaAsset(
  user: SessionUser | null,
  context: MediaContext,
  assetId: string,
): Promise<void> {
  const asset = await withTransaction(async (tx) => assetById(tx, assetId));
  if (!asset.deletedAt) {
    throw new DomainError('Move the file to the recycle bin before permanently deleting it.', 'MEDIA_NOT_TRASHED');
  }
  const blocked = await withTransaction(async (tx) => referencedErrorForAsset(tx, asset, 'permanently deleted'));
  if (blocked) throw blocked;
  await context.provider.delete(asset.storageKey);
  await withTransaction(async (tx) => {
    await tx.mediaAsset.delete({ where: { id: asset.id } });
    await recordActivity(tx, user, {
      module: 'media', action: 'PERMANENTLY_DELETED', entityType: 'MediaAsset', entityId: asset.id, entityRef: asset.storageKey,
    });
  });
}

export type ResolvedMediaObject = { asset: MediaAsset; canonical: boolean };

/**
 * Resolves a serving key to its asset: current key first, then legacy alias.
 * Trashed assets resolve only while still referenced; unreferenced trashed
 * files are deliberately not served.
 */
export async function resolveAssetForKey(key: string): Promise<ResolvedMediaObject | null> {
  const normalized = key.trim().replace(/^\/+/, '');
  if (!normalized || normalized.startsWith('communications/')) return null;
  const direct = await withTransaction(async (tx) => tx.mediaAsset.findUnique({ where: { storageKey: normalized } }));
  let asset = direct;
  let canonical = true;
  if (!asset) {
    const alias = await withTransaction(async (tx) => tx.mediaAlias.findUnique({ where: { legacyKey: normalized } }));
    if (alias) {
      asset = await withTransaction(async (tx) => tx.mediaAsset.findUnique({ where: { id: alias.assetId } }));
      canonical = false;
    }
  }
  if (!asset) return null;
  if (asset.deletedAt) {
    const refs = await withTransaction(async (tx) => tx.mediaReference.count({ where: { assetId: asset!.id } }));
    if (refs === 0) return null;
  }
  return { asset, canonical };
}

// ---------------------------------------------------------------------------
// Import from URL (SSRF-guarded): explicit user action, never automatic.
// Resolution, classification, DNS pinning, redirect re-validation, timeouts
// and streaming size enforcement live in `../infrastructure/safe-fetch`
// (`fetchMediaUrl`); this layer adds content validation via the normal
// upload pipeline (magic-byte sniffing is authoritative there).

function declaredContentTypeAllowed(declared: string, allowedMimeTypes: readonly string[]): boolean {
  const base = declared.split(';')[0]?.trim().toLowerCase();
  if (!base || base === 'application/octet-stream') return true;
  return allowedMimeTypes.some((allowed) => {
    const pattern = allowed.trim().toLowerCase();
    return pattern === base || (pattern.endsWith('/*') && base.startsWith(pattern.slice(0, -1)));
  });
}

export async function importAssetFromUrl(
  user: SessionUser,
  context: MediaContext,
  input: { url: string; folderId: string | null; filename?: string },
): Promise<MediaAsset> {
  const downloaded = await fetchMediaUrl(input.url, {
    maxBytes: context.settings.maxFileSizeBytes,
    timeoutMs: 20_000,
    headers: { accept: 'image/*,application/pdf,*/*;q=0.1' },
  });
  if (downloaded.status < 200 || downloaded.status >= 300) {
    throw new DomainError(`Download failed (HTTP ${downloaded.status}).`, 'MEDIA_IMPORT_FAILED');
  }
  const declaredMimeType = downloaded.headers['content-type'] ?? '';
  if (!declaredContentTypeAllowed(declaredMimeType, context.settings.allowedMimeTypes)) {
    throw new DomainError('The URL did not return an allowed file type.', 'MEDIA_TYPE_NOT_ALLOWED');
  }
  const fromUrl = downloaded.finalUrl.pathname.split('/').pop() ?? '';
  let decoded = fromUrl;
  try {
    decoded = decodeURIComponent(fromUrl);
  } catch {
    /* keep raw */
  }
  const filename = input.filename?.trim() || sanitizeFilename(decoded) || 'imported-file';
  return uploadAssetBuffer(user, context, {
    folderId: input.folderId,
    filename,
    declaredMimeType,
    body: downloaded.body,
  });
}

export type MediaAssetVisibility = 'PRIVATE' | 'PUBLIC';

/**
 * Publishes or unpublishes one image asset. Public visibility is an
 * explicit, per-asset decision — never implied by existence, folder or
 * product references — and only `image/*` assets may ever become PUBLIC:
 * documents, PDFs, audio and video stay behind BMS authentication through
 * this mutation too. Server-side authorization lives in the caller (the
 * `media.edit` action guard); this command enforces the media rules.
 */
export async function setMediaAssetVisibility(
  user: SessionUser,
  input: { assetId: string; visibility: MediaAssetVisibility },
): Promise<MediaAsset> {
  return withTransaction(async (tx) => {
    const asset = await assetById(tx, input.assetId);
    if (asset.visibility === input.visibility) return asset;
    if (input.visibility === 'PUBLIC') {
      if (asset.deletedAt) {
        throw new DomainError('Files in the recycle bin cannot be published. Restore the file first.', 'MEDIA_TRASHED');
      }
      if (!asset.mimeType.toLowerCase().startsWith('image/')) {
        throw new DomainError('Only image files can be published to the public media domain.', 'MEDIA_NOT_AN_IMAGE');
      }
    }
    const updated = await tx.mediaAsset.update({
      where: { id: asset.id },
      data: { visibility: input.visibility, updatedById: user.id },
    });
    await recordActivity(tx, user, {
      module: 'media',
      action: 'VISIBILITY_UPDATED',
      entityType: 'MediaAsset',
      entityId: asset.id,
      entityRef: asset.storageKey,
      beforeData: { visibility: asset.visibility },
      afterData: { visibility: updated.visibility },
    });
    return updated;
  });
}
