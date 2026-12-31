import 'server-only';

import { getSettings, type MediaSettings } from '@/lib/settings';
import { effectiveMediaBase, type MediaUrlConfig } from '../domain/keys';
import { resolveMediaPublicBaseUrl, type MediaPublicUrlResolution } from '../domain/public-url';
import { createStorageProvider, storageConfigFromSettings } from '../infrastructure/provider-factory';
import type { StorageProvider } from '../infrastructure/storage-provider';

/**
 * Runtime media context: the persisted settings (provider, base URL, upload
 * restrictions) resolved once per operation. Settings are read through the
 * shared cached `getSettings`, so a save in the settings screen is picked up
 * by the next request without a second source of truth. `publicUrl` is the
 * env-configured anonymous public media resolution (disabled when
 * MEDIA_PUBLIC_BASE_URL is unset; an INVALID value fails closed here too —
 * the internal Media Manager must keep working, it just never emits public
 * URLs).
 */
export type MediaContext = {
  settings: MediaSettings;
  provider: StorageProvider;
  urlConfig: MediaUrlConfig;
  baseUrl: string;
  publicUrl: MediaPublicUrlResolution;
};

export async function getMediaContext(): Promise<MediaContext> {
  const settings = (await getSettings()).media;
  const provider = createStorageProvider(storageConfigFromSettings(settings));
  const urlConfig: MediaUrlConfig = { baseMediaUrl: settings.baseMediaUrl };
  let publicUrl: MediaPublicUrlResolution;
  try {
    publicUrl = resolveMediaPublicBaseUrl(process.env.MEDIA_PUBLIC_BASE_URL, {
      production: process.env.NODE_ENV === 'production',
    });
  } catch {
    publicUrl = { enabled: false };
  }
  return { settings, provider, urlConfig, baseUrl: effectiveMediaBase(urlConfig), publicUrl };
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
  /** Explicit public/private state — public serving is opt-in per asset. */
  visibility: 'PRIVATE' | 'PUBLIC';
  /** Stable anonymous URL when the asset is PUBLIC and the feature is configured, else null. */
  publicUrl: string | null;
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
