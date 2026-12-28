import 'server-only';

import crypto from 'node:crypto';
import { lookup } from 'node:dns/promises';
import net from 'node:net';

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
  sanitizeFilename,
  sniffContentType,
  splitStorageKey,
  ZIP_OFFICE_EXTENSIONS,
} from '../domain/keys';
import type { MediaContext } from './context';
import { assertFolderLive, folderById, folderPath } from './folders';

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
  // ZIP-family office formats: extension picks the exact OOXML mime.
  if (sniffed.mimeType === 'application/zip') {
    const mimeType = ZIP_OFFICE_EXTENSIONS[extension];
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

async function folderFileNames(tx: Tx, folderId: string | null): Promise<Set<string>> {
  const rows = await tx.mediaAsset.findMany({
    where: { folderId, deletedAt: null },
    select: { filename: true },
  });
  return new Set(rows.map((r) => r.filename.toLowerCase()));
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
  const parentPath = await withTransaction(async (tx) => {
    const folder = await folderById(tx, input.folderId);
    if (folder) await assertFolderLive(tx, folder);
    return folderPath(folder);
  });
  const filename = await withTransaction(async (tx) => {
    const taken = await folderFileNames(tx, input.folderId);
    return nextFreeFilename(sanitized, taken);
  });
  const storageKey = parentPath ? `${parentPath}/${filename}` : filename;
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

async function assertFilenameFreeInFolder(
  tx: Tx,
  folderId: string | null,
  filename: string,
  excludeAssetId?: string,
): Promise<void> {
  const clash = await tx.mediaAsset.findFirst({
    where: { folderId, deletedAt: null, filename: { equals: filename, mode: 'insensitive' }, ...(excludeAssetId ? { id: { not: excludeAssetId } } : {}) },
    select: { id: true },
  });
  if (clash) {
    throw new ConflictError(`A file named "${filename}" already exists in this folder.`, { code: 'MEDIA_NAME_CONFLICT' });
  }
}

export async function renameMediaAsset(
  user: SessionUser,
  context: MediaContext,
  input: { assetId: string; filename: string },
): Promise<MediaAsset> {
  const sanitized = sanitizeFilename(input.filename);
  if (!sanitized) throw new DomainError('Enter a valid file name.', 'VALIDATION');
  const plan = await withTransaction(async (tx) => {
    const asset = await assetById(tx, input.assetId);
    if (asset.deletedAt) throw new DomainError('Restore the file from the recycle bin before renaming it.', 'MEDIA_ASSET_TRASHED');
    const newExt = extensionOf(sanitized);
    const currentMime = mimeTypeForExtension(newExt);
    if (newExt !== asset.extension && currentMime !== asset.mimeType) {
      throw new DomainError('Renaming must not change the file type.', 'MEDIA_TYPE_CHANGE');
    }
    await assertFilenameFreeInFolder(tx, asset.folderId, sanitized, asset.id);
    const { folderPath: parent } = splitStorageKey(asset.storageKey);
    const newKey = parent ? `${parent}/${sanitized}` : sanitized;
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
  const plan = await withTransaction(async (tx) => {
    const target = await folderById(tx, input.folderId);
    if (target) await assertFolderLive(tx, target);
    const targetPath = folderPath(target);
    const assets: MediaAsset[] = [];
    for (const assetId of input.assetIds) {
      const asset = await assetById(tx, assetId);
      if (asset.deletedAt) throw new DomainError('Restore the file from the recycle bin before moving it.', 'MEDIA_ASSET_TRASHED');
      if (asset.folderId !== input.folderId) {
        await assertFilenameFreeInFolder(tx, input.folderId, asset.filename, asset.id);
      }
      assets.push(asset);
    }
    return { assets, targetPath };
  });
  // Physical moves first (compensated in reverse on failure), then rows.
  const completed: Array<{ from: string; to: string }> = [];
  try {
    for (const asset of plan.assets) {
      const toKey = plan.targetPath ? `${plan.targetPath}/${asset.filename}` : asset.filename;
      if (toKey !== asset.storageKey) {
        await context.provider.move(asset.storageKey, toKey);
        completed.push({ from: asset.storageKey, to: toKey });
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
      for (const asset of plan.assets) {
        const toKey = plan.targetPath ? `${plan.targetPath}/${asset.filename}` : asset.filename;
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
  const plan = await withTransaction(async (tx) => {
    const target = await folderById(tx, input.folderId);
    if (target) await assertFolderLive(tx, target);
    const targetPath = folderPath(target);
    const assets: MediaAsset[] = [];
    for (const assetId of input.assetIds) {
      const asset = await assetById(tx, assetId);
      if (asset.deletedAt) throw new DomainError('Restore the file from the recycle bin before copying it.', 'MEDIA_ASSET_TRASHED');
      await assertFilenameFreeInFolder(tx, input.folderId, asset.filename, asset.folderId === input.folderId ? asset.id : undefined);
      assets.push(asset);
    }
    return { assets, targetPath };
  });
  const createdKeys: string[] = [];
  try {
    for (const asset of plan.assets) {
      const toKey = plan.targetPath ? `${plan.targetPath}/${asset.filename}` : asset.filename;
      await context.provider.copy(asset.storageKey, toKey);
      createdKeys.push(toKey);
    }
  } catch (error) {
    for (const key of createdKeys) await context.provider.delete(key).catch(() => undefined);
    throw error;
  }
  try {
    return await withTransaction(async (tx) => {
      const results: MediaAsset[] = [];
      for (const asset of plan.assets) {
        const toKey = plan.targetPath ? `${plan.targetPath}/${asset.filename}` : asset.filename;
        const created = await tx.mediaAsset.create({
          data: {
            folderId: input.folderId,
            originalFilename: asset.originalFilename,
            filename: asset.filename,
            storageKey: toKey,
            extension: asset.extension,
            mimeType: asset.mimeType,
            sizeBytes: asset.sizeBytes,
            checksum: asset.checksum,
            altText: asset.altText,
            storageProvider: context.provider.kind,
            createdById: user.id,
            updatedById: user.id,
          },
        });
        results.push(created);
        await recordActivity(tx, user, {
          module: 'media', action: 'COPIED', entityType: 'MediaAsset', entityId: created.id, entityRef: toKey,
          afterData: { from: asset.storageKey },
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
    const results: MediaAsset[] = [];
    for (const assetId of assetIds) {
      const asset = await assetById(tx, assetId);
      if (asset.deletedAt) continue;
      const refs = await tx.mediaReference.count({ where: { assetId: asset.id } });
      if (refs > 0) {
        throw new DomainError(
          `"${asset.filename}" is referenced by ${refs} application record${refs === 1 ? '' : 's'} and cannot be deleted yet. Remove those references first.`,
          'MEDIA_REFERENCED',
          { details: { assetId: asset.id, referenceCount: refs } },
        );
      }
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
  const refs = await withTransaction(async (tx) => tx.mediaReference.count({ where: { assetId: asset.id } }));
  if (refs > 0) {
    throw new DomainError(
      `This file is referenced by ${refs} application record${refs === 1 ? '' : 's'} and can never be permanently deleted while referenced.`,
      'MEDIA_REFERENCED',
      { details: { referenceCount: refs } },
    );
  }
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

function isPrivateAddress(ip: string): boolean {
  if (net.isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb') || lower === '::';
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

async function assertPublicFetchTarget(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new DomainError('Enter a valid http(s) URL to import.', 'VALIDATION');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DomainError('Only http(s) URLs can be imported.', 'VALIDATION');
  }
  if (parsed.username || parsed.password) {
    throw new DomainError('URLs with embedded credentials cannot be imported.', 'VALIDATION');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new DomainError('That URL points to a non-public host and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
  }
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new DomainError('That URL points to a non-public address and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
    }
    return parsed;
  }
  const records = await lookup(hostname, { all: true }).catch(() => []);
  if (records.length === 0) throw new DomainError('The URL host could not be resolved.', 'VALIDATION');
  if (records.some((record) => isPrivateAddress(record.address))) {
    throw new DomainError('That URL resolves to a non-public address and cannot be imported.', 'MEDIA_IMPORT_BLOCKED');
  }
  return parsed;
}

export async function importAssetFromUrl(
  user: SessionUser,
  context: MediaContext,
  input: { url: string; folderId: string | null; filename?: string },
): Promise<MediaAsset> {
  let target = await assertPublicFetchTarget(input.url);
  let response: Response | null = null;
  for (let hop = 0; hop <= 3; hop += 1) {
    response = await fetch(target, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: { accept: 'image/*,application/pdf,*/*;q=0.1' },
    }).catch(() => null);
    if (!response) throw new DomainError('The URL could not be downloaded.', 'MEDIA_IMPORT_FAILED');
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new DomainError('The URL redirected without a destination.', 'MEDIA_IMPORT_FAILED');
      target = await assertPublicFetchTarget(new URL(location, target).toString());
      continue;
    }
    break;
  }
  if (!response || !response.ok || !response.body) {
    throw new DomainError(`Download failed (HTTP ${response?.status ?? 'error'}).`, 'MEDIA_IMPORT_FAILED');
  }
  const maxBytes = context.settings.maxFileSizeBytes;
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DomainError(`The downloaded file exceeds the ${formatBytes(maxBytes)} import limit.`, 'MEDIA_FILE_TOO_LARGE');
    }
    chunks.push(Buffer.from(value));
  }
  const body = Buffer.concat(chunks);
  const fromUrl = target.pathname.split('/').pop() ?? '';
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
    declaredMimeType: response.headers.get('content-type') ?? '',
    body,
  });
}

