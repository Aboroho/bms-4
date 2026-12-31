import { z } from 'zod';

/**
 * Media-library input contracts. Permission checks run before these parse
 * (action-guard contract); business validation (allowed types, sizes,
 * reference rules) lives in the application services.
 */

export const mediaFolderIdSchema = z.object({ folderId: z.string().trim().max(64).nullable() });

export const listMediaSchema = z.object({
  folderId: z.string().trim().max(64).nullable().default(null),
  query: z.string().trim().max(200).optional(),
  kind: z.enum(['all', 'images', 'documents', 'media']).optional(),
  sort: z.enum(['name', 'size', 'date', 'type']).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  trashed: z.boolean().optional(),
  /** Recent-files shortcut: newest first across the whole library. */
  recent: z.boolean().optional(),
});

export const createFolderSchema = z.object({
  name: z.string().trim().min(1).max(200),
  parentId: z.string().trim().max(64).nullable().default(null),
});

export const renameFolderSchema = z.object({
  folderId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
});

export const moveFolderSchema = z.object({
  folderId: z.string().trim().min(1).max(64),
  parentId: z.string().trim().max(64).nullable(),
});

export const copyFolderSchema = z.object({
  folderId: z.string().trim().min(1).max(64),
  parentId: z.string().trim().max(64).nullable(),
});

export const renameAssetSchema = z.object({
  assetId: z.string().trim().min(1).max(64),
  filename: z.string().trim().min(1).max(300),
});

export const moveAssetsSchema = z.object({
  assetIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
  folderId: z.string().trim().max(64).nullable(),
});

export const copyAssetsSchema = z.object({
  assetIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
  folderId: z.string().trim().max(64).nullable(),
});

export const updateAssetMetadataSchema = z.object({
  assetId: z.string().trim().min(1).max(64),
  altText: z.string().trim().max(500).nullable(),
});

export const setAssetVisibilitySchema = z.object({
  assetId: z.string().trim().min(1).max(64),
  visibility: z.enum(['PRIVATE', 'PUBLIC']),
});

export const assetIdsSchema = z.object({
  assetIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
});

export const folderIdsSchema = z.object({
  folderIds: z.array(z.string().trim().min(1).max(64)).min(1).max(200),
});

export const restoreSchema = z.object({
  assetIds: z.array(z.string().trim().min(1).max(64)).default([]),
  folderIds: z.array(z.string().trim().min(1).max(64)).default([]),
});

/** ZIP extraction destination + original-handling contract. */
export const extractArchiveSchema = z.object({
  assetId: z.string().trim().min(1).max(64),
  destinationFolderId: z.string().trim().max(64).nullable().default(null),
  mode: z.enum(['here', 'new', 'existing']),
  keepOriginal: z.boolean().default(true),
});

export const importFromUrlSchema = z.object({
  url: z.string().trim().url().max(2000),
  folderId: z.string().trim().max(64).nullable().default(null),
  filename: z.string().trim().max(300).optional(),
});

export const mediaSettingsSchema = z.object({
  provider: z.enum(['LOCAL', 'S3']),
  baseMediaUrl: z.string().trim().max(500).default(''),
  localRoot: z.string().trim().max(1000).default(''),
  s3Endpoint: z.string().trim().max(1000).default(''),
  s3Region: z.string().trim().min(1).max(100),
  s3Bucket: z.string().trim().max(200).default(''),
  s3PathStyle: z.boolean().default(false),
  maxFileSizeBytes: z.coerce.number().int().min(1024).max(1024 * 1024 * 1024),
  maxFilesPerUpload: z.coerce.number().int().min(1).max(500),
  allowedMimeTypes: z.array(z.string().trim().min(1).max(150)).max(200),
  allowedExtensions: z.array(z.string().trim().min(1).max(20)).max(200),
  recycleBinRetentionDays: z.coerce.number().int().min(0).max(3650),
  autoPurgeRecycleBin: z.boolean().default(false),
});

export type MediaSettingsInput = z.infer<typeof mediaSettingsSchema>;
