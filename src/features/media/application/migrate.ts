import 'server-only';

import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { DomainError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { getSettings, saveSettings } from '@/lib/settings';
import type { MediaContext } from './context';
import { createProviderForKind, storageConfigFromSettings } from '../infrastructure/provider-factory';
import { permanentDeleteMediaAsset } from './assets';
import { permanentDeleteMediaFolder } from './folders';

/**
 * Provider migration: copy every catalogued object to the target backend,
 * verify size + checksum, and only then update the asset rows and the
 * active-provider setting. A failure mid-copy leaves the old provider
 * active (partial copies are removed) — existing URLs keep resolving from
 * the original backend throughout.
 */
export async function migrateMediaProvider(
  user: SessionUser,
  context: MediaContext,
  targetKind: 'LOCAL' | 'S3',
): Promise<{ migrated: number; verified: number }> {
  const source = context.provider;
  if (source.kind === targetKind) {
    throw new DomainError(`The media library is already using ${targetKind === 'LOCAL' ? 'local storage' : 'S3-compatible storage'}.`, 'MEDIA_PROVIDER_UNCHANGED');
  }
  const settings = (await getSettings()).media;
  const target = createProviderForKind(targetKind, storageConfigFromSettings(settings));
  const probe = await target.verify();
  if (!probe.ok) {
    throw new DomainError(`Target storage is not ready: ${probe.message}`, 'MEDIA_PROVIDER_NOT_READY');
  }

  // Trashed assets migrate too: restoring one after the switch must work.
  const assets = await prisma.mediaAsset.findMany({
    select: { id: true, storageKey: true, sizeBytes: true, checksum: true, mimeType: true },
  });
  const copiedKeys: string[] = [];
  let verified = 0;
  try {
    for (const asset of assets) {
      const read = await source.get(asset.storageKey);
      const chunks: Buffer[] = [];
      for await (const chunk of read.body) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      await target.put(asset.storageKey, body, asset.mimeType);
      copiedKeys.push(asset.storageKey);
      const head = await target.head(asset.storageKey);
      if (!head || head.sizeBytes !== body.byteLength) {
        throw new DomainError(`Verification failed for ${asset.storageKey}: size mismatch on the target.`, 'MEDIA_MIGRATION_FAILED');
      }
      if (asset.checksum) {
        const { createHash } = await import('node:crypto');
        const digest = createHash('sha256').update(body).digest('hex');
        if (digest !== asset.checksum) {
          throw new DomainError(`Verification failed for ${asset.storageKey}: checksum mismatch.`, 'MEDIA_MIGRATION_FAILED');
        }
      }
      verified += 1;
    }
    // Empty folders exist in S3 only via markers — recreate the logical tree.
    const folders = await prisma.mediaFolder.findMany({ where: { deletedAt: null }, select: { path: true } });
    for (const folder of folders) {
      await target.createFolder(folder.path).catch(() => undefined);
    }
  } catch (error) {
    for (const key of copiedKeys) {
      await target.delete(key).catch(() => undefined);
    }
    throw error;
  }

  // Verified: flip the catalogue rows, then the active-provider setting.
  await saveSettings('media', { ...settings, provider: targetKind });
  await withTransaction(async (tx) => {
    await tx.mediaAsset.updateMany({
      data: { storageProvider: targetKind },
    });
    await recordActivity(tx, user, {
      module: 'media', action: 'PROVIDER_MIGRATED', entityType: 'MediaLibrary', entityId: targetKind, entityRef: targetKind,
      afterData: { from: source.kind, to: targetKind, migrated: assets.length, verified },
    });
  });
  return { migrated: assets.length, verified };
}

/**
 * Automatic recycle-bin purge. Only runs when the setting enables it, only
 * removes items trashed longer than the retention period, and never removes
 * a referenced file (permanent delete re-checks references server-side).
 */
export async function purgeExpiredRecycleBin(
  user: SessionUser | null,
  context: MediaContext,
): Promise<{ assets: number; folders: number; skippedReferenced: number }> {
  const { recycleBinRetentionDays, autoPurgeRecycleBin } = context.settings;
  if (!autoPurgeRecycleBin) return { assets: 0, folders: 0, skippedReferenced: 0 };
  const cutoff = new Date(Date.now() - recycleBinRetentionDays * 24 * 60 * 60 * 1000);
  let assets = 0;
  let folders = 0;
  let skippedReferenced = 0;

  const trashedAssets = await prisma.mediaAsset.findMany({
    where: { deletedAt: { not: null, lt: cutoff } },
    select: { id: true },
  });
  for (const asset of trashedAssets) {
    try {
      await permanentDeleteMediaAsset(user, context, asset.id);
      assets += 1;
    } catch {
      skippedReferenced += 1;
    }
  }
  const trashedFolders = await prisma.mediaFolder.findMany({
    where: { deletedAt: { not: null, lt: cutoff } },
    orderBy: { path: 'desc' },
    select: { id: true },
  });
  for (const folder of trashedFolders) {
    try {
      await permanentDeleteMediaFolder(user, context, folder.id);
      folders += 1;
    } catch {
      skippedReferenced += 1;
    }
  }
  return { assets, folders, skippedReferenced };
}
