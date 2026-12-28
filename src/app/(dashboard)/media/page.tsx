import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { can } from '@/lib/auth/authorize';
import { requireUser } from '@/lib/auth/session';
import { getMediaContext } from '@/features/media/server';
import { MediaManager, type MediaCapabilities } from '@/features/media/ui/components/media-manager';

export const metadata: Metadata = { title: 'Media library' };

export default async function MediaPage({ searchParams }: { searchParams: Promise<{ folder?: string | string[]; view?: string | string[] }> }) {
  const user = await requireUser();
  if (!can(user, 'media.read')) redirect('/overview');
  const params = await searchParams;
  const folderParam = typeof params.folder === 'string' ? params.folder.trim() : '';
  const viewParam = typeof params.view === 'string' ? params.view.trim() : '';
  const context = await getMediaContext();
  const capabilities: MediaCapabilities = {
    canRead: can(user, 'media.read'),
    canWrite: can(user, 'media.write'),
    canEdit: can(user, 'media.edit'),
    canDelete: can(user, 'media.delete'),
    canRestore: can(user, 'media.restore'),
    canPermanentDelete: can(user, 'media.permanent_delete'),
    canManageSettings: can(user, 'media.settings.manage'),
    maxFileSizeBytes: context.settings.maxFileSizeBytes,
    maxFilesPerUpload: context.settings.maxFilesPerUpload,
  };
  return (
    <div className="space-y-5">
      <PageHeader
        title="Media library"
        description="One shared library for every product image, branding asset and document in BMS. Files are stored on the configured backend; URLs never change when the backend does."
      />
      <MediaManager capabilities={capabilities} initialFolderId={folderParam ? folderParam.slice(0, 64) : null} initialRecycle={viewParam === 'recycle'} />
    </div>
  );
}
