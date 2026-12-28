'use client';

import * as React from 'react';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Grid2x2,
  Link2,
  List,
  Loader2,
  MoreHorizontal,
  MoveRight,
  Music,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UploadCloud,
  Video,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DraggableBottomSheet } from '@/components/shared/draggable-bottom-sheet';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { cn } from '@/lib/utils';
import type { MediaAssetDto, MediaFolderDto } from '../../application/context';
import {
  copyMediaAssetsAction,
  copyMediaFolderAction,
  createMediaFolderAction,
  emptyRecycleBinAction,
  getMediaAssetAction,
  listMediaFolderAction,
  listMediaTreeAction,
  listRecycleBinAction,
  moveMediaAssetsAction,
  moveMediaFolderAction,
  permanentDeleteMediaAssetsAction,
  permanentDeleteMediaFoldersAction,
  renameMediaAssetAction,
  renameMediaFolderAction,
  restoreMediaAction,
  trashMediaAssetsAction,
  trashMediaFoldersAction,
  updateMediaAssetMetadataAction,
} from '../../server/actions';
import { formatSize, MediaViewer } from './media-viewer';
import { uploadMediaFiles, type UploadProgressItem } from './media-upload';

export type MediaCapabilities = {
  canRead: boolean;
  canWrite: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canRestore: boolean;
  canPermanentDelete: boolean;
  canManageSettings: boolean;
  maxFileSizeBytes: number;
  maxFilesPerUpload: number;
};

type SortKey = 'name' | 'size' | 'date' | 'type';
type KindKey = 'all' | 'images' | 'documents' | 'media';

type RenameTarget = { kind: 'asset'; asset: MediaAssetDto } | { kind: 'folder'; folder: MediaFolderDto } | null;
type MoveCopyTarget =
  | { mode: 'move-assets' | 'copy-assets'; assetIds: string[] }
  | { mode: 'move-folder' | 'copy-folder'; folderId: string }
  | null;

/**
 * The media library surface. Desktop is a three-pane file manager (folder
 * tree, browser, inspector); phones get a purpose-built single-column
 * browser with breadcrumb navigation, compact cards and a bottom-sheet
 * action menu — not a squeezed desktop grid.
 */
export function MediaManager({ capabilities }: { capabilities: MediaCapabilities }) {
  const isMobile = useIsMobile();
  const [folderId, setFolderId] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState('');
  const [kind, setKind] = React.useState<KindKey>('all');
  const [sort, setSort] = React.useState<SortKey>('name');
  const [view, setView] = React.useState<'grid' | 'list'>('grid');
  const [recycle, setRecycle] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [folders, setFolders] = React.useState<MediaFolderDto[]>([]);
  const [assets, setAssets] = React.useState<MediaAssetDto[]>([]);
  const [tree, setTree] = React.useState<MediaFolderDto[]>([]);
  const [breadcrumbs, setBreadcrumbs] = React.useState<Array<{ id: string | null; name: string }>>([{ id: null, name: 'All files' }]);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [detail, setDetail] = React.useState<{ asset: MediaAssetDto; references: Array<{ label: string; detail: string }>; folderPath: string } | null>(null);
  const [viewer, setViewer] = React.useState<MediaAssetDto | null>(null);
  const [uploads, setUploads] = React.useState<UploadProgressItem[]>([]);
  const [renameTarget, setRenameTarget] = React.useState<RenameTarget>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [moveCopyTarget, setMoveCopyTarget] = React.useState<MoveCopyTarget>(null);
  const [moveCopyDest, setMoveCopyDest] = React.useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [confirmDelete, setConfirmDelete] = React.useState<null | { assets: string[]; folders: string[] }>(null);
  const [confirmPermanent, setConfirmPermanent] = React.useState<null | { assets: string[]; folders: string[] }>(null);
  const [confirmEmptyBin, setConfirmEmptyBin] = React.useState(false);
  const [mobileActionsFor, setMobileActionsFor] = React.useState<MediaAssetDto | null>(null);
  const [dragOver, setDragOver] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const mobileFileInputRef = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    if (recycle) {
      const res = await listRecycleBinAction({});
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
      listMediaFolderAction({ folderId, kind, sort, query: query.trim() || undefined }),
      listMediaTreeAction({}),
    ]);
    setLoading(false);
    if (!listing.ok) {
      setError(listing.error);
      return;
    }
    setFolders(listing.data.folders);
    setAssets(listing.data.assets);
    if (listing.data.mode === 'folder') setBreadcrumbs(listing.data.breadcrumbs);
    if (treeRes.ok) setTree(treeRes.data.folders);
  }, [folderId, kind, sort, query, recycle]);

  const [recycleEntries, setRecycleEntries] = React.useState<Array<{ kind: 'asset' | 'folder'; id: string; name: string; originalPath: string; deletedAt: string; sizeBytes: number | null; referenceCount: number }>>([]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    setSelected(new Set());
    setDetail(null);
  }, [folderId, recycle]);

  const run = async (label: string, action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    const res = await action();
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error ?? `${label} failed.`);
      return false;
    }
    return true;
  };

  const openDetail = async (asset: MediaAssetDto) => {
    const res = await getMediaAssetAction({ assetId: asset.id });
    if (res.ok) setDetail(res.data);
    else toast.error(res.error);
  };

  const selectAsset = (asset: MediaAssetDto) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(asset.id)) next.delete(asset.id);
      else next.add(asset.id);
      return next;
    });
    void openDetail(asset);
  };

  const navigate = (id: string | null) => {
    setFolderId(id);
    setQuery('');
    setRecycle(false);
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files as ArrayLike<File>);
    const items: UploadProgressItem[] = list.map((f, i) => ({ key: `${Date.now()}-${i}`, filename: f.name, progress: 0, status: 'uploading' }));
    setUploads((prev) => [...prev, ...items]);
    const results = await uploadMediaFiles(list, folderId, (percent) => {
      setUploads((prev) => prev.map((u) => (u.status === 'uploading' ? { ...u, progress: percent } : u)));
    });
    setUploads((prev) =>
      prev.map((u) => {
        const match = results.find((r) => r.filename === u.filename && u.status === 'uploading');
        if (!match) return u;
        return match.ok ? { ...u, status: 'done' as const, progress: 100, asset: match.asset } : { ...u, status: 'error' as const, error: match.error };
      }),
    );
    const failures = results.filter((r) => !r.ok);
    if (failures.length) toast.error(`${failures.length} upload${failures.length === 1 ? '' : 's'} failed.`);
    else toast.success('Upload complete.');
    void load();
  };

  const doRename = async () => {
    if (!renameTarget) return;
    const ok = await run('Rename', async () => {
      if (renameTarget.kind === 'asset') return renameMediaAssetAction({ assetId: renameTarget.asset.id, filename: renameDraft });
      return renameMediaFolderAction({ folderId: renameTarget.folder.id, name: renameDraft });
    });
    if (ok) {
      toast.success('Renamed.');
      setRenameTarget(null);
      void load();
    }
  };

  const doMoveCopy = async () => {
    if (!moveCopyTarget) return;
    const ok = await run('Operation', async () => {
      switch (moveCopyTarget.mode) {
        case 'move-assets':
          return moveMediaAssetsAction({ assetIds: moveCopyTarget.assetIds, folderId: moveCopyDest });
        case 'copy-assets':
          return copyMediaAssetsAction({ assetIds: moveCopyTarget.assetIds, folderId: moveCopyDest });
        case 'move-folder':
          return moveMediaFolderAction({ folderId: moveCopyTarget.folderId, parentId: moveCopyDest });
        case 'copy-folder':
          return copyMediaFolderAction({ folderId: moveCopyTarget.folderId, parentId: moveCopyDest });
      }
    });
    if (ok) {
      toast.success('Done.');
      setMoveCopyTarget(null);
      setSelected(new Set());
      void load();
    }
  };

  const doCreateFolder = async () => {
    const ok = await run('Create folder', () => createMediaFolderAction({ name: newFolderName, parentId: folderId }));
    if (ok) {
      toast.success('Folder created.');
      setNewFolderOpen(false);
      setNewFolderName('');
      void load();
    }
  };

  const doTrash = async () => {
    if (!confirmDelete) return;
    let ok = true;
    if (confirmDelete.assets.length) ok = await run('Delete', () => trashMediaAssetsAction({ assetIds: confirmDelete.assets }));
    if (ok && confirmDelete.folders.length) ok = await run('Delete', () => trashMediaFoldersAction({ folderIds: confirmDelete.folders }));
    if (ok) {
      toast.success('Moved to the recycle bin.');
      setConfirmDelete(null);
      setSelected(new Set());
      setDetail(null);
      void load();
    }
  };

  const doPermanent = async () => {
    if (!confirmPermanent) return;
    let ok = true;
    if (confirmPermanent.assets.length) ok = await run('Delete permanently', () => permanentDeleteMediaAssetsAction({ assetIds: confirmPermanent.assets }));
    if (ok && confirmPermanent.folders.length) ok = await run('Delete permanently', () => permanentDeleteMediaFoldersAction({ folderIds: confirmPermanent.folders }));
    if (ok) {
      toast.success('Permanently deleted.');
      setConfirmPermanent(null);
      setSelected(new Set());
      setDetail(null);
      void load();
    }
  };

  const copyUrl = async (asset: MediaAssetDto) => {
    try {
      await navigator.clipboard.writeText(new URL(asset.url, window.location.origin).toString());
      toast.success('Media URL copied.');
    } catch {
      toast.error('Could not copy the URL.');
    }
  };

  const detailAsset = detail?.asset ?? null;
  const selectedAssets = assets.filter((a) => selected.has(a.id));

  const assetActions = (asset: MediaAssetDto) => (
    <>
      <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => { setViewer(asset); setMobileActionsFor(null); }}>
        <Eye className="size-4" /> Preview
      </Button>
      <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => void copyUrl(asset)}>
        <Link2 className="size-4" /> Copy URL
      </Button>
      {capabilities.canEdit ? (
        <>
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => { setMobileActionsFor(null); setRenameTarget({ kind: 'asset', asset }); setRenameDraft(asset.filename); }}>
            <Pencil className="size-4" /> Rename
          </Button>
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => { setMobileActionsFor(null); setMoveCopyDest(asset.folderId); setMoveCopyTarget({ mode: 'move-assets', assetIds: [asset.id] }); }}>
            <MoveRight className="size-4" /> Move
          </Button>
          <Button type="button" variant="ghost" size="sm" className="w-full justify-start" onClick={() => { setMobileActionsFor(null); setMoveCopyDest(asset.folderId); setMoveCopyTarget({ mode: 'copy-assets', assetIds: [asset.id] }); }}>
            <Copy className="size-4" /> Copy
          </Button>
        </>
      ) : null}
      <a href={asset.url} download={asset.filename} className="block">
        <Button type="button" variant="ghost" size="sm" className="w-full justify-start">
          <Download className="size-4" /> Download
        </Button>
      </a>
      {capabilities.canDelete ? (
        <Button
          type="button" variant="ghost" size="sm" className="w-full justify-start text-destructive hover:text-destructive"
          onClick={() => { setMobileActionsFor(null); setConfirmDelete({ assets: [asset.id], folders: [] }); }}
        >
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : null}
    </>
  );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 sm:max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search files and folders…"
          className="pl-8"
          aria-label="Search media library"
        />
      </div>
      <select value={kind} onChange={(e) => setKind(e.target.value as KindKey)} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="File type filter">
        <option value="all">All types</option>
        <option value="images">Images</option>
        <option value="documents">Documents</option>
        <option value="media">Audio & video</option>
      </select>
      <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Sort files">
        <option value="name">Name</option>
        <option value="date">Newest</option>
        <option value="size">Size</option>
        <option value="type">Type</option>
      </select>
      <div className="hidden items-center gap-1 md:flex" role="group" aria-label="View mode">
        <Button type="button" variant={view === 'grid' ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => setView('grid')} aria-label="Grid view"><Grid2x2 className="size-4" /></Button>
        <Button type="button" variant={view === 'list' ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => setView('list')} aria-label="List view"><List className="size-4" /></Button>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      {capabilities.canWrite ? (
        <>
          <input ref={fileInputRef} type="file" multiple className="sr-only" aria-hidden tabIndex={-1} onChange={(e) => { void handleFiles(e.currentTarget.files); e.currentTarget.value = ''; }} />
          <input ref={mobileFileInputRef} type="file" multiple className="sr-only" aria-hidden tabIndex={-1} onChange={(e) => { void handleFiles(e.currentTarget.files); e.currentTarget.value = ''; }} />
          <Button type="button" size="sm" onClick={() => fileInputRef.current?.click()}><UploadCloud className="size-4" /> Upload</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setNewFolderOpen(true)}><FolderPlus className="size-4" /> New folder</Button>
        </>
      ) : null}
    </div>
  );

  const breadcrumbsBar = (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 overflow-x-auto text-sm whitespace-nowrap">
      {breadcrumbs.map((crumb, index) => (
        <span key={`${crumb.id ?? 'root'}-${index}`} className="flex items-center gap-1">
          {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
          <button
            type="button"
            className={cn('rounded px-1 py-0.5 font-medium hover:bg-accent', index < breadcrumbs.length - 1 && 'text-muted-foreground')}
            onClick={() => navigate(crumb.id)}
          >
            {crumb.name}
          </button>
        </span>
      ))}
    </nav>
  );

  const uploadsBar = uploads.length > 0 ? (
    <div className="space-y-2" aria-label="Upload progress">
      {uploads.map((item) => (
        <div key={item.key} className="flex items-center gap-3 rounded-lg border p-2 text-sm">
          <span className="min-w-0 flex-1 truncate">{item.filename}</span>
          {item.status === 'uploading' ? (
            <>
              <span className="h-2 w-28 shrink-0 overflow-hidden rounded bg-muted"><span className="block h-full bg-primary" style={{ width: `${item.progress}%` }} /></span>
              <span className="text-xs text-muted-foreground">{item.progress}%</span>
            </>
          ) : item.status === 'done' ? (
            <span className="text-xs font-medium text-emerald-600">Done</span>
          ) : (
            <span className="min-w-0 truncate text-xs text-destructive">{item.error}</span>
          )}
        </div>
      ))}
    </div>
  ) : null;

  const selectionToolbar = selectedAssets.length > 0 ? (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm" role="toolbar" aria-label="Selected files">
      <span className="font-medium">{selectedAssets.length} selected</span>
      {capabilities.canEdit ? (
        <>
          <Button type="button" variant="outline" size="sm" onClick={() => { setMoveCopyDest(folderId); setMoveCopyTarget({ mode: 'move-assets', assetIds: selectedAssets.map((a) => a.id) }); }}><MoveRight className="size-4" /> Move</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => { setMoveCopyDest(folderId); setMoveCopyTarget({ mode: 'copy-assets', assetIds: selectedAssets.map((a) => a.id) }); }}><Copy className="size-4" /> Copy</Button>
        </>
      ) : null}
      {capabilities.canDelete ? (
        <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete({ assets: selectedAssets.map((a) => a.id), folders: [] })}>
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
    </div>
  ) : null;

  const gridView = (
    <>
      {folders.length > 0 && !query.trim() ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" aria-label="Folders">
          {folders.map((folder) => (
            <li key={folder.id}>
              <div className={cn('flex items-center gap-1 rounded-lg border p-2', dragOver && 'border-dashed')}>
                <button type="button" onClick={() => navigate(folder.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-label={`Open folder ${folder.name}`}>
                  <FolderIcon className="size-9 shrink-0 text-amber-500" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{folder.name}</span>
                    <span className="block text-xs text-muted-foreground">Folder</span>
                  </span>
                </button>
                {capabilities.canEdit ? (
                  <FolderMenu
                    folder={folder}
                    capabilities={capabilities}
                    onRename={() => { setRenameTarget({ kind: 'folder', folder }); setRenameDraft(folder.name); }}
                    onMove={() => { setMoveCopyDest(folder.parentId); setMoveCopyTarget({ mode: 'move-folder', folderId: folder.id }); }}
                    onCopy={() => { setMoveCopyDest(folder.parentId); setMoveCopyTarget({ mode: 'copy-folder', folderId: folder.id }); }}
                    onDelete={() => setConfirmDelete({ assets: [], folders: [folder.id] })}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {assets.length === 0 && folders.length === 0 && !loading ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
          {query.trim() ? `No files match “${query.trim()}”.` : 'This folder is empty.'}
          {capabilities.canWrite && !query.trim() ? ' Upload a file or create a folder to get started.' : ''}
        </div>
      ) : view === 'grid' ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" aria-label="Files">
          {assets.map((asset) => (
            <li key={asset.id}>
              <div
                className={cn('group rounded-lg border p-2 transition-colors', selected.has(asset.id) ? 'border-primary ring-1 ring-primary' : 'hover:bg-accent/50', detailAsset?.id === asset.id && 'bg-accent/60')}
                onClick={() => void selectAsset(asset)}
                onDoubleClick={() => setViewer(asset)}
                role="button"
                tabIndex={0}
                aria-pressed={selected.has(asset.id)}
                aria-label={`Select ${asset.filename}`}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void selectAsset(asset); } }}
              >
                <span className="relative block aspect-[4/3] overflow-hidden rounded bg-muted/40">
                  {asset.mimeType.startsWith('image/') ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={asset.url} alt={asset.altText ?? asset.filename} className="size-full object-cover" loading="lazy" />
                  ) : (
                    <span className="flex size-full items-center justify-center"><KindIconLarge mimeType={asset.mimeType} /></span>
                  )}
                  {selected.has(asset.id) ? (
                    <span className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground"><Check className="size-3.5" /></span>
                  ) : null}
                </span>
                <span className="mt-1.5 flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{asset.filename}</span>
                  <span onClick={(e) => e.stopPropagation()}>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${asset.filename}`} onClick={() => setMobileActionsFor(asset)}>
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {formatSize(asset.sizeBytes)}{asset.referenceCount > 0 ? ` · ${asset.referenceCount} reference${asset.referenceCount === 1 ? '' : 's'}` : ''}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label="Files">
          {assets.map((asset) => (
            <li key={asset.id} className={cn('flex items-center gap-3 px-3 py-2', selected.has(asset.id) && 'bg-accent/60')}>
              <button type="button" onClick={() => void selectAsset(asset)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-pressed={selected.has(asset.id)}>
                {asset.mimeType.startsWith('image/') ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={asset.url} alt="" className="size-10 shrink-0 rounded object-cover" loading="lazy" />
                ) : (
                  <span className="flex size-10 shrink-0 items-center justify-center rounded bg-muted"><KindIconLarge mimeType={asset.mimeType} /></span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{asset.filename}</span>
                  <span className="block truncate text-xs text-muted-foreground">{asset.storageKey}</span>
                </span>
                <span className="hidden text-xs text-muted-foreground sm:block">{formatSize(asset.sizeBytes)}</span>
                <span className="hidden text-xs text-muted-foreground md:block">{new Date(asset.createdAt).toLocaleDateString()}</span>
                {asset.referenceCount > 0 ? <span className="text-xs text-muted-foreground">{asset.referenceCount} ref</span> : null}
              </button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Actions for ${asset.filename}`} onClick={() => setMobileActionsFor(asset)}>
                <MoreHorizontal className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const recycleView = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Recycle bin</h2>
        <span className="text-sm text-muted-foreground">Deleted files and folders are kept here until restored or permanently deleted.</span>
        {capabilities.canPermanentDelete && recycleEntries.length > 0 ? (
          <Button type="button" variant="outline" size="sm" className="ml-auto text-destructive hover:text-destructive" onClick={() => setConfirmEmptyBin(true)}>
            <Trash2 className="size-4" /> Empty recycle bin
          </Button>
        ) : null}
      </div>
      {recycleEntries.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">The recycle bin is empty.</div>
      ) : (
        <ul className="divide-y rounded-lg border">
          {recycleEntries.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`} className="flex items-center gap-3 px-3 py-2.5">
              {entry.kind === 'folder' ? <FolderIcon className="size-6 shrink-0 text-amber-500" /> : <FileText className="size-6 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{entry.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  Was: {entry.originalPath} · deleted {new Date(entry.deletedAt).toLocaleString()}
                  {entry.sizeBytes != null ? ` · ${formatSize(entry.sizeBytes)}` : ''}
                  {entry.referenceCount > 0 ? ` · ${entry.referenceCount} reference${entry.referenceCount === 1 ? '' : 's'}` : ''}
                </span>
              </span>
              {capabilities.canRestore ? (
                <Button
                  type="button" variant="outline" size="sm"
                  onClick={async () => {
                    const ok = await run('Restore', () => restoreMediaAction(
                      entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] },
                    ));
                    if (ok) { toast.success('Restored.'); void load(); }
                  }}
                >
                  <RotateCcw className="size-4" /> Restore
                </Button>
              ) : null}
              {capabilities.canPermanentDelete ? (
                <Button
                  type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive"
                  onClick={() => setConfirmPermanent(entry.kind === 'asset' ? { assets: [entry.id], folders: [] } : { assets: [], folders: [entry.id] })}
                >
                  Delete forever
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const detailsPanel = (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold">Details</h2>
      {detailAsset ? (
        <>
          <div className="overflow-hidden rounded-lg border bg-muted/30">
            {detailAsset.mimeType.startsWith('image/') ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={detailAsset.url} alt={detailAsset.altText ?? detailAsset.filename} className="max-h-48 w-full object-contain" />
            ) : (
              <div className="flex h-32 items-center justify-center"><KindIconLarge mimeType={detailAsset.mimeType} /></div>
            )}
          </div>
          <dl className="space-y-1.5 text-sm">
            <div><dt className="text-xs text-muted-foreground">Filename</dt><dd className="font-medium break-all">{detailAsset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Location</dt><dd className="break-all">{detail?.folderPath ? `${detail.folderPath}/` : ''}{detailAsset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{detailAsset.mimeType}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Size</dt><dd>{formatSize(detailAsset.sizeBytes)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">References</dt><dd>{detailAsset.referenceCount}</dd></div>
          </dl>
          {detail && detail.references.length > 0 ? (
            <div>
              <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Used by</h3>
              <ol className="space-y-1.5 text-sm">
                {detail.references.map((ref, i) => (
                  <li key={i} className="rounded-md border px-2 py-1.5">
                    <span className="block font-medium">{ref.label}</span>
                    <span className="block text-xs text-muted-foreground">{ref.detail}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Not referenced anywhere yet.</p>
          )}
          {capabilities.canEdit ? (
            <AltTextEditor asset={detailAsset} onSaved={() => { void load(); if (detailAsset) void openDetail(detailAsset); }} />
          ) : detailAsset.altText ? (
            <div><h3 className="text-xs font-medium text-muted-foreground">Default alt text</h3><p className="text-sm">{detailAsset.altText}</p></div>
          ) : null}
          <div className="space-y-1">{assetActions(detailAsset)}</div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Select a file to see its preview, metadata and references.</p>
      )}
    </div>
  );

  const dialogs = (
    <>
      <MediaViewer asset={viewer} onClose={() => setViewer(null)} />
      <DraggableBottomSheet
        open={!!mobileActionsFor}
        onOpenChange={(open) => { if (!open) setMobileActionsFor(null); }}
        title={mobileActionsFor?.filename ?? 'File actions'}
        defaultHeight={0.5}
      >
        {mobileActionsFor ? <div className="space-y-1 p-2">{assetActions(mobileActionsFor)}</div> : null}
      </DraggableBottomSheet>
      <ResponsiveDialog
        mobileDefaultHeight={0.6}
        open={!!renameTarget}
        onOpenChange={(open) => { if (!open) setRenameTarget(null); }}
        title={renameTarget?.kind === 'folder' ? 'Rename folder' : 'Rename file'}
        description="The previous URL keeps working through a redirect alias."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setRenameTarget(null)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void doRename()} disabled={busy || !renameDraft.trim()}>Rename</Button>
          </>
        }
      >
        <div className="space-y-2">
          <Label htmlFor="media-rename">New name</Label>
          <Input id="media-rename" value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)} autoFocus onKeyDown={(e) => { if (e.key === 'Enter') void doRename(); }} />
          {renameTarget?.kind === 'asset' ? <p className="text-xs text-muted-foreground">The extension can only change between equivalent formats (for example .jpg ↔ .jpeg) — the file type itself cannot change.</p> : null}
        </div>
      </ResponsiveDialog>
      <ResponsiveDialog
        mobileDefaultHeight={0.7}
        open={!!moveCopyTarget}
        onOpenChange={(open) => { if (!open) setMoveCopyTarget(null); }}
        title={moveCopyTarget ? `${moveCopyTarget.mode.startsWith('move') ? 'Move' : 'Copy'} to folder` : ''}
        description="Choose the destination folder. Files keep working at their old URLs."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMoveCopyTarget(null)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void doMoveCopy()} disabled={busy}>{moveCopyTarget?.mode.startsWith('move') ? 'Move here' : 'Copy here'}</Button>
          </>
        }
      >
        <FolderPicker tree={tree} value={moveCopyDest} onChange={setMoveCopyDest} />
      </ResponsiveDialog>
      <ResponsiveDialog
        mobileDefaultHeight={0.55}
        open={newFolderOpen}
        onOpenChange={(open) => { if (!open) setNewFolderOpen(false); }}
        title="New folder"
        description={`Inside ${breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files'}.`}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setNewFolderOpen(false)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void doCreateFolder()} disabled={busy || !newFolderName.trim()}>Create folder</Button>
          </>
        }
      >
        <div className="space-y-2">
          <Label htmlFor="media-new-folder">Folder name</Label>
          <Input id="media-new-folder" value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} autoFocus onKeyDown={(e) => { if (e.key === 'Enter') void doCreateFolder(); }} />
        </div>
      </ResponsiveDialog>
      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(open) => { if (!open) setConfirmDelete(null); }}
        title="Move to recycle bin?"
        description="The item stays recoverable in the recycle bin. Named items that are still referenced will be refused."
        confirmLabel="Move to recycle bin"
        onConfirm={() => void doTrash()}
      />
      <ConfirmDialog
        open={!!confirmPermanent}
        onOpenChange={(open) => { if (!open) setConfirmPermanent(null); }}
        title="Delete permanently?"
        description="This removes the physical file and cannot be undone. Referenced files are refused by the server."
        confirmLabel="Delete permanently"
        onConfirm={() => void doPermanent()}
      />
      <ConfirmDialog
        open={confirmEmptyBin}
        onOpenChange={setConfirmEmptyBin}
        title="Empty the recycle bin?"
        description="Everything in the recycle bin will be permanently deleted, except files that are still referenced."
        confirmLabel="Empty recycle bin"
        onConfirm={async () => {
          const res = await emptyRecycleBinAction({});
          if (res.ok) {
            toast.success(`Deleted ${res.data.deleted} item${res.data.deleted === 1 ? '' : 's'}.`);
            if (res.data.skipped.length) toast.warning(`Kept (still referenced): ${res.data.skipped.join(', ')}`);
          } else toast.error(res.error);
          setConfirmEmptyBin(false);
          void load();
        }}
      />
    </>
  );

  if (recycle) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setRecycle(false)}><ArrowLeft className="size-4" /> Back to library</Button>
        </div>
        {loading ? <LoadingRow /> : recycleView}
        {dialogs}
      </div>
    );
  }

  if (isMobile) {
    return (
      <div className="space-y-3 pb-24">
        <div className="flex items-center gap-2">
          {folderId ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Back one folder" onClick={() => navigate(breadcrumbs.length > 1 ? breadcrumbs[breadcrumbs.length - 2].id : null)}>
              <ArrowLeft className="size-5" />
            </Button>
          ) : null}
          <div className="min-w-0 flex-1">{breadcrumbsBar}</div>
          {capabilities.canWrite ? (
            <Button type="button" size="icon-sm" aria-label="Upload files" onClick={() => mobileFileInputRef.current?.click()}>
              <UploadCloud className="size-5" />
            </Button>
          ) : null}
        </div>
        {toolbar}
        {uploadsBar}
        {selectionToolbar}
        {loading ? <LoadingRow /> : (
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); void handleFiles(e.dataTransfer.files); }}
            className={cn(dragOver && 'rounded-lg outline-dashed outline-2 outline-primary')}
          >
            {gridView}
          </div>
        )}
        <Button
          type="button" variant="outline" className="w-full"
          onClick={() => setRecycle(true)}
        >
          <Trash2 className="size-4" /> Recycle bin
        </Button>
        {selectedAssets.length > 0 ? (
          <div className="fixed inset-x-0 bottom-[calc(var(--mobile-bottom-nav-height,3.75rem)+0.5rem)] z-30 px-3 pb-[env(safe-area-inset-bottom)]">
            {selectionToolbar}
          </div>
        ) : null}
        {error ? <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p> : null}
        {dialogs}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {toolbar}
      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)_320px]">
        <aside className="hidden space-y-1 lg:block" aria-label="Folders">
          <button
            type="button"
            onClick={() => navigate(null)}
            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent', folderId === null && 'bg-accent')}
          >
            <FolderIcon className="size-4 shrink-0 text-amber-500" /> All files
          </button>
          {tree.map((folder) => {
            const depth = folder.path.split('/').length - 1;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => navigate(folder.id)}
                className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', folderId === folder.id && 'bg-accent font-medium')}
                style={{ paddingLeft: `${8 + depth * 16}px` }}
              >
                <FolderIcon className="size-4 shrink-0 text-amber-500" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {capabilities.canEdit ? (
                  <span onClick={(e) => e.stopPropagation()}>
                    <FolderMenu
                      folder={folder}
                      capabilities={capabilities}
                      onRename={() => { setRenameTarget({ kind: 'folder', folder }); setRenameDraft(folder.name); }}
                      onMove={() => { setMoveCopyDest(folder.parentId); setMoveCopyTarget({ mode: 'move-folder', folderId: folder.id }); }}
                      onCopy={() => { setMoveCopyDest(folder.parentId); setMoveCopyTarget({ mode: 'copy-folder', folderId: folder.id }); }}
                      onDelete={() => setConfirmDelete({ assets: [], folders: [folder.id] })}
                    />
                  </span>
                ) : null}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setRecycle(true)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Trash2 className="size-4 shrink-0" /> Recycle bin
          </button>
        </aside>

        <section className="min-w-0 space-y-3" aria-label="Files">
          {breadcrumbsBar}
          {uploadsBar}
          {selectionToolbar}
          {loading ? <LoadingRow /> : (
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); void handleFiles(e.dataTransfer.files); }}
              className={cn(dragOver && 'rounded-lg outline-dashed outline-2 outline-primary')}
            >
              {gridView}
            </div>
          )}
          {error ? <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p> : null}
        </section>

        <aside className="hidden lg:block" aria-label="File details">
          <div className="sticky top-4 rounded-lg border p-4">{detailsPanel}</div>
        </aside>
      </div>
      {dialogs}
    </div>
  );
}

function LoadingRow() {
  return (
    <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" /> Loading the library…
    </div>
  );
}

function KindIconLarge({ mimeType }: { mimeType: string }) {
  if (mimeType.startsWith('video/')) return <Video className="size-10 text-muted-foreground" />;
  if (mimeType.startsWith('audio/')) return <Music className="size-10 text-muted-foreground" />;
  return <FileText className="size-10 text-muted-foreground" />;
}

function FolderMenu({
  folder,
  capabilities,
  onRename,
  onMove,
  onCopy,
  onDelete,
}: {
  folder: MediaFolderDto;
  capabilities: MediaCapabilities;
  onRename: () => void;
  onMove: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <span className="relative inline-block" onClick={(e) => e.stopPropagation()}>
      <Button
        type="button" variant="ghost" size="icon-sm" aria-label={`Folder actions for ${folder.name}`} aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      >
        <MoreHorizontal className="size-4" />
      </Button>
      {open ? (
        <span className="absolute right-0 z-40 mt-1 block w-44 rounded-md border bg-popover p-1 shadow-md">
          {capabilities.canEdit ? (
            <>
              <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent" onMouseDown={onRename}><Pencil className="size-4" /> Rename</button>
              <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent" onMouseDown={onMove}><MoveRight className="size-4" /> Move</button>
              <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent" onMouseDown={onCopy}><Copy className="size-4" /> Copy</button>
            </>
          ) : null}
          {capabilities.canDelete ? (
            <button type="button" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-destructive hover:bg-accent" onMouseDown={onDelete}><Trash2 className="size-4" /> Delete</button>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function FolderPicker({
  tree,
  value,
  onChange,
}: {
  tree: MediaFolderDto[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  return (
    <div className="max-h-72 space-y-0.5 overflow-y-auto" role="radiogroup" aria-label="Destination folder">
      <button
        type="button" role="radio" aria-checked={value === null}
        onClick={() => onChange(null)}
        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', value === null && 'bg-accent font-medium')}
      >
        <FolderIcon className="size-4 shrink-0 text-amber-500" /> All files (root)
        {value === null ? <Check className="ml-auto size-4" /> : null}
      </button>
      {tree.map((folder) => {
        const depth = folder.path.split('/').length - 1;
        return (
          <button
            key={folder.id}
            type="button" role="radio" aria-checked={value === folder.id}
            onClick={() => onChange(folder.id)}
            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', value === folder.id && 'bg-accent font-medium')}
            style={{ paddingLeft: `${8 + depth * 16}px` }}
          >
            <FolderIcon className="size-4 shrink-0 text-amber-500" />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            {value === folder.id ? <Check className="ml-auto size-4 shrink-0" /> : null}
          </button>
        );
      })}
      {tree.length === 0 ? <p className="px-2 py-3 text-sm text-muted-foreground">No folders yet — files will go to the root.</p> : null}
    </div>
  );
}

function AltTextEditor({ asset, onSaved }: { asset: MediaAssetDto; onSaved: () => void }) {
  const [draft, setDraft] = React.useState(asset.altText ?? '');
  React.useEffect(() => {
    setDraft(asset.altText ?? '');
  }, [asset.id, asset.altText]);
  const [saving, setSaving] = React.useState(false);
  const save = async () => {
    setSaving(true);
    const res = await updateMediaAssetMetadataAction({ assetId: asset.id, altText: draft.trim() || null });
    setSaving(false);
    if (res.ok) {
      toast.success('Alt text saved.');
      onSaved();
    } else {
      toast.error(res.error);
    }
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`alt-${asset.id}`}>Default alt text</Label>
      <Input id={`alt-${asset.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Describe this image for accessibility…" maxLength={500} />
      <p className="text-xs text-muted-foreground">This is the library-wide default. Product-specific alt text is kept separately on each product.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => void save()} disabled={saving || draft === (asset.altText ?? '')}>
        {saving ? <Loader2 className="size-4 animate-spin" /> : null} Save alt text
      </Button>
    </div>
  );
}

