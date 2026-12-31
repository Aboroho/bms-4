'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Check,
  Folder as FolderIcon,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  UploadCloud,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { cn } from '@/lib/utils';
import {
  getMediaCapabilitiesAction,
  importMediaFromUrlAction,
} from '../../server/actions';
import type { MediaAssetDto } from '../../application/context';
import {
  MediaAssetThumb,
  MediaBreadcrumbs,
  MediaViewToggle,
  readStoredMediaView,
  storeMediaView,
  useMediaListing,
  type MediaKindKey,
  type MediaViewMode,
} from './media-explorer';
import { formatSize } from './media-viewer';
import { createUploadQueue, type QueueItem } from './media-upload-queue';

export type MediaPickerKind = MediaKindKey;

type Capabilities = {
  canWrite: boolean;
  maxFilesPerUpload: number;
  maxFileSizeBytes: number;
  allowedExtensions: string[];
};

/**
 * The central media picker. Replaces every ad-hoc upload control: browse
 * the shared library by folder or search, select existing files, upload
 * new ones (media.write), or import an external URL into the library
 * (server-side SSRF-guarded). Selection returns canonical media URLs; asset
 * URLs are the same strings the database already stores.
 *
 * Built on the same explorer blocks as the media manager (`useMediaListing`,
 * `MediaBreadcrumbs`, `MediaAssetThumb`, `MediaViewToggle`) but deliberately
 * exposes NO management actions — no rename/move/copy/trash is reachable
 * from a selection surface; the server re-checks `media.write` for uploads
 * regardless of what this shell renders.
 */
export function MediaPickerDialog({
  open,
  onOpenChange,
  multiple,
  kind = 'images',
  title = 'Choose from media library',
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  multiple: boolean;
  kind?: MediaPickerKind;
  title?: string;
  onSelect: (urls: string[]) => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [currentFolderId, setCurrentFolderId] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState('');
  const [appliedQuery, setAppliedQuery] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [capabilities, setCapabilities] = React.useState<Capabilities | null>(null);
  const [uploads, setUploads] = React.useState<QueueItem[]>([]);
  const [importUrl, setImportUrl] = React.useState('');
  const [importing, setImporting] = React.useState(false);
  const [view, setView] = React.useState<MediaViewMode>('grid');
  // Picker-scoped folder history: Back walks the PICKED folders first and
  // only closes the dialog once the picker is back at its root.
  const [folderHistory, setFolderHistory] = React.useState<string[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const uploadTargetRef = React.useRef<string | null>(null);

  const { folders, assets, breadcrumbs, loading, error: listingError, reload } = useMediaListing({
    folderId: currentFolderId,
    kind,
    sort: 'name',
    query: appliedQuery,
    recycle: false,
  });

  const shownError = error ?? listingError;

  React.useEffect(() => {
    const stored = readStoredMediaView();
    if (stored) setView(stored);
  }, []);

  const changeView = (next: MediaViewMode) => {
    setView(next);
    storeMediaView(next);
  };

  // Reset browsing state only on the closed→open transition. NOT on
  // `reload` identity: the hook recreates it whenever folderId/query
  // change, so depending on it would snap the picker back to the root
  // folder the moment the user navigates into a folder.
  // One per-file upload queue for the picker's lifetime; its rows (with
  // per-file progress, per-file cancel and retry against the ORIGINAL
  // destination) persist while the user browses folders.
  const queueRef = React.useRef<ReturnType<typeof createUploadQueue> | null>(null);
  /*
   * Same latest-ref contract as the manager: the queue outlives folder
   * navigation inside the picker, so its batch-complete refresh must call
   * the CURRENT `reload`, never the mount-time closure (which would
   * refresh the browse-start folder instead of the one the user is in).
   */
  const reloadRef = React.useRef<() => Promise<void>>(reload);
  reloadRef.current = reload;
  if (!queueRef.current) {
    queueRef.current = createUploadQueue({
      concurrency: 3,
      onUpdate: (items) => setUploads(items),
      onBatchComplete: (batch) => {
        if (batch.failed > 0) toast.warning(`Upload finished with ${batch.failed} failure${batch.failed === 1 ? '' : 's'} — retry below.`);
        else toast.success(`Uploaded ${batch.done} file${batch.done === 1 ? '' : 's'}.`);
        void reloadRef.current();
      },
    });
  }
  const uploadQueue = queueRef.current;

  const wasOpenRef = React.useRef(false);
  React.useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setSelected(new Set());
    setQuery('');
    setAppliedQuery('');
    setError(null);
    setCurrentFolderId(null);
    setFolderHistory([]);
    setUploads([]);
    void getMediaCapabilitiesAction({}).then((res) => {
      if (res.ok) {
        setCapabilities({
          canWrite: res.data.canWrite,
          maxFilesPerUpload: res.data.maxFilesPerUpload,
          maxFileSizeBytes: res.data.maxFileSizeBytes,
          allowedExtensions: res.data.allowedExtensions,
        });
      }
    });
  }, [open]);

  const toggleSelect = (asset: MediaAssetDto) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!multiple) {
        next.clear();
        next.add(asset.id);
        return next;
      }
      if (next.has(asset.id)) next.delete(asset.id);
      else next.add(asset.id);
      return next;
    });
  };

  const selectedAssets = assets.filter((a) => selected.has(a.id));

  const confirm = () => {
    if (selectedAssets.length === 0) return;
    onSelect(selectedAssets.map((a) => a.url));
    onOpenChange(false);
  };

  /** Uploads land in the folder the user was browsing at enqueue time. */
  const handleFiles = (files: FileList | File[] | null) => {
    if (!files || files.length === 0 || !capabilities?.canWrite) return;
    const list = Array.from(files as ArrayLike<File>).map((file) => ({ file, relativePath: '' }));
    uploadQueue.enqueue(list, currentFolderId);
  };

  /** Retry keeps the item's ORIGINAL destination (captured at enqueue). */
  const retryUpload = (item: QueueItem) => {
    uploadQueue.retry(item.key);
  };

  const dismissUpload = (key: string) => {
    uploadQueue.dismiss(key);
  };

  const handleImport = async () => {
    const url = importUrl.trim();
    if (!url) return;
    setImporting(true);
    const result = await importMediaFromUrlAction({ url, folderId: currentFolderId });
    setImporting(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    setImportUrl('');
    toast.success('Imported into the media library.');
    void reload();
  };

  const navigate = (folderId: string | null) => {
    setFolderHistory((prev) => {
      if (folderId === null) return [];
      if (prev[prev.length - 1] === folderId) return prev;
      return [...prev, folderId];
    });
    setCurrentFolderId(folderId);
    setSelected(new Set());
    setQuery('');
    setAppliedQuery('');
  };

  /**
   * Picker Back: walks the picked folders first (last visited folder ←
   * … ← root) and only CLOSES the picker once the browse stack is back at
   * its root — never exits the app underneath.
   */
  const pickerBack = () => {
    setFolderHistory((prev) => {
      if (prev.length === 0) {
        onOpenChange(false);
        return prev;
      }
      const next = prev.slice(0, -1);
      const target = next[next.length - 1] ?? null;
      setSelected(new Set());
      setQuery('');
      setAppliedQuery('');
      setCurrentFolderId(target);
      return next;
    });
  };

  const applySearch = () => setAppliedQuery(query.trim());

  const acceptAttr = kind === 'images' ? 'image/*' : undefined;
  const searching = appliedQuery.length > 0;

  return (
    <FullScreenDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={
        multiple
          ? 'Select one or more files. Uploads go straight into the shared media library.'
          : 'Select a file, or upload a new one into the library.'
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 md:px-6">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applySearch();
              }}
              placeholder="Search the library…"
              className="h-11 pl-8 lg:h-9"
              aria-label="Search media library"
            />
          </div>
          <Button type="button" variant="outline" size="sm" className="h-11 lg:h-9" onClick={applySearch} disabled={loading}>
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} /> Search
          </Button>
          <MediaViewToggle view={view} onChange={changeView} touchTargets />
          {capabilities?.canWrite ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={acceptAttr}
                className="sr-only"
                aria-hidden
                tabIndex={-1}
                onChange={(e) => {
                  const dest = uploadTargetRef.current;
                  uploadTargetRef.current = null;
                  // Uploads land in the folder browsed when the chooser was
                  // opened (never whatever folder is visible later).
                  handleFiles(e.currentTarget.files);
                  void dest;
                  e.currentTarget.value = '';
                }}
              />
              <Button
                type="button"
                size="sm"
                className="h-11 lg:h-9"
                onClick={() => {
                  uploadTargetRef.current = currentFolderId;
                  fileInputRef.current?.click();
                }}
              >
                <UploadCloud className="size-4" /> Upload
              </Button>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-2 px-4 pt-3 md:px-6">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-11 lg:size-9 shrink-0"
            aria-label={folderHistory.length > 0 ? 'Back to the previous folder' : 'Close the picker'}
            onClick={pickerBack}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <MediaBreadcrumbs breadcrumbs={breadcrumbs} onNavigate={navigate} />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-6">
          {shownError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">{shownError}</div>
          ) : loading ? (
            <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading the library…
            </div>
          ) : (
            <>
              {folders.length > 0 && !searching ? (
                view === 'grid' ? (
                  <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    {folders.map((folder) => (
                      <button
                        key={folder.id}
                        type="button"
                        onClick={() => navigate(folder.id)}
                        className="flex min-h-11 items-center gap-2 rounded-lg border p-3 text-left transition-colors hover:bg-accent"
                      >
                        <FolderIcon className="size-5 shrink-0 text-amber-500" />
                        <span className="min-w-0 truncate text-sm font-medium">{folder.name}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <ul className="mb-4 divide-y rounded-lg border" aria-label="Folders">
                    {folders.map((folder) => (
                      <li key={folder.id}>
                        <button
                          type="button"
                          onClick={() => navigate(folder.id)}
                          className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent"
                        >
                          <FolderIcon className="size-5 shrink-0 text-amber-500" />
                          <span className="min-w-0 truncate text-sm font-medium">{folder.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}

              {assets.length === 0 && folders.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  {searching ? `No files match “${appliedQuery.trim()}”.` : 'This folder is empty. Upload a file to get started.'}
                </div>
              ) : view === 'grid' ? (
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="listbox" aria-label="Media files" aria-multiselectable={multiple}>
                  {assets.map((asset) => {
                    const isSelected = selected.has(asset.id);
                    return (
                      <li key={asset.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => toggleSelect(asset)}
                          className={cn(
                            'group w-full rounded-lg border p-2 text-left transition-colors hover:bg-accent',
                            isSelected && 'border-primary ring-1 ring-primary',
                          )}
                        >
                          <span className="relative block">
                            <MediaAssetThumb asset={asset} iconClassName="size-8" />
                            {isSelected ? (
                              <span className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                <Check className="size-3.5" />
                              </span>
                            ) : null}
                          </span>
                          <span className="mt-1.5 block truncate text-xs font-medium">{asset.filename}</span>
                          <span className="block text-xs text-muted-foreground">
                            {formatSize(asset.sizeBytes)}
                            {asset.referenceCount > 0 ? ` · used by ${asset.referenceCount}` : ''}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <ul className="divide-y rounded-lg border" role="listbox" aria-label="Media files" aria-multiselectable={multiple}>
                  {assets.map((asset) => {
                    const isSelected = selected.has(asset.id);
                    return (
                      <li key={asset.id}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => toggleSelect(asset)}
                          className={cn(
                            'flex min-h-11 w-full items-center gap-3 px-2 py-2 text-left transition-colors hover:bg-accent',
                            isSelected && 'bg-primary/5 ring-1 ring-primary ring-inset',
                          )}
                        >
                          <span className="block w-16 shrink-0">
                            <MediaAssetThumb asset={asset} iconClassName="size-6" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{asset.filename}</span>
                            <span className="block text-xs text-muted-foreground">
                              {formatSize(asset.sizeBytes)}
                              {asset.referenceCount > 0 ? ` · used by ${asset.referenceCount}` : ''}
                            </span>
                          </span>
                          {isSelected ? (
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                              <Check className="size-3.5" />
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {uploads.length > 0 ? (
                <div className="mt-4 space-y-2" aria-label="Upload progress">
                  {uploads.map((item) => (
                    <div key={item.key} className="flex min-h-11 items-center gap-3 rounded-lg border p-2 text-sm" data-status={item.status}>
                      <span className="min-w-0 flex-1 truncate">{item.filename}</span>
                      {item.status === 'uploading' || item.status === 'queued' ? (
                        <>
                          <span className="h-2 w-28 overflow-hidden rounded bg-muted">
                            <span className="block h-full bg-primary transition-[width]" style={{ width: `${item.status === 'queued' ? 0 : item.progress}%` }} />
                          </span>
                          <span className="text-xs text-muted-foreground">{item.status === 'queued' ? '…' : `${item.progress}%`}</span>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Cancel ${item.filename}`} onClick={() => uploadQueue.cancel(item.key)}>
                            <X className="size-4" />
                          </Button>
                        </>
                      ) : item.status === 'done' ? (
                        <span className="text-xs font-medium text-emerald-600">Done</span>
                      ) : item.status === 'cancelled' ? (
                        <span className="text-xs text-muted-foreground">Cancelled</span>
                      ) : (
                        <>
                          <span className="min-w-0 truncate text-xs text-destructive">{item.error}</span>
                          <Button type="button" variant="outline" size="sm" onClick={() => retryUpload(item)}>
                            Retry
                          </Button>
                        </>
                      )}
                      {item.status !== 'uploading' && item.status !== 'queued' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Dismiss ${item.filename}`}
                          onClick={() => dismissUpload(item.key)}
                        >
                          <X className="size-4" />
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {capabilities?.canWrite ? (
                <div className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-dashed p-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <label htmlFor="media-picker-import-url" className="text-sm font-medium">Import from URL</label>
                    <Input
                      id="media-picker-import-url"
                      value={importUrl}
                      onChange={(e) => setImportUrl(e.target.value)}
                      placeholder="https://example.com/photo.jpg"
                      inputMode="url"
                      className="h-11 lg:h-9"
                    />
                    <p className="text-xs text-muted-foreground">The file is downloaded into the library after safety checks — external links are not stored directly.</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="h-11 lg:h-9" onClick={() => void handleImport()} disabled={importing || !importUrl.trim()}>
                    {importing ? <Loader2 className="size-4 animate-spin" /> : <Link2 className="size-4" />} Import
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="flex items-center gap-2 border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" aria-live="polite">
            {selectedAssets.length > 0 ? `${selectedAssets.length} selected` : multiple ? 'Nothing selected' : 'Select a file'}
          </span>
          {selectedAssets.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" className="h-11 lg:h-9" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" className="h-11 lg:h-9" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" className="h-11 lg:h-9" onClick={confirm} disabled={selectedAssets.length === 0}>
            Use {multiple ? `${selectedAssets.length} file${selectedAssets.length === 1 ? '' : 's'}` : 'image'}
          </Button>
        </div>
      </div>
    </FullScreenDialog>
  );
}
