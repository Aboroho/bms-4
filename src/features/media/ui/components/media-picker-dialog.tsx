'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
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
import { uploadMediaFiles, type UploadProgressItem } from './media-upload';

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
  const [uploads, setUploads] = React.useState<UploadProgressItem[]>([]);
  const [importUrl, setImportUrl] = React.useState('');
  const [importing, setImporting] = React.useState(false);
  const [view, setView] = React.useState<MediaViewMode>('grid');
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const uploadFilesRef = React.useRef(new Map<string, File>());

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
    uploadFilesRef.current.clear();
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

  const applyUploadResults = (results: Array<{ filename: string; ok: boolean; asset?: MediaAssetDto; error?: string }>, keys: string[]) => {
    setUploads((prev) => {
      const used = new Set<number>();
      return prev.map((u) => {
        if (u.status !== 'uploading' || !keys.includes(u.key)) return u;
        const idx = results.findIndex((r, i) => !used.has(i) && r.filename === u.filename);
        if (idx < 0) return u;
        used.add(idx);
        const match = results[idx];
        return match.ok && match.asset
          ? { ...u, status: 'done' as const, progress: 100, asset: match.asset }
          : { ...u, status: 'error' as const, error: match.error ?? 'Upload failed.' };
      });
    });
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const stamp = Date.now();
    const list = Array.from(files as ArrayLike<File>);
    const items: UploadProgressItem[] = list.map((file, i) => {
      const key = `${stamp}-${i}`;
      uploadFilesRef.current.set(key, file);
      return { key, filename: file.name, progress: 0, status: 'uploading' as const };
    });
    setUploads((prev) => [...prev, ...items]);
    const results = await uploadMediaFiles(list, currentFolderId, (percent) => {
      setUploads((prev) => prev.map((u) => (u.status === 'uploading' ? { ...u, progress: percent } : u)));
    });
    applyUploadResults(results, items.map((i) => i.key));
    const failures = results.filter((r) => !r.ok);
    if (failures.length) toast.error(`${failures.length} upload${failures.length === 1 ? '' : 's'} failed — see details below.`);
    else toast.success('Upload complete.');
    void reload();
  };

  const retryUpload = async (item: UploadProgressItem) => {
    const file = uploadFilesRef.current.get(item.key);
    if (!file) {
      toast.info('Pick the file again to retry the upload.');
      fileInputRef.current?.click();
      return;
    }
    setUploads((prev) => prev.map((u) => (u.key === item.key ? { ...u, status: 'uploading' as const, progress: 0, error: undefined } : u)));
    const results = await uploadMediaFiles([file], currentFolderId, (percent) => {
      setUploads((prev) => prev.map((u) => (u.key === item.key && u.status === 'uploading' ? { ...u, progress: percent } : u)));
    });
    applyUploadResults(results, [item.key]);
    const [result] = results;
    if (result?.ok) {
      toast.success('Upload complete.');
      void reload();
    } else if (result) {
      toast.error(result.error ?? 'Upload failed.');
    }
  };

  const dismissUpload = (key: string) => {
    uploadFilesRef.current.delete(key);
    setUploads((prev) => prev.filter((u) => u.key !== key));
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
    setCurrentFolderId(folderId);
    setSelected(new Set());
    setQuery('');
    setAppliedQuery('');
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
                  void handleFiles(e.currentTarget.files);
                  e.currentTarget.value = '';
                }}
              />
              <Button type="button" size="sm" className="h-11 lg:h-9" onClick={() => fileInputRef.current?.click()}>
                <UploadCloud className="size-4" /> Upload
              </Button>
            </>
          ) : null}
        </div>

        <div className="px-4 pt-3 md:px-6">
          <MediaBreadcrumbs breadcrumbs={breadcrumbs} onNavigate={navigate} />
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
                    <div key={item.key} className="flex min-h-11 items-center gap-3 rounded-lg border p-2 text-sm">
                      <span className="min-w-0 flex-1 truncate">{item.filename}</span>
                      {item.status === 'uploading' ? (
                        <>
                          <span className="h-2 w-28 overflow-hidden rounded bg-muted">
                            <span className="block h-full bg-primary transition-[width]" style={{ width: `${item.progress}%` }} />
                          </span>
                          <span className="text-xs text-muted-foreground">{item.progress}%</span>
                        </>
                      ) : item.status === 'done' ? (
                        <span className="text-xs font-medium text-emerald-600">Done</span>
                      ) : (
                        <>
                          <span className="min-w-0 truncate text-xs text-destructive">{item.error}</span>
                          <Button type="button" variant="outline" size="sm" onClick={() => void retryUpload(item)}>
                            Retry
                          </Button>
                        </>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Dismiss ${item.filename}`}
                        onClick={() => dismissUpload(item.key)}
                      >
                        <X className="size-4" />
                      </Button>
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
