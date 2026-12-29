import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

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
  /*
   * Bounded-height page (same pattern as the communications inbox): the
   * manager owns its internal scroll regions, so the page must be exactly
   * one viewport tall instead of relying on the manager guessing offsets.
   * The heights subtract the fixed dashboard chrome around <main> (Topbar
   * h-16, main's top padding, and bottom padding incl. the mobile
   * bottom-nav clearance) on every breakpoint; slight over-subtraction
   * leaves a small gap rather than a page scrollbar.
   */
  return (
    <div className="flex h-[max(22rem,calc(var(--vv-height,100dvh)-13.75rem-env(safe-area-inset-bottom,0px)))] min-h-0 flex-col sm:h-[max(22rem,calc(var(--vv-height,100dvh)-14rem-env(safe-area-inset-bottom,0px)))] md:h-[max(22rem,calc(100dvh-8rem))]">
      <h1 className="sr-only">Media library</h1>
      <MediaManager capabilities={capabilities} initialFolderId={folderParam ? folderParam.slice(0, 64) : null} initialRecycle={viewParam === 'recycle'} />
    </div>
  );
}
