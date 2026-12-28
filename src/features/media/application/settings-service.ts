import 'server-only';

import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { DomainError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { saveSettings, type MediaSettings } from '@/lib/settings';
import type { MediaSettingsInput } from '../schemas/media.schema';
import { effectiveMediaBase } from '../domain/keys';
import { createProviderForKind, storageConfigFromSettings } from '../infrastructure/provider-factory';
import { getMediaContext } from './context';

/**
 * Media settings writes. Only non-secret configuration lives in AppSetting
 * JSON; S3 credentials are read from the environment at provider-build time
 * and never persisted or returned here. A provider switch is refused unless
 * the caller first migrated the library (see migrate.ts), so changing this
 * setting can never silently make existing files unavailable.
 */
export async function saveMediaSettings(
  user: SessionUser,
  input: MediaSettingsInput,
): Promise<MediaSettings> {
  const current = (await getMediaContext()).settings;
  if (input.baseMediaUrl.trim()) {
    const raw = input.baseMediaUrl.trim();
    const valid = raw.startsWith('/') || /^https?:\/\//i.test(raw);
    if (!valid) {
      throw new DomainError('Base media URL must be an absolute http(s) URL or a path starting with "/".', 'VALIDATION');
    }
    try {
      new URL(raw.startsWith('/') ? `http://placeholder${raw}` : raw);
    } catch {
      throw new DomainError('Base media URL is not a valid URL.', 'VALIDATION');
    }
  }
  if (input.provider === 'S3' && !input.s3Bucket.trim()) {
    throw new DomainError('Enter an S3 bucket before switching to S3-compatible storage.', 'VALIDATION');
  }
  if (input.provider !== current.provider) {
    const pending = await prisma.mediaAsset.count({ where: { deletedAt: null, storageProvider: { not: input.provider } } });
    if (pending > 0) {
      throw new DomainError(
        `${pending} live file${pending === 1 ? '' : 's'} still live${pending === 1 ? 's' : ''} on the current backend. Run the storage migration instead of switching the provider directly, so no file becomes unavailable.`,
        'MEDIA_PROVIDER_MIGRATION_REQUIRED',
      );
    }
  }
  const next: MediaSettings = {
    provider: input.provider,
    baseMediaUrl: input.baseMediaUrl.trim(),
    localRoot: input.localRoot.trim(),
    s3Endpoint: input.s3Endpoint.trim(),
    s3Region: input.s3Region.trim() || 'auto',
    s3Bucket: input.s3Bucket.trim(),
    s3PathStyle: input.s3PathStyle,
    maxFileSizeBytes: input.maxFileSizeBytes,
    maxFilesPerUpload: input.maxFilesPerUpload,
    allowedMimeTypes: [...new Set(input.allowedMimeTypes.map((m) => m.toLowerCase().trim()).filter(Boolean))],
    allowedExtensions: [...new Set(input.allowedExtensions.map((e) => e.toLowerCase().replace(/^\./, '').trim()).filter(Boolean))],
    recycleBinRetentionDays: input.recycleBinRetentionDays,
    autoPurgeRecycleBin: input.autoPurgeRecycleBin,
  };
  await saveSettings('media', next);
  await prisma.$transaction(async (tx) => {
    await recordActivity(tx, user, {
      module: 'media', action: 'SETTINGS_UPDATED', entityType: 'AppSetting', entityId: 'media', entityRef: 'media',
      afterData: {
        provider: next.provider,
        baseMediaUrl: effectiveMediaBase({ baseMediaUrl: next.baseMediaUrl }),
        maxFileSizeBytes: next.maxFileSizeBytes,
        maxFilesPerUpload: next.maxFilesPerUpload,
        recycleBinRetentionDays: next.recycleBinRetentionDays,
        autoPurgeRecycleBin: next.autoPurgeRecycleBin,
      },
    });
  });
  return next;
}

export async function verifyMediaStorage(kind: 'LOCAL' | 'S3'): Promise<{ ok: boolean; message: string }> {
  const settings = (await getMediaContext()).settings;
  const provider = createProviderForKind(kind, storageConfigFromSettings(settings));
  return provider.verify();
}
