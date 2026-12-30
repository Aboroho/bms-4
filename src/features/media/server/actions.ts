'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { globalAction } from '@/lib/action-guard';
import { getMediaContext } from '../application/context';
import {
  copyMediaAssets,
  importAssetFromUrl,
  moveMediaAssets,
  permanentDeleteMediaAsset,
  renameMediaAsset,
  restoreMediaAssets,
  trashMediaAssets,
  updateMediaAssetMetadata,
  setMediaAssetVisibility,
} from '../application/assets';
import {
  copyMediaFolder,
  createMediaFolder,
  moveMediaFolder,
  permanentDeleteMediaFolder,
  renameMediaFolder,
  restoreMediaFolders,
  trashMediaFolder,
} from '../application/folders';
import {
  getMediaAssetDetail,
  listMediaFolder,
  listMediaFolderTree,
  listRecentMedia,
  listRecycleBin,
  searchMedia,
  toAssetDto,
  toFolderDto,
} from '../application/library';
import { migrateMediaProvider, purgeExpiredRecycleBin } from '../application/migrate';
import { registerExistingMediaFiles } from '../application/register';
import { rebuildAllMediaReferences } from '../application/references';
import { saveMediaSettings, verifyMediaStorage } from '../application/settings-service';
import {
  assetIdsSchema,
  copyAssetsSchema,
  copyFolderSchema,
  createFolderSchema,
  folderIdsSchema,
  importFromUrlSchema,
  listMediaSchema,
  mediaSettingsSchema,
  moveAssetsSchema,
  moveFolderSchema,
  renameAssetSchema,
  renameFolderSchema,
  restoreSchema,
  updateAssetMetadataSchema,
  setAssetVisibilitySchema,
} from '../schemas/media.schema';
import { can } from '@/lib/auth/authorize';

const refresh = () => revalidatePath('/media');

// ---------------------------------------------------------------------------
// Reads (media.read)

export const listMediaFolderAction = globalAction(
  { permissions: ['media.read'], schema: listMediaSchema, module: 'media', action: 'LIST' },
  async ({ input }) => {
    const context = await getMediaContext();
    if (input.query) {
      const result = await searchMedia(context, input.query, input.kind ?? 'all');
      return { mode: 'search' as const, folders: result.folders, assets: result.assets };
    }
    if (input.recent) {
      const result = await listRecentMedia(context, input.kind ?? 'all');
      return { mode: 'search' as const, folders: result.folders, assets: result.assets };
    }
    const listing = await listMediaFolder(context, input.folderId, { kind: input.kind, sort: input.sort, sortDir: input.sortDir });
    return { mode: 'folder' as const, ...listing };
  },
);

export const listMediaTreeAction = globalAction(
  { permissions: ['media.read'], schema: z.object({}), module: 'media', action: 'TREE' },
  async () => {
    const context = await getMediaContext();
    return { folders: await listMediaFolderTree(context) };
  },
);

export const getMediaAssetAction = globalAction(
  { permissions: ['media.read'], schema: z.object({ assetId: z.string().min(1).max(64) }), module: 'media', action: 'DETAIL' },
  async ({ input }) => {
    const context = await getMediaContext();
    return getMediaAssetDetail(context, input.assetId);
  },
);

export const listRecycleBinAction = globalAction(
  { permissions: ['media.read'], schema: z.object({}), module: 'media', action: 'RECYCLE_BIN' },
  async () => {
    const context = await getMediaContext();
    return { entries: await listRecycleBin(context) };
  },
);

/** Upload capability flags for picker/manager UIs (server-enforced again on write). */
export const getMediaCapabilitiesAction = globalAction(
  { permissions: ['media.read'], schema: z.object({}), module: 'media', action: 'CAPABILITIES' },
  async ({ user }) => {
    const context = await getMediaContext();
    return {
      canRead: can(user, 'media.read'),
      canWrite: can(user, 'media.write'),
      canEdit: can(user, 'media.edit'),
      canDelete: can(user, 'media.delete'),
      canRestore: can(user, 'media.restore'),
      canPermanentDelete: can(user, 'media.permanent_delete'),
      canManageSettings: can(user, 'media.settings.manage'),
      maxFileSizeBytes: context.settings.maxFileSizeBytes,
      maxFilesPerUpload: context.settings.maxFilesPerUpload,
      allowedExtensions: context.settings.allowedExtensions,
      allowedMimeTypes: context.settings.allowedMimeTypes,
      baseUrl: context.baseUrl,
    };
  },
);

// ---------------------------------------------------------------------------
// Folders (media.write to create, media.edit to organize)

export const createMediaFolderAction = globalAction(
  { permissions: ['media.write'], schema: createFolderSchema, module: 'media', action: 'CREATE_FOLDER', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const folder = await createMediaFolder(user, context, input);
    refresh();
    return { folder: toFolderDto(folder) };
  },
);

export const renameMediaFolderAction = globalAction(
  { permissions: ['media.edit'], schema: renameFolderSchema, module: 'media', action: 'RENAME_FOLDER', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const folder = await renameMediaFolder(user, context, input);
    refresh();
    return { folder: toFolderDto(folder) };
  },
);

export const moveMediaFolderAction = globalAction(
  { permissions: ['media.edit'], schema: moveFolderSchema, module: 'media', action: 'MOVE_FOLDER', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const folder = await moveMediaFolder(user, context, input);
    refresh();
    return { folder: toFolderDto(folder) };
  },
);

export const copyMediaFolderAction = globalAction(
  { permissions: ['media.edit'], schema: copyFolderSchema, module: 'media', action: 'COPY_FOLDER', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const folder = await copyMediaFolder(user, context, input);
    refresh();
    return { folder: toFolderDto(folder) };
  },
);

// ---------------------------------------------------------------------------
// Files (media.edit to organize, media.delete to trash)

export const renameMediaAssetAction = globalAction(
  { permissions: ['media.edit'], schema: renameAssetSchema, module: 'media', action: 'RENAME_ASSET', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const asset = await renameMediaAsset(user, context, input);
    refresh();
    return { asset: toAssetDto(asset, 0, context) };
  },
);

export const moveMediaAssetsAction = globalAction(
  { permissions: ['media.edit'], schema: moveAssetsSchema, module: 'media', action: 'MOVE_ASSETS', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const assets = await moveMediaAssets(user, context, input);
    refresh();
    return { assets: assets.map((a) => toAssetDto(a, 0, context)) };
  },
);

export const copyMediaAssetsAction = globalAction(
  { permissions: ['media.edit'], schema: copyAssetsSchema, module: 'media', action: 'COPY_ASSETS', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const assets = await copyMediaAssets(user, context, input);
    refresh();
    return { assets: assets.map((a) => toAssetDto(a, 0, context)) };
  },
);

export const setMediaAssetVisibilityAction = globalAction(
  { permissions: ['media.edit'], schema: setAssetVisibilitySchema, module: 'media', action: 'SET_VISIBILITY', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const asset = await setMediaAssetVisibility(user, input);
    const context = await getMediaContext();
    refresh();
    return { asset: toAssetDto(asset, 0, context) };
  },
);

export const updateMediaAssetMetadataAction = globalAction(
  { permissions: ['media.edit'], schema: updateAssetMetadataSchema, module: 'media', action: 'UPDATE_METADATA', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const asset = await updateMediaAssetMetadata(user, input);
    const context = await getMediaContext();
    refresh();
    return { asset: toAssetDto(asset, 0, context) };
  },
);

export const trashMediaAssetsAction = globalAction(
  { permissions: ['media.delete'], schema: assetIdsSchema, module: 'media', action: 'TRASH_ASSETS', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const assets = await trashMediaAssets(user, input.assetIds);
    refresh();
    return { count: assets.length };
  },
);

export const trashMediaFoldersAction = globalAction(
  { permissions: ['media.delete'], schema: folderIdsSchema, module: 'media', action: 'TRASH_FOLDERS', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    // Per-item reporting: folders are independent operations, so one
    // referenced folder must not hide (or falsely claim) the others.
    const results: Array<{ folderId: string; ok: boolean; error?: string }> = [];
    for (const folderId of input.folderIds) {
      try {
        await trashMediaFolder(user, { folderId });
        results.push({ folderId, ok: true });
      } catch (error) {
        results.push({ folderId, ok: false, error: error instanceof Error ? error.message : 'Could not delete this folder.' });
      }
    }
    refresh();
    return { count: results.filter((r) => r.ok).length, results };
  },
);

// ---------------------------------------------------------------------------
// Recycle bin (media.restore / media.permanent_delete)

export const restoreMediaAction = globalAction(
  { permissions: ['media.restore'], schema: restoreSchema, module: 'media', action: 'RESTORE', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const restoredAssets = input.assetIds.length ? (await restoreMediaAssets(user, input.assetIds)).length : 0;
    const restoredFolders = input.folderIds.length ? (await restoreMediaFolders(user, input.folderIds)).length : 0;
    refresh();
    return { restoredAssets, restoredFolders };
  },
);

export const permanentDeleteMediaAssetsAction = globalAction(
  { permissions: ['media.permanent_delete'], schema: assetIdsSchema, module: 'media', action: 'PERMANENT_DELETE_ASSETS', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const results: Array<{ assetId: string; ok: boolean; error?: string }> = [];
    for (const assetId of input.assetIds) {
      try {
        await permanentDeleteMediaAsset(user, context, assetId);
        results.push({ assetId, ok: true });
      } catch (error) {
        results.push({ assetId, ok: false, error: error instanceof Error ? error.message : 'Could not permanently delete this file.' });
      }
    }
    refresh();
    return { count: results.filter((r) => r.ok).length, results };
  },
);

export const permanentDeleteMediaFoldersAction = globalAction(
  { permissions: ['media.permanent_delete'], schema: folderIdsSchema, module: 'media', action: 'PERMANENT_DELETE_FOLDERS', entityType: 'MediaFolder' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const results: Array<{ folderId: string; ok: boolean; error?: string }> = [];
    for (const folderId of input.folderIds) {
      try {
        await permanentDeleteMediaFolder(user, context, folderId);
        results.push({ folderId, ok: true });
      } catch (error) {
        results.push({ folderId, ok: false, error: error instanceof Error ? error.message : 'Could not permanently delete this folder.' });
      }
    }
    refresh();
    return { count: results.filter((r) => r.ok).length, results };
  },
);

export const emptyRecycleBinAction = globalAction(
  { permissions: ['media.permanent_delete'], schema: z.object({}), module: 'media', action: 'EMPTY_RECYCLE_BIN', entityType: 'MediaAsset' },
  async ({ user }) => {
    const context = await getMediaContext();
    const entries = await listRecycleBin(context);
    let deleted = 0;
    const skipped: string[] = [];
    for (const entry of [...entries].sort((a, b) => (a.kind === 'folder' ? 1 : 0) - (b.kind === 'folder' ? 1 : 0))) {
      try {
        if (entry.kind === 'asset') await permanentDeleteMediaAsset(user, context, entry.id);
        else await permanentDeleteMediaFolder(user, context, entry.id);
        deleted += 1;
      } catch {
        skipped.push(entry.name);
      }
    }
    refresh();
    return { deleted, skipped };
  },
);

// ---------------------------------------------------------------------------
// Import, settings, migration, backfill

export const importMediaFromUrlAction = globalAction(
  { permissions: ['media.write'], schema: importFromUrlSchema, module: 'media', action: 'IMPORT_URL', entityType: 'MediaAsset' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const asset = await importAssetFromUrl(user, context, input);
    refresh();
    return { asset: toAssetDto(asset, 0, context) };
  },
);

export const saveMediaSettingsAction = globalAction(
  { permissions: ['media.settings.manage'], schema: mediaSettingsSchema, module: 'media', action: 'UPDATE_SETTINGS', entityType: 'AppSetting' },
  async ({ input, user }) => {
    const saved = await saveMediaSettings(user, input);
    revalidatePath('/settings/media');
    return { settings: saved };
  },
);

export const verifyMediaStorageAction = globalAction(
  { permissions: ['media.settings.manage'], schema: z.object({ kind: z.enum(['LOCAL', 'S3']) }), module: 'media', action: 'VERIFY_STORAGE', entityType: 'MediaLibrary' },
  async ({ input }) => verifyMediaStorage(input.kind),
);

export const migrateMediaProviderAction = globalAction(
  { permissions: ['media.settings.manage'], schema: z.object({ target: z.enum(['LOCAL', 'S3']) }), module: 'media', action: 'MIGRATE_PROVIDER', entityType: 'MediaLibrary' },
  async ({ input, user }) => {
    const context = await getMediaContext();
    const result = await migrateMediaProvider(user, context, input.target);
    refresh();
    revalidatePath('/settings/media');
    return result;
  },
);

export const registerMediaFilesAction = globalAction(
  { permissions: ['media.write'], schema: z.object({}), module: 'media', action: 'REGISTER_EXISTING', entityType: 'MediaLibrary' },
  async ({ user }) => {
    const context = await getMediaContext();
    const result = await registerExistingMediaFiles(context, user.id);
    refresh();
    return result;
  },
);

export const rebuildMediaReferencesAction = globalAction(
  { permissions: ['media.settings.manage'], schema: z.object({}), module: 'media', action: 'REBUILD_REFERENCES', entityType: 'MediaLibrary' },
  async ({ user }) => {
    void user;
    const context = await getMediaContext();
    const result = await rebuildAllMediaReferences(context);
    refresh();
    return result;
  },
);

export const purgeRecycleBinAction = globalAction(
  { permissions: ['media.permanent_delete'], schema: z.object({}), module: 'media', action: 'PURGE_RECYCLE_BIN', entityType: 'MediaAsset' },
  async ({ user }) => {
    const context = await getMediaContext();
    const result = await purgeExpiredRecycleBin(user, context);
    refresh();
    return result;
  },
);
