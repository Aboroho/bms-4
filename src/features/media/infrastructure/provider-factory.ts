import 'server-only';

import type { MediaSettings } from '@/lib/settings';
import { uploadDir } from '@/lib/storage';

import { LocalStorageProvider } from './local-storage';
import { S3StorageProvider, type S3ProviderConfig } from './s3-storage';
import type { StorageProvider } from './storage-provider';

export type MediaStorageConfig = {
  provider: 'LOCAL' | 'S3';
  localRoot: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3PathStyle: boolean;
};

/** Effective local root: settings override, then the legacy UPLOAD_DIR. */
export function effectiveLocalRoot(settings: Pick<MediaSettings, 'localRoot'>): string {
  return settings.localRoot.trim() || uploadDir();
}

export function storageConfigFromSettings(settings: MediaSettings): MediaStorageConfig {
  return {
    provider: settings.provider,
    localRoot: effectiveLocalRoot(settings),
    s3Endpoint: settings.s3Endpoint,
    s3Region: settings.s3Region,
    s3Bucket: settings.s3Bucket,
    s3PathStyle: settings.s3PathStyle,
  };
}

export function s3ConfigFromSettings(settings: MediaSettings, env: NodeJS.ProcessEnv = process.env): S3ProviderConfig {
  return {
    endpoint: settings.s3Endpoint,
    region: settings.s3Region || 'auto',
    bucket: settings.s3Bucket,
    pathStyle: settings.s3PathStyle,
    // Credentials are environment secrets only — never from settings JSON.
    accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID || undefined,
    secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY || undefined,
    sessionToken: env.MEDIA_S3_SESSION_TOKEN || env.AWS_SESSION_TOKEN || undefined,
  };
}

export function createStorageProvider(config: MediaStorageConfig, env: NodeJS.ProcessEnv = process.env): StorageProvider {
  if (config.provider === 'S3') {
    return new S3StorageProvider({
      endpoint: config.s3Endpoint,
      region: config.s3Region || 'auto',
      bucket: config.s3Bucket,
      pathStyle: config.s3PathStyle,
      accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY || undefined,
      sessionToken: env.MEDIA_S3_SESSION_TOKEN || env.AWS_SESSION_TOKEN || undefined,
    });
  }
  return new LocalStorageProvider(config.localRoot);
}

/** Builds the provider for a specific kind (used by migration/verification). */
export function createProviderForKind(kind: 'LOCAL' | 'S3', config: MediaStorageConfig, env: NodeJS.ProcessEnv = process.env): StorageProvider {
  return createStorageProvider({ ...config, provider: kind }, env);
}
