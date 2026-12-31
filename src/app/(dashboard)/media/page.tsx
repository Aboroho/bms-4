import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { can } from '@/lib/auth/authorize';
import { requireUser } from '@/lib/auth/session';
import { getMediaContext } from '@/features/media/server';
import { MediaManager, type MediaCapabilities } from '@/features/media/ui/components/media-manager';

export const metadata: Metadata = { title: 'Media library' };

export default async function MediaPage({ searchParams }: { searchParams: Promise<{ folder?: string | string[]; view?: string | string[]; file?: string | string[] }> }) {
  const user = await requireUser();
  if (!can(user, 'media.read')) redirect('/overview');
  const params = await searchParams;
  const folderParam = typeof params.folder === 'string' ? params.folder.trim() : '';
  const viewParam = typeof params.view === 'string' ? params.view.trim() : '';
  // Deep-linked file preview (?folder=X&file=Y or ?file=Y): the manager
  // opens the viewer on top of the resolved folder view.
  const fileParam = typeof params.file === 'string' ? params.file.trim().slice(0, 64) : '';
  const context = await getMediaContext();
  const capabilities: MediaCapabilities = {
    canRead: can(user, 'media.read'),
    canWrite: can(user, 'media.write'),
    // Granular organization capabilities. Roles holding the legacy
    // `media.edit` umbrella keep every granular key through the catalogue's
    // dependency closure, so this surface changes nothing for them.
    canEdit: can(user, 'media.edit'),
    canRename: can(user, 'media.rename'),
    canMove: can(user, 'media.move'),
    canCopy: can(user, 'media.copy'),
    canManageFolders: can(user, 'media.folder_manage'),
    canManageMetadata: can(user, 'media.metadata.manage'),
    canManageVisibility: can(user, 'media.visibility.manage'),
    canDelete: can(user, 'media.delete'),
    canRestore: can(user, 'media.restore'),
    canPermanentDelete: can(user, 'media.permanent_delete'),
    canManageSettings: can(user, 'media.settings.manage'),
    zipExtractionEnabled:
      context.settings.allowedExtensions.map((e) => e.toLowerCase().replace(/^\./, '')).includes('zip') &&
      context.settings.allowedMimeTypes.map((m) => m.toLowerCase()).includes('application/zip'),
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
   * Breakpoints: <md the shell is immersive (no topbar, no main padding)
   * and the wrapper claims the whole visible viewport; md+ it is pb-8
   * (2rem) and the wrapper's -mt-7 cancels main's pt-7; at lg the bleed
   * margins are gone so main's pt-7 (1.75rem) counts too. The manager
   * inside then fills h-full and scrolls its panes internally at every
   * breakpoint: edge-to-edge on phones, desktop column padding kept.
   */
  return (
    /* Immersive mobile shell: below md the shell renders NO topbar/bottom
       nav and no padding, so the wrapper claims the FULL visible viewport
       (--vv-height, keyboard-aware via the shell's hook) with safe-area
       padding handled inside the manager. md+ keeps the desktop shell: the
       wrapper bleeds over <main>'s md padding (pt-7/pb-8 accounted in the
       height calc) and lg restores the padded column (pt-7 counts again:
       4rem topbar + 2rem bottom padding + 1.75rem top padding = 7.75rem). */
    <div className="mx-0 mt-0 flex h-[var(--vv-height,100dvh)] min-h-0 flex-col pb-[env(safe-area-inset-bottom)] md:-mx-6 md:-mt-7 md:h-[calc(var(--vv-height,100dvh)-6rem)] lg:mx-0 lg:mt-0 lg:h-[calc(var(--vv-height,100dvh)-7.75rem)]">
      <h1 className="sr-only">Media library</h1>
      <MediaManager
        capabilities={capabilities}
        initialFolderId={folderParam ? folderParam.slice(0, 64) : null}
        initialRecycle={viewParam === 'recycle'}
        initialRecent={viewParam === 'recent'}
        initialFileId={fileParam || null}
      />
    </div>
  );
}
