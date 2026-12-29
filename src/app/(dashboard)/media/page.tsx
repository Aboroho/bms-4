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
   * The page owns its height. The AppShell root is min-height based, so a
   * bare flex-1/min-h-0 chain would size to CONTENT (the browser pane
   * would grow the document instead of scrolling internally). Instead the
   * wrapper claims a definite viewport-derived height: visible-viewport
   * height (--vv-height, published by the shell; 100dvh fallback) minus
   * the h-16 topbar and <main>'s padding, plus this wrapper's negative
   * top margin (the bleed already cancels main's top padding below lg).
   * Breakpoints: <md main bottom padding is the mobile bottom-nav +
   * FAB clearance vars; md+ it is pb-8 (2rem); at lg the bleed margin is
   * gone so main's pt-7 (1.75rem) counts too. The manager inside then
   * fills h-full and scrolls its panes internally at every breakpoint.
   * On phones the manager goes edge-to-edge inside the content region by
   * cancelling <main>'s padding; on desktop it keeps the padded column.
   */
  return (
    <div className="-mx-4 -mt-4 flex h-[calc(var(--vv-height,100dvh)-4rem-var(--mobile-bottom-nav-height,0px)-var(--mobile-fab-clearance,0px))] min-h-0 flex-col sm:-mx-6 sm:-mt-7 md:h-[calc(var(--vv-height,100dvh)-6rem)] lg:mx-0 lg:mt-0 lg:h-[calc(var(--vv-height,100dvh)-7.75rem)]">
      <h1 className="sr-only">Media library</h1>
      <MediaManager capabilities={capabilities} initialFolderId={folderParam ? folderParam.slice(0, 64) : null} initialRecycle={viewParam === 'recycle'} initialRecent={viewParam === 'recent'} />
    </div>
  );
}
