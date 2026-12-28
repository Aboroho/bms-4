'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
  Check,
  ChevronRight,
  FileText,
  Folder as FolderIcon,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  RefreshCw,
  Search,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FullScreenDialog } from '@/components/shared/fullscreen-dialog';
import { cn } from '@/lib/utils';
import {
  getMediaCapabilitiesAction,
  importMediaFromUrlAction,
  listMediaFolderAction,
} from '../../server/actions';
import type { MediaAssetDto, MediaFolderDto } from '../../application/context';
import { formatSize } from './media-viewer';
import { uploadMediaFiles, type UploadProgressItem } from './media-upload';

export type MediaPickerKind = 'all' | 'images' | 'documents' | 'media';

type Capabilities = {
  canWrite: boolean;
  maxFilesPerUpload: number;
  maxFileSizeBytes: number;
  allowedExtensions: string[];
};

/**
 * The central media picker. Replaces every ad-hoc upload control: browse
 * the shared library by folder or search, select existing files, upload new
 * ones (media.write), or import an external URL into the library (server-
 * side SSRF-guarded). Selection returns canonical media URLs; asset URLs
 * are the same strings the database already stores.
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
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [folders, setFolders] = React.useState<MediaFolderDto[]>([]);
  const [assets, setAssets] = React.useState<MediaAssetDto[]>([]);
  const [currentFolderId, setCurrentFolderId] = React.useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = React.useState<Array<{ id: string | null; name: string }>>([{ id: null, name: 'All files' }]);
  const [query, setQuery] = React.useState('');
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [capabilities, setCapabilities] = React.useState<Capabilities | null>(null);
  const [uploads, setUploads] = React.useState<UploadProgressItem[]>([]);
  const [importUrl, setImportUrl] = React.useState('');
  const [importing, setImporting] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback(async (folderId: string | null, search: string) => {
    setLoading(true);
    setError(null);
    const result = await listMediaFolderAction({
      folderId,
      kind,
      query: search.trim() || undefined,
      sort: 'name',
    });
    setLoading(false);
    if (!result.ok) {
      setError(result.error);
      setFolders([]);
      setAssets([]);
      return;
    }
    setFolders(result.data.folders);
    setAssets(result.data.assets);
    if (result.data.mode === 'folder') {
      setBreadcrumbs(result.data.breadcrumbs);
    }
  }, [kind]);

  React.useEffect(() => {
    if (!open) return;
    setSelected(new Set());
    setQuery('');
    setCurrentFolderId(null);
    void load(null, '');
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
  }, [open, load]);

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

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const items: UploadProgressItem[] = Array.from(files).map((file, i) => ({
      key: `${Date.now()}-${i}`,
      filename: file.name,
      progress: 0,
      status: 'uploading',
    }));
    setUploads((prev) => [...prev, ...items]);
    const results = await uploadMediaFiles(Array.from(files), currentFolderId, (percent) => {
      setUploads((prev) => prev.map((u) => (u.status === 'uploading' ? { ...u, progress: percent } : u)));
    });
    setUploads((prev) =>
      prev.map((u) => {
        const match = results.find((r) => r.filename === u.filename && u.status === 'uploading');
        if (!match) return u;
        return match.ok
          ? { ...u, status: 'done' as const, progress: 100, asset: match.asset }
          : { ...u, status: 'error' as const, error: match.error };
      }),
    );
    const failures = results.filter((r) => !r.ok);
    if (failures.length) toast.error(`${failures.length} upload${failures.length === 1 ? '' : 's'} failed — see details below.`);
    else toast.success('Upload complete.');
    void load(currentFolderId, query);
  };

  const retryUpload = async (item: UploadProgressItem) => {
    void item;
    toast.info('Pick the file again to retry the upload.');
    fileInputRef.current?.click();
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
    void load(currentFolderId, query);
  };

  const navigate = (folderId: string | null) => {
    setCurrentFolderId(folderId);
    setSelected(new Set());
    setQuery('');
    void load(folderId, '');
  };

  const acceptAttr = kind === 'images' ? 'image/*' : undefined;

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
                if (e.key === 'Enter') void load(currentFolderId, query);
              }}
              placeholder="Search the library…"
              className="pl-8"
              aria-label="Search media library"
            />
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void load(currentFolderId, query)} disabled={loading}>
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} /> Search
          </Button>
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
              <Button type="button" size="sm" onClick={() => fileInputRef.current?.click()}>
                <UploadCloud className="size-4" /> Upload
              </Button>
            </>
          ) : null}
        </div>

        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 px-4 pt-3 text-sm md:px-6">
          {breadcrumbs.map((crumb, index) => (
            <span key={`${crumb.id ?? 'root'}-${index}`} className="flex items-center gap-1">
              {index > 0 ? <ChevronRight className="size-3.5 text-muted-foreground" /> : null}
              <button
                type="button"
                className={cn('rounded px-1 py-0.5 font-medium hover:bg-accent', index === breadcrumbs.length - 1 && 'text-foreground', index < breadcrumbs.length - 1 && 'text-muted-foreground')}
                onClick={() => navigate(crumb.id)}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 md:px-6">
          {error ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">{error}</div>
          ) : loading ? (
            <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading the library…
            </div>
          ) : (
            <>
              {folders.length > 0 && !query.trim() ? (
                <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                  {folders.map((folder) => (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => navigate(folder.id)}
                      className="flex items-center gap-2 rounded-lg border p-3 text-left transition-colors hover:bg-accent"
                    >
                      <FolderIcon className="size-5 shrink-0 text-amber-500" />
                      <span className="min-w-0 truncate text-sm font-medium">{folder.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {assets.length === 0 && folders.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  {query.trim() ? `No files match “${query.trim()}”.` : 'This folder is empty. Upload a file to get started.'}
                </div>
              ) : (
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
                          <span className="relative block aspect-[4/3] overflow-hidden rounded bg-muted/40">
                            {asset.mimeType.startsWith('image/') ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={asset.url} alt={asset.altText ?? asset.filename} className="size-full object-cover" loading="lazy" />
                            ) : (
                              <span className="flex size-full items-center justify-center">
                                <KindIcon asset={asset} />
                              </span>
                            )}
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
              )}

              {uploads.length > 0 ? (
                <div className="mt-4 space-y-2" aria-label="Upload progress">
                  {uploads.map((item) => (
                    <div key={item.key} className="flex items-center gap-3 rounded-lg border p-2 text-sm">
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
                        onClick={() => setUploads((prev) => prev.filter((u) => u.key !== item.key))}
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
                    />
                    <p className="text-xs text-muted-foreground">The file is downloaded into the library after safety checks — external links are not stored directly.</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => void handleImport()} disabled={importing || !importUrl.trim()}>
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
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={confirm} disabled={selectedAssets.length === 0}>
            Use {multiple ? `${selectedAssets.length} file${selectedAssets.length === 1 ? '' : 's'}` : 'image'}
          </Button>
        </div>
      </div>
    </FullScreenDialog>
  );
}

function KindIcon({ asset }: { asset: MediaAssetDto }) {
  if (asset.mimeType.startsWith('video/')) return <Video className="size-8 text-muted-foreground" />;
  if (asset.mimeType.startsWith('audio/')) return <Music className="size-8 text-muted-foreground" />;
  if (asset.mimeType.startsWith('image/')) return <ImageIcon className="size-8 text-muted-foreground" />;
  return <FileText className="size-8 text-muted-foreground" />;
}
