'use client';

import * as React from 'react';
import { ChevronRight, FileText, Grid2x2, List, Music, Video, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MediaAssetDto, MediaFolderDto } from '../../application/context';
import {
  listMediaFolderAction,
  listMediaTreeAction,
  listRecycleBinAction,
} from '../../server/actions';

/**
 * Shared media-explorer building blocks used by BOTH the media manager
 * (full library administration) and the media picker dialog (selection
 * only). Browsing state, breadcrumbs, thumbnails and the grid/list toggle
 * live here exactly once; each surface adds its own shell, actions and
 * permissions around them. The picker never imports management actions —
 * it renders no rename/move/trash controls at all.
 */

export type MediaKindKey = 'all' | 'images' | 'documents' | 'media';
export type MediaSortKey = 'name' | 'size' | 'date' | 'type';
export type MediaSortDir = 'asc' | 'desc';
export type MediaViewMode = 'grid' | 'list';

export type MediaBreadcrumb = { id: string | null; name: string };

export type MediaRecycleEntry = {
  kind: 'asset' | 'folder';
  id: string;
  name: string;
  originalPath: string;
  deletedAt: string;
  sizeBytes: number | null;
  referenceCount: number;
};

export const MEDIA_VIEW_STORAGE_KEY = 'bms-media-view-mode';

/** Persisted grid/list preference shared by the manager and the picker. */
export function readStoredMediaView(): MediaViewMode | null {
  try {
    const stored = localStorage.getItem(MEDIA_VIEW_STORAGE_KEY);
    return stored === 'list' || stored === 'grid' ? stored : null;
  } catch {
    return null;
  }
}

export function storeMediaView(view: MediaViewMode): void {
  try {
    localStorage.setItem(MEDIA_VIEW_STORAGE_KEY, view);
  } catch {
    /* storage unavailable — the in-memory choice still applies */
  }
}

export type MediaListingParams = {
  folderId: string | null;
  kind: MediaKindKey;
  sort: MediaSortKey;
  sortDir?: MediaSortDir;
  /** Debounced/applied search text; empty means folder browsing. */
  query: string;
  recycle: boolean;
  includeTree?: boolean;
  /**
   * Called when the requested folder no longer exists (deleted/trashed
   * deep link). The manager lands on the root; without a handler the
   * failure surfaces as the listing error instead.
   */
  onFolderUnavailable?: () => void;
};

export type MediaListing = {
  folders: MediaFolderDto[];
  assets: MediaAssetDto[];
  breadcrumbs: MediaBreadcrumb[];
  tree: MediaFolderDto[];
  recycleEntries: MediaRecycleEntry[];
  loading: boolean;
  error: string | null;
  mode: 'folder' | 'search' | 'recycle';
  reload: () => Promise<void>;
};

/**
 * One listing data source for every media surface: folder contents or
 * search results from `listMediaFolderAction`, the folder tree, or the
 * recycle-bin rollup. Stale responses are dropped via a sequence guard.
 * Fetching is effect-driven from the params; `reload()` re-runs the same
 * request after mutations (upload, rename, trash, …).
 */
export function useMediaListing(params: MediaListingParams): MediaListing {
  const { folderId, kind, sort, sortDir, query, recycle, includeTree = false, onFolderUnavailable } = params;
  const [folders, setFolders] = React.useState<MediaFolderDto[]>([]);
  const [assets, setAssets] = React.useState<MediaAssetDto[]>([]);
  const [breadcrumbs, setBreadcrumbs] = React.useState<MediaBreadcrumb[]>([{ id: null, name: 'All files' }]);
  const [tree, setTree] = React.useState<MediaFolderDto[]>([]);
  const [recycleEntries, setRecycleEntries] = React.useState<MediaRecycleEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const seqRef = React.useRef(0);
  const unavailableRef = React.useRef(onFolderUnavailable);
  unavailableRef.current = onFolderUnavailable;

  const reload = React.useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    if (recycle) {
      const res = await listRecycleBinAction({});
      if (seq !== seqRef.current) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setAssets([]);
      setFolders([]);
      setRecycleEntries(res.data.entries);
      return;
    }
    const [listing, treeRes] = await Promise.all([
      listMediaFolderAction({ folderId, kind, sort, sortDir, query: query || undefined }),
      includeTree ? listMediaTreeAction({}) : Promise.resolve(null),
    ]);
    if (seq !== seqRef.current) return;
    setLoading(false);
    if (!listing.ok) {
      if (folderId && unavailableRef.current) {
        unavailableRef.current();
        return;
      }
      setError(listing.error);
      setFolders([]);
      setAssets([]);
      return;
    }
    setFolders(listing.data.folders);
    setAssets(listing.data.assets);
    if (listing.data.mode === 'folder') setBreadcrumbs(listing.data.breadcrumbs);
    if (treeRes?.ok) setTree(treeRes.data.folders);
  }, [folderId, kind, sort, sortDir, query, recycle, includeTree]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  return {
    folders,
    assets,
    breadcrumbs,
    tree,
    recycleEntries,
    loading,
    error,
    mode: recycle ? 'recycle' : query ? 'search' : 'folder',
    reload,
  };
}

/** Breadcrumb trail (or the active-search notice) shared by both surfaces. */
export function MediaBreadcrumbs({
  breadcrumbs,
  onNavigate,
  searching = false,
  query = '',
  onClearSearch,
}: {
  breadcrumbs: MediaBreadcrumb[];
  onNavigate: (folderId: string | null) => void;
  searching?: boolean;
  query?: string;
  onClearSearch?: () => void;
}) {
  if (searching) {
    return (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="truncate text-muted-foreground">
          Results for “<span className="font-medium text-foreground">{query.trim()}</span>”
        </span>
        {onClearSearch ? (
          <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onClearSearch} aria-label="Clear search">
            <X className="size-4" /> Clear
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm whitespace-nowrap">
      {breadcrumbs.map((crumb, index) => (
        <span key={`${crumb.id ?? 'root'}-${index}`} className="flex items-center gap-1">
          {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
          <button
            type="button"
            className={cn('rounded px-1 py-0.5 font-medium hover:bg-accent', index < breadcrumbs.length - 1 && 'text-muted-foreground')}
            aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
            onClick={() => onNavigate(crumb.id)}
          >
            {crumb.name}
          </button>
        </span>
      ))}
    </nav>
  );
}

/** Kind glyph for non-image media (video/audio/document). */
export function MediaKindIcon({ mimeType, className = 'size-5' }: { mimeType: string; className?: string }) {
  if (mimeType.startsWith('video/')) return <Video className={cn(className, 'text-muted-foreground')} />;
  if (mimeType.startsWith('audio/')) return <Music className={cn(className, 'text-muted-foreground')} />;
  return <FileText className={cn(className, 'text-muted-foreground')} />;
}

/** Thumbnail block for a grid tile: the image itself, or a kind glyph. */
export function MediaAssetThumb({
  asset,
  iconClassName = 'size-10',
}: {
  asset: MediaAssetDto;
  iconClassName?: string;
}) {
  return (
    <span className="relative block aspect-[4/3] overflow-hidden rounded bg-muted/40">
      {asset.mimeType.startsWith('image/') ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={asset.url} alt={asset.altText ?? asset.filename} className="size-full object-cover" loading="lazy" />
      ) : (
        <span className="flex size-full items-center justify-center">
          <MediaKindIcon mimeType={asset.mimeType} className={iconClassName} />
        </span>
      )}
    </span>
  );
}

/**
 * One discriminated model for both kinds of library item. Folders and
 * files share a namespace, a selection set and both browser views;
 * `typedId` (`folder:<id>` / `asset:<id>`) keeps the two id spaces apart
 * in selection sets, drag payloads and the clipboard.
 */
export type MediaItem =
  | { kind: 'folder'; id: string; typedId: string; folder: MediaFolderDto }
  | { kind: 'asset'; id: string; typedId: string; asset: MediaAssetDto };

export const folderTypedId = (id: string): string => `folder:${id}`;
export const assetTypedId = (id: string): string => `asset:${id}`;
export const toFolderItem = (folder: MediaFolderDto): MediaItem => ({ kind: 'folder', id: folder.id, typedId: folderTypedId(folder.id), folder });
export const toAssetItem = (asset: MediaAssetDto): MediaItem => ({ kind: 'asset', id: asset.id, typedId: assetTypedId(asset.id), asset });
export const mediaItemName = (item: MediaItem): string => (item.kind === 'folder' ? item.folder.name : item.asset.filename);

/** Persisted grid/list switch shared by the manager and the picker. */
export function MediaViewToggle({
  view,
  onChange,
  touchTargets = false,
}: {
  view: MediaViewMode;
  onChange: (view: MediaViewMode) => void;
  touchTargets?: boolean;
}) {
  const buttonClass = touchTargets ? 'size-11 lg:size-9' : undefined;
  return (
    <div className="flex items-center gap-1" role="group" aria-label="View mode">
      <Button
        type="button"
        variant={view === 'grid' ? 'secondary' : 'ghost'}
        size="icon-sm"
        className={buttonClass}
        onClick={() => onChange('grid')}
        aria-label="Grid view"
        aria-pressed={view === 'grid'}
      >
        <Grid2x2 className="size-4" />
      </Button>
      <Button
        type="button"
        variant={view === 'list' ? 'secondary' : 'ghost'}
        size="icon-sm"
        className={buttonClass}
        onClick={() => onChange('list')}
        aria-label="List view"
        aria-pressed={view === 'list'}
      >
        <List className="size-4" />
      </Button>
    </div>
  );
}
