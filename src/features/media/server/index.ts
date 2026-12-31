export * from './actions';
export { getMediaContext, type MediaContext } from '../application/context';
export { resolveAssetForKey, type ResolvedMediaObject } from '../application/assets';
export { listMediaFolder, listMediaFolderTree, listRecentMedia, searchMedia, getMediaAssetDetail, listRecycleBin } from '../application/library';
export { saveMediaSettings, verifyMediaStorage } from '../application/settings-service';
export { registerExistingMediaFiles } from '../application/register';
export { rebuildAllMediaReferences } from '../application/references';

export { uploadAssetBuffer, importAssetFromUrl } from '../application/assets';
export { extractMediaArchive, planArchiveExtraction, createZipDownloadStream } from '../application/archive';
export { moveMediaAssets } from '../application/assets';
export { createMediaFolder, renameMediaFolder, ensureMediaFolderPath } from '../application/folders';
export { renameMediaAsset } from '../application/assets';
export {
  removeReferencesForSource,
  syncBannerReferences,
  syncGeneralSettingsReferences,
  syncPrintSettingReferences,
  syncProductReferences,
  syncSiteReferences,
} from '../application/references';
export { migrateMediaProvider, purgeExpiredRecycleBin } from '../application/migrate';
export { serveMediaKey, servePublicMediaAsset, getMediaPublicUrlResolution } from '../application/serving';
export { setMediaAssetVisibility } from '../application/assets';
export { resolvePublicMediaUrls, rewriteManagedImagesInHtml, collectCatalogueMediaUrls } from '../application/public-media';
export {
  publicMediaUrlForAsset,
  isPublicMediaHost,
  normalizeRequestHost,
  resolveMediaPublicBaseUrl,
} from '../domain/public-url';
export type { MediaPublicUrlConfig, MediaPublicUrlResolution } from '../domain/public-url';
export { toAssetDto } from '../application/library';
export type { MediaAssetDto, MediaFolderDto } from '../application/context';
// Pure URL/key helpers (domain rules) — used by the approvals media
// handlers to classify proposed image URLs without string-prefix matching.
export { effectiveMediaBase, storageKeyFromUrl, isManagedMediaUrl, normalizeStorageKey, DEFAULT_MEDIA_BASE_URL, LEGACY_UPLOADS_PREFIX } from '../domain/keys';
export type { MediaUrlConfig } from '../domain/keys';
