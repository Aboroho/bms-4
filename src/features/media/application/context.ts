import 'server-only';

import { getSettings, type MediaSettings } from '@/lib/settings';
import { effectiveMediaBase, type MediaUrlConfig } from '../domain/keys';
import { createStorageProvider, storageConfigFromSettings } from '../infrastructure/provider-factory';
import type { StorageProvider } from '../infrastructure/storage-provider';

/**
 * Runtime media context: the persisted settings (provider, base URL, upload
 * restrictions) resolved once per operation. Settings are read through the
 * shared cached `getSettings`, so a save in the settings screen is picked up
 * by the next request without a second source of truth.
 */
export type MediaContext = {
  settings: MediaSettings;
  provider: StorageProvider;
  urlConfig: MediaUrlConfig;
  baseUrl: string;
};

export async function getMediaContext(): Promise<MediaContext> {
  const settings = (await getSettings()).media;
  const provider = createStorageProvider(storageConfigFromSettings(settings));
  const urlConfig: MediaUrlConfig = { baseMediaUrl: settings.baseMediaUrl };
  return { settings, provider, urlConfig, baseUrl: effectiveMediaBase(urlConfig) };
}

export function providerKindOf(context: MediaContext): 'LOCAL' | 'S3' {
  return context.provider.kind;
}

/** Asset row → client-safe DTO (no absolute paths, provider-neutral URL). */
export type MediaAssetDto = {
  id: string;
  folderId: string | null;
  filename: string;
  originalFilename: string;
  storageKey: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  altText: string | null;
  url: string;
  referenceCount: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MediaFolderDto = {
  id: string;
  name: string;
  parentId: string | null;
  path: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
