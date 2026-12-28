'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Grid2x2,
  Home,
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
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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

/** One discriminated model for both kinds of library item. Folders and
 * files share a namespace, a selection set and both browser views. */
type MediaItem =
  | { kind: 'folder'; id: string; typedId: string; folder: MediaFolderDto }
  | { kind: 'asset'; id: string; typedId: string; asset: MediaAssetDto };

const folderTypedId = (id: string) => `folder:${id}`;
const assetTypedId = (id: string) => `asset:${id}`;
const toFolderItem = (folder: MediaFolderDto): MediaItem => ({ kind: 'folder', id: folder.id, typedId: folderTypedId(folder.id), folder });
const toAssetItem = (asset: MediaAssetDto): MediaItem => ({ kind: 'asset', id: asset.id, typedId: assetTypedId(asset.id), asset });
const itemName = (item: MediaItem) => (item.kind === 'folder' ? item.folder.name : item.asset.filename);

type NavView = { folderId: string | null; recycle: boolean };

/**
 * Overlays (viewer, menus, dialogs) own one extra history entry marked by
 * this URL hash, so the first Back closes the overlay instead of leaving
 * the library. The hash is the marker — Next's router rewrites custom
 * history-state keys on restore, so state-based markers cannot be trusted.
 */

function mediaUrlForView(v: NavView): string {
  const params = new URLSearchParams();
  if (v.folderId) params.set('folder', v.folderId);
  if (v.recycle) params.set('view', 'recycle');
  const qs = params.toString();
  const path = window.location.pathname || '/media';
  return qs ? `${path}?${qs}` : path;
}
type OverlayKind =
  | 'viewer' | 'actions' | 'menu' | 'renameDialog' | 'moveCopy'
  | 'newFolder' | 'confirmTrash' | 'confirmPermanent' | 'confirmEmpty';

type MenuState = { item: MediaItem; x: number; y: number; align: 'start' | 'end' };
type MoveCopyState = { mode: 'move' | 'copy'; typedIds: string[] } | null;
type ConfirmState = { assetIds: string[]; folderIds: string[] } | null;
type RecycleEntry = { kind: 'asset' | 'folder'; id: string; name: string; originalPath: string; deletedAt: string; sizeBytes: number | null; referenceCount: number };

const VIEW_STORAGE_KEY = 'bms-media-view-mode';
const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 12;

/**
 * The media library surface: one unified file/folder browser (grid + list,
 * folders always first) with managed navigation history, deep-linkable
 * folders, type-safe multi-selection, inline rename on desktop, long-press
 * selection on touch, drag-and-drop moving and a recycle-bin view.
 *
 * History model: folder/recycle navigation goes through the Next router
 * (`?folder=` / `?view=recycle` deep links), and a mirror stack tracks
 * position for the internal Back/Forward buttons. An overlay (viewer,
 * menu, dialog) pushes one hash-marked barrier entry so the first Back
 * closes the overlay before changing views.
 */
export function MediaManager({ capabilities, initialFolderId = null, initialRecycle = false }: { capabilities: MediaCapabilities; initialFolderId?: string | null; initialRecycle?: boolean }) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [folderId, setFolderId] = React.useState<string | null>(initialFolderId);
  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [kind, setKind] = React.useState<KindKey>('all');
  const [sort, setSort] = React.useState<SortKey>('name');
  const [view, setView] = React.useState<'grid' | 'list'>('grid');
  const [recycle, setRecycle] = React.useState(initialRecycle);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [folders, setFolders] = React.useState<MediaFolderDto[]>([]);
  const [assets, setAssets] = React.useState<MediaAssetDto[]>([]);
  const [tree, setTree] = React.useState<MediaFolderDto[]>([]);
  const [breadcrumbs, setBreadcrumbs] = React.useState<Array<{ id: string | null; name: string }>>([{ id: null, name: 'All files' }]);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = React.useState(false);
  const [detail, setDetail] = React.useState<{ asset: MediaAssetDto; references: Array<{ label: string; detail: string }>; folderPath: string } | null>(null);
  const [viewer, setViewer] = React.useState<MediaAssetDto | null>(null);
  const [uploads, setUploads] = React.useState<UploadProgressItem[]>([]);
  const [editingTypedId, setEditingTypedId] = React.useState<string | null>(null);
  const [renameDialogItem, setRenameDialogItem] = React.useState<MediaItem | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [renameError, setRenameError] = React.useState<string | null>(null);
  const [moveCopy, setMoveCopy] = React.useState<MoveCopyState>(null);
  const [moveCopyDest, setMoveCopyDest] = React.useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [newFolderError, setNewFolderError] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState<ConfirmState>(null);
  const [confirmPermanent, setConfirmPermanent] = React.useState<ConfirmState>(null);
  const [confirmEmptyBin, setConfirmEmptyBin] = React.useState(false);
  const [actionsItem, setActionsItem] = React.useState<MediaItem | null>(null);
  const [menuState, setMenuState] = React.useState<MenuState | null>(null);
  const [recycleEntries, setRecycleEntries] = React.useState<RecycleEntry[]>([]);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [dragOverFolderId, setDragOverFolderId] = React.useState<string | null>(null);
  const [containerDrag, setContainerDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [canGoBack, setCanGoBack] = React.useState(false);
  const [canGoForward, setCanGoForward] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const anchorRef = React.useRef<string | null>(null);
  const loadSeqRef = React.useRef(0);
  const mirrorRef = React.useRef<NavView[]>([{ folderId: initialFolderId, recycle: initialRecycle }]);
  const mirrorIndexRef = React.useRef(0);
  const currentViewRef = React.useRef<NavView>({ folderId: initialFolderId, recycle: initialRecycle });
  const lastClickRef = React.useRef<{ typedId: string; time: number } | null>(null);
  const barrierRef = React.useRef(false);
  const overlayRef = React.useRef<OverlayKind | null>(null);
  const suppressClickRef = React.useRef<string | null>(null);
  const longPressTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressPosRef = React.useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = React.useRef<string | null>(null);
  const dragPayloadRef = React.useRef<string[] | null>(null);

  // -------------------------------------------------------------------------
  // History: media-owned entries + overlay barriers
  // -------------------------------------------------------------------------

  const syncNavButtons = React.useCallback(() => {
    setCanGoBack(mirrorIndexRef.current > 0 || barrierRef.current);
    setCanGoForward(mirrorIndexRef.current < mirrorRef.current.length - 1);
  }, []);

  const applyView = React.useCallback((v: NavView) => {
    currentViewRef.current = v;
    setFolderId(v.folderId);
    setRecycle(v.recycle);
    setQuery('');
  }, []);

  const navigateTo = React.useCallback((v: NavView, mode: 'push' | 'replace' = 'push') => {
    // A live barrier belongs to the outgoing view; release it before
    // pushing so the new entry is not stacked on top of a live barrier.
    if (barrierRef.current) barrierRef.current = false;
    if (mode === 'push') {
      mirrorRef.current = [...mirrorRef.current.slice(0, mirrorIndexRef.current + 1), v];
      mirrorIndexRef.current += 1;
    } else {
      mirrorRef.current[mirrorIndexRef.current] = v;
    }
    applyView(v);
    if (mode === 'push') router.push(mediaUrlForView(v), { scroll: false });
    else router.replace(mediaUrlForView(v), { scroll: false });
    syncNavButtons();
  }, [applyView, router, syncNavButtons]);

  // History state that makes Next's pushState/replaceState patches pass
  // through natively (see pushBarrier). Falls back to null pre-hydration.
  const barrierState = (): unknown => {
    const st = window.history.state as { __NA?: unknown } | null;
    return st && typeof st === 'object' && '__NA' in st ? { ...st } : null;
  };

  const pushBarrier = React.useCallback(() => {
    if (barrierRef.current || typeof window === 'undefined') return;
    barrierRef.current = true;
    // The barrier is a same-URL duplicate of the current view's entry,
    // pushed directly above it: the next browser Back lands back on the
    // host entry (same view), which the popstate handler turns into
    // "close the overlay" instead of a folder change. The URL is built
    // from the current VIEW, not window.location, because router.push
    // commits asynchronously and location can lag one navigation behind.
    // No hash marker: Next's HistoryUpdater re-applies its canonical URL
    // to the current entry on router state changes, which can resurrect
    // or strip a hash unpredictably — detection must not depend on it.
    const url = mediaUrlForView(currentViewRef.current);
    // Pass the current __NA-bearing history state through: Next's patch
    // then treats this as an internal no-op (native pushState only, no
    // ACTION_RESTORE navigation). A null state would make Next dispatch
    // a restore fetch, and server actions invoked afterwards can stall
    // behind that restore.
    window.history.pushState(barrierState(), '', url);
    syncNavButtons();
  }, [syncNavButtons]);

  const popBarrier = React.useCallback(() => {
    if (!barrierRef.current || typeof window === 'undefined') return;
    barrierRef.current = false;
    // Release in place: no history traversal (an async history.back()
    // can land after a subsequent navigation and eat the new entry) and
    // no replaceState (nothing to rewrite — the barrier entry is a
    // same-URL duplicate that simply becomes a spent entry).
    syncNavButtons();
  }, [syncNavButtons]);

  const beginOverlay = React.useCallback((kind: OverlayKind) => {
    overlayRef.current = kind;
    pushBarrier();
  }, [pushBarrier]);

  const endOverlay = React.useCallback((kind: OverlayKind) => {
    // A menu/sheet action may have swapped in a replacement overlay (for
    // example a delete confirmation) that now owns the same barrier entry;
    // releasing it here would pop the barrier out from under that dialog.
    if (overlayRef.current !== kind) return;
    overlayRef.current = null;
    popBarrier();
  }, [popBarrier]);

  const closeTopOverlay = React.useCallback(() => {
    const kind = overlayRef.current;
    overlayRef.current = null;
    if (kind === 'viewer') setViewer(null);
    else if (kind === 'actions') setActionsItem(null);
    else if (kind === 'menu') setMenuState(null);
    else if (kind === 'renameDialog') setRenameDialogItem(null);
    else if (kind === 'moveCopy') setMoveCopy(null);
    else if (kind === 'newFolder') setNewFolderOpen(false);
    else if (kind === 'confirmTrash') setConfirmDelete(null);
    else if (kind === 'confirmPermanent') setConfirmPermanent(null);
    else if (kind === 'confirmEmpty') setConfirmEmptyBin(false);
  }, []);

  // Sync from the URL whenever the router restores a different entry
  // (browser Back/Forward, deep links). Our own pushes echo back as the
  // current view and are ignored; everything else is classified against
  // the mirror stack so Back/Forward enablement stays truthful.
  React.useEffect(() => {
    const incoming: NavView = { folderId: initialFolderId, recycle: initialRecycle };
    const current = currentViewRef.current;
    if (incoming.folderId === current.folderId && incoming.recycle === current.recycle) return;
    const mirror = mirrorRef.current;
    const idx = mirrorIndexRef.current;
    const eq = (a: NavView, b: NavView) => a.folderId === b.folderId && a.recycle === b.recycle;
    if (idx > 0 && eq(mirror[idx - 1], incoming)) {
      mirrorIndexRef.current = idx - 1;
    } else if (idx < mirror.length - 1 && eq(mirror[idx + 1], incoming)) {
      mirrorIndexRef.current = idx + 1;
    } else {
      mirrorRef.current = [incoming];
      mirrorIndexRef.current = 0;
    }
    applyView(incoming);
    syncNavButtons();
  }, [initialFolderId, initialRecycle, applyView, syncNavButtons]);

  // While a barrier is live it sits directly above the host entry, so
  // the first Back (browser button or our own goBack) always lands on
  // the host view: turn it into "close the topmost overlay" rather than
  // a folder change. The URL-sync effect below then only reacts when
  // the view genuinely changes (a second Back), never for this pop.
  React.useEffect(() => {
    const onPop = () => {
      if (barrierRef.current) {
        barrierRef.current = false;
        closeTopOverlay();
        syncNavButtons();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [closeTopOverlay, syncNavButtons]);

  React.useEffect(() => {
    try {
      const stored = localStorage.getItem(VIEW_STORAGE_KEY);
      if (stored === 'list' || stored === 'grid') setView(stored);
    } catch {
      /* storage unavailable — grid default stands */
    }
  }, []);

  const changeView = (v: 'grid' | 'list') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, v);
    } catch {
      /* ignore */
    }
  };

  // -------------------------------------------------------------------------
  // Data loading (stale responses are dropped)
  // -------------------------------------------------------------------------

  const load = React.useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    if (recycle) {
      const res = await listRecycleBinAction({});
      if (seq !== loadSeqRef.current) return;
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
      listMediaFolderAction({ folderId, kind, sort, query: debouncedQuery || undefined }),
      listMediaTreeAction({}),
    ]);
    if (seq !== loadSeqRef.current) return;
    setLoading(false);
    if (!listing.ok) {
      if (folderId) {
        // Deleted/trashed deep-link or the open folder vanished: land on the
        // root with a clean URL instead of a stuck error state.
        navigateTo({ folderId: null, recycle: false }, 'replace');
        toast.warning('That folder is no longer available.');
        return;
      }
      setError(listing.error);
      return;
    }
    setFolders(listing.data.folders);
    setAssets(listing.data.assets);
    if (listing.data.mode === 'folder') setBreadcrumbs(listing.data.breadcrumbs);
    if (treeRes.ok) setTree(treeRes.data.folders);
  }, [folderId, kind, sort, debouncedQuery, recycle, navigateTo]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  React.useEffect(() => {
    setSelected(new Set());
    setSelectionMode(false);
    setDetail(null);
    anchorRef.current = null;
    setEditingTypedId(null);
  }, [folderId, recycle]);

  // A new search replaces the visible set; drop any selection made against
  // the previous result set so the toolbar never acts on invisible items.
  const firstSearchRef = React.useRef(true);
  React.useEffect(() => {
    if (firstSearchRef.current) {
      firstSearchRef.current = false;
      return;
    }
    setSelected(new Set());
    setSelectionMode(false);
  }, [debouncedQuery]);

  React.useEffect(() => {
    if (selected.size === 0) setSelectionMode(false);
  }, [selected.size]);

  // -------------------------------------------------------------------------
  // Unified item model + selection
  // -------------------------------------------------------------------------

  const items = React.useMemo<MediaItem[]>(
    () => [
      ...folders.map(toFolderItem),
      ...assets.map(toAssetItem),
    ],
    [folders, assets],
  );

  const searching = debouncedQuery.length > 0 || query.trim().length > 0;

  const selectedItems = React.useMemo(
    () => items.filter((i) => selected.has(i.typedId)),
    [items, selected],
  );
  const singleSelectedItem = selectedItems.length === 1 ? selectedItems[0] : null;
  const selectionActive = selectionMode || selected.size > 0;

  const toggleTyped = React.useCallback((typedId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(typedId)) next.delete(typedId);
      else next.add(typedId);
      return next;
    });
  }, []);

  /** Shared click semantics over an ordered id list (browser + recycle). */
  const applySelectClick = React.useCallback((typedId: string, orderedIds: string[], e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    if (e.shiftKey && anchorRef.current) {
      const a = orderedIds.indexOf(anchorRef.current);
      const b = orderedIds.indexOf(typedId);
      if (a >= 0 && b >= 0) {
        const range = orderedIds.slice(Math.min(a, b), Math.max(a, b) + 1);
        setSelected((prev) => new Set([...prev, ...range]));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      toggleTyped(typedId);
      anchorRef.current = typedId;
      return;
    }
    setSelected(new Set([typedId]));
    anchorRef.current = typedId;
  }, [toggleTyped]);

  const openViewer = React.useCallback((asset: MediaAssetDto) => {
    beginOverlay('viewer');
    setViewer(asset);
  }, [beginOverlay]);

  const openItem = React.useCallback((item: MediaItem) => {
    if (item.kind === 'folder') navigateTo({ folderId: item.folder.id, recycle: false });
    else openViewer(item.asset);
  }, [navigateTo, openViewer]);

  const handleItemClick = React.useCallback((item: MediaItem, e: React.MouseEvent) => {
    if (suppressClickRef.current === item.typedId) {
      suppressClickRef.current = null;
      return;
    }
    if (editingTypedId === item.typedId) return;
    if (longPressFiredRef.current === item.typedId) {
      longPressFiredRef.current = null;
      return;
    }
    if (isMobile) {
      if (selectionActive) toggleTyped(item.typedId);
      else openItem(item);
      return;
    }
    // In search results a plain click opens the item (folders navigate,
    // files preview); modifiers still drive selection.
    if (searching && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      openItem(item);
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) lastClickRef.current = null;
    // Manual double-click detection: the native dblclick event is lost
    // whenever the first click re-renders the card / reveals the selection
    // toolbar and shifts layout under the cursor.
    const now = Date.now();
    const last = lastClickRef.current;
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey && last && last.typedId === item.typedId && now - last.time < 400) {
      lastClickRef.current = null;
      openItem(item);
      return;
    }
    lastClickRef.current = { typedId: item.typedId, time: now };
    applySelectClick(item.typedId, items.map((i) => i.typedId), e);
  }, [applySelectClick, editingTypedId, isMobile, items, openItem, searching, selectionActive, toggleTyped]);

  const handleItemKeyDown = React.useCallback((item: MediaItem) => (e: React.KeyboardEvent) => {
    if (editingTypedId === item.typedId) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      openItem(item);
    } else if (e.key === ' ') {
      e.preventDefault();
      suppressClickRef.current = item.typedId;
      if (isMobile) setSelectionMode(true);
      toggleTyped(item.typedId);
      anchorRef.current = item.typedId;
    }
  }, [editingTypedId, isMobile, openItem, toggleTyped]);

  const handleItemKeyUp = React.useCallback((item: MediaItem) => (e: React.KeyboardEvent) => {
    if (e.key === ' ' && suppressClickRef.current === item.typedId) {
      window.setTimeout(() => {
        if (suppressClickRef.current === item.typedId) suppressClickRef.current = null;
      }, 0);
    }
  }, []);

  // Touch long-press: enters selection mode and selects the item. Movement
  // beyond a small radius, pointer cancel (scroll takeover) or release
  // aborts it, and the trailing click is swallowed so no tap fires.
  const clearLongPressTimer = React.useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressPosRef.current = null;
  }, []);

  const longPressHandlers = React.useCallback((item: MediaItem) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse' || editingTypedId === item.typedId) return;
      clearLongPressTimer();
      longPressPosRef.current = { x: e.clientX, y: e.clientY };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressFiredRef.current = item.typedId;
        setSelectionMode(true);
        setSelected((prev) => new Set(prev).add(item.typedId));
        anchorRef.current = item.typedId;
        navigator.vibrate?.(10);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = longPressPosRef.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_MOVE_PX) clearLongPressTimer();
    },
    onPointerUp: clearLongPressTimer,
    onPointerCancel: clearLongPressTimer,
    onPointerLeave: clearLongPressTimer,
  }), [clearLongPressTimer, editingTypedId]);

  // Detail fetch for the inspector (single asset selection only).
  React.useEffect(() => {
    if (!singleSelectedItem || singleSelectedItem.kind !== 'asset') {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void getMediaAssetAction({ assetId: singleSelectedItem.asset.id }).then((res) => {
      if (!cancelled && res.ok) setDetail(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [singleSelectedItem]);

  // -------------------------------------------------------------------------
  // Navigation helpers
  // -------------------------------------------------------------------------

  const navigateUp = React.useCallback(() => {
    if (recycle) {
      navigateTo({ folderId, recycle: false });
      return;
    }
    const parent = breadcrumbs.length > 1 ? breadcrumbs[breadcrumbs.length - 2].id : null;
    navigateTo({ folderId: parent, recycle: false });
  }, [breadcrumbs, folderId, navigateTo, recycle]);

  const goBack = React.useCallback(() => {
    if (barrierRef.current || mirrorIndexRef.current > 0) router.back();
  }, [router]);

  const goForward = React.useCallback(() => {
    if (mirrorIndexRef.current < mirrorRef.current.length - 1) router.forward();
  }, [router]);

  /** After trashing folders, move out of a folder that no longer exists. */
  const ensureCurrentFolderValid = React.useCallback((trashedFolderIds: string[]) => {
    if (recycle || trashedFolderIds.length === 0) return;
    const hit = breadcrumbs.findIndex((b) => b.id !== null && trashedFolderIds.includes(b.id));
    if (hit >= 0) {
      navigateTo({ folderId: hit > 0 ? breadcrumbs[hit - 1].id : null, recycle: false });
    }
  }, [breadcrumbs, navigateTo, recycle]);

  // -------------------------------------------------------------------------
  // Menus (one shared dropdown on desktop, bottom sheet on touch)
  // -------------------------------------------------------------------------

  type MenuAction =
    | { key: string; label: string; icon: React.ReactNode; danger?: boolean; onClick: () => void }
    | { key: 'download'; label: string; icon: React.ReactNode; href: string; downloadName: string };

  const handleMenuButton = (item: MediaItem) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (isMobile) {
      beginOverlay('actions');
      setActionsItem(item);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    beginOverlay('menu');
    setMenuState({ item, x: rect.right, y: rect.bottom + 4, align: 'end' });
  };

  const handleItemContextMenu = (item: MediaItem, e: React.MouseEvent) => {
    if (editingTypedId === item.typedId) return;
    e.preventDefault();
    if (isMobile) return;
    beginOverlay('menu');
    setMenuState({ item, x: e.clientX, y: e.clientY, align: 'start' });
  };

  const copyUrl = async (asset: MediaAssetDto) => {
    try {
      await navigator.clipboard.writeText(new URL(asset.url, window.location.origin).toString());
      toast.success('Media URL copied.');
    } catch {
      toast.error('Could not copy the URL.');
    }
  };

  const openMoveCopy = (mode: 'move' | 'copy', typedIds: string[], dest: string | null) => {
    setMoveCopyDest(dest);
    beginOverlay('moveCopy');
    setMoveCopy({ mode, typedIds });
  };

  const startRenameItem = (item: MediaItem) => {
    if (isMobile) {
      setRenameDraft(itemName(item));
      setRenameError(null);
      beginOverlay('renameDialog');
      setRenameDialogItem(item);
      return;
    }
    setEditingTypedId(item.typedId);
  };

  const assetMenuActions = (asset: MediaAssetDto): MenuAction[] => {
    const item = toAssetItem(asset);
    return [
      { key: 'preview', label: 'Preview', icon: <Eye className="size-4" />, onClick: () => openViewer(asset) },
      ...(capabilities.canEdit
        ? [
            { key: 'rename', label: 'Rename', icon: <Pencil className="size-4" />, onClick: () => startRenameItem(item) } as MenuAction,
            { key: 'move', label: 'Move', icon: <MoveRight className="size-4" />, onClick: () => openMoveCopy('move', [item.typedId], asset.folderId) } as MenuAction,
            { key: 'copy', label: 'Copy', icon: <Copy className="size-4" />, onClick: () => openMoveCopy('copy', [item.typedId], asset.folderId) } as MenuAction,
          ]
        : []),
      { key: 'copy-url', label: 'Copy URL', icon: <Link2 className="size-4" />, onClick: () => void copyUrl(asset) },
      { key: 'download', label: 'Download', icon: <Download className="size-4" />, href: asset.url, downloadName: asset.filename },
      ...(capabilities.canDelete
        ? [{ key: 'delete', label: 'Delete', icon: <Trash2 className="size-4" />, danger: true, onClick: () => { beginOverlay('confirmTrash'); setConfirmDelete({ assetIds: [asset.id], folderIds: [] }); } } as MenuAction]
        : []),
    ];
  };

  const folderMenuActions = (folder: MediaFolderDto): MenuAction[] => {
    const item = toFolderItem(folder);
    return [
      { key: 'open', label: 'Open', icon: <FolderIcon className="size-4" />, onClick: () => navigateTo({ folderId: folder.id, recycle: false }) },
      ...(capabilities.canEdit
        ? [
            { key: 'rename', label: 'Rename', icon: <Pencil className="size-4" />, onClick: () => startRenameItem(item) } as MenuAction,
            { key: 'move', label: 'Move', icon: <MoveRight className="size-4" />, onClick: () => openMoveCopy('move', [item.typedId], folder.parentId) } as MenuAction,
            { key: 'copy', label: 'Copy', icon: <Copy className="size-4" />, onClick: () => openMoveCopy('copy', [item.typedId], folder.parentId) } as MenuAction,
          ]
        : []),
      ...(capabilities.canDelete
        ? [{ key: 'delete', label: 'Delete', icon: <Trash2 className="size-4" />, danger: true, onClick: () => { beginOverlay('confirmTrash'); setConfirmDelete({ assetIds: [], folderIds: [folder.id] }); } } as MenuAction]
        : []),
    ];
  };

  const actionsForItem = (item: MediaItem): MenuAction[] =>
    item.kind === 'asset' ? assetMenuActions(item.asset) : folderMenuActions(item.folder);

  /** Runs a menu action, swapping any open menu/sheet barrier into it. */
  const runMenuAction = (action: MenuAction) => {
    setMenuState(null);
    setActionsItem(null);
    if ('onClick' in action) action.onClick();
    const current = overlayRef.current;
    if (current === 'menu' || current === 'actions') endOverlay(current);
  };

  const handleDownloadClick = () => {
    setMenuState(null);
    setActionsItem(null);
    const current = overlayRef.current;
    if (current === 'menu' || current === 'actions') endOverlay(current);
  };

  const renderDropdownActions = (actions: MenuAction[]) => (
    <>
      {actions.map((action) => (
        <React.Fragment key={action.key}>
          {'danger' in action && action.danger ? <DropdownMenuSeparator /> : null}
          {action.key === 'download' && 'href' in action ? (
            <DropdownMenuItem asChild>
              <a href={action.href} download={action.downloadName} onClick={handleDownloadClick}>
                {action.icon} {action.label}
              </a>
            </DropdownMenuItem>
          ) : 'onClick' in action ? (
            <DropdownMenuItem
              className={action.danger ? 'text-destructive focus:text-destructive' : undefined}
              onSelect={() => runMenuAction(action)}
            >
              {action.icon} {action.label}
            </DropdownMenuItem>
          ) : null}
        </React.Fragment>
      ))}
    </>
  );

  const renderButtonActions = (actions: MenuAction[]) => (
    <div className="space-y-1">
      {actions.map((action) =>
        action.key === 'download' && 'href' in action ? (
          <Button key={action.key} asChild type="button" variant="ghost" size="sm" className="w-full justify-start">
            <a href={action.href} download={action.downloadName} onClick={handleDownloadClick}>
              {action.icon} {action.label}
            </a>
          </Button>
        ) : 'onClick' in action ? (
          <Button
            key={action.key}
            type="button"
            variant="ghost"
            size="sm"
            className={cn('w-full justify-start', action.danger && 'text-destructive hover:text-destructive')}
            onClick={() => runMenuAction(action)}
          >
            {action.icon} {action.label}
          </Button>
        ) : null,
      )}
    </div>
  );

  const itemMenuButton = (item: MediaItem, className?: string) => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={item.kind === 'folder' ? `Folder actions for ${item.folder.name}` : `Actions for ${item.asset.filename}`}
      aria-haspopup="menu"
      className={className}
      onClick={handleMenuButton(item)}
    >
      <MoreHorizontal className="size-4" />
    </Button>
  );

  // -------------------------------------------------------------------------
  // Operations (bulk-safe, per-item reporting, no false success)
  // -------------------------------------------------------------------------

  const reportBulk = (verb: string, succeeded: number, total: number, failures: Array<{ name: string; error: string }>) => {
    if (failures.length === 0) {
      toast.success(`${verb} — ${succeeded} item${succeeded === 1 ? '' : 's'}.`);
      return;
    }
    toast.warning(`${succeeded} of ${total} items processed.`);
    for (const f of failures.slice(0, 4)) toast.error(`${f.name}: ${f.error}`);
    if (failures.length > 4) toast.error(`…and ${failures.length - 4} more failures.`);
  };

  const nameForTypedId = React.useCallback((typedId: string): string => {
    const item = items.find((i) => i.typedId === typedId);
    if (item) return itemName(item);
    if (typedId.startsWith('folder:')) return tree.find((f) => f.id === typedId.slice(7))?.name ?? 'Folder';
    return 'File';
  }, [items, tree]);

  const executeMoveCopy = async (args: { mode: 'move' | 'copy'; typedIds: string[]; destFolderId: string | null }) => {
    if (busy) return;
    setBusy(true);
    const failures: Array<{ typedId: string; name: string; error: string }> = [];
    let succeeded = 0;
    const assetIds = args.typedIds.filter((t) => t.startsWith('asset:')).map((t) => t.slice('asset:'.length));
    const folderIds = args.typedIds.filter((t) => t.startsWith('folder:')).map((t) => t.slice('folder:'.length));
    if (assetIds.length > 0) {
      const res = args.mode === 'move'
        ? await moveMediaAssetsAction({ assetIds, folderId: args.destFolderId })
        : await copyMediaAssetsAction({ assetIds, folderId: args.destFolderId });
      if (res.ok) succeeded += assetIds.length;
      else for (const id of assetIds) failures.push({ typedId: assetTypedId(id), name: nameOfAssetId(id), error: res.error ?? 'The files could not be processed.' });
    }
    for (const fid of folderIds) {
      const res = args.mode === 'move'
        ? await moveMediaFolderAction({ folderId: fid, parentId: args.destFolderId })
        : await copyMediaFolderAction({ folderId: fid, parentId: args.destFolderId });
      if (res.ok) succeeded += 1;
      else failures.push({ typedId: folderTypedId(fid), name: nameForTypedId(folderTypedId(fid)), error: res.error ?? 'The folder could not be processed.' });
    }
    setBusy(false);
    setSelected(new Set(failures.map((f) => f.typedId)));
    reportBulk(args.mode === 'move' ? 'Moved' : 'Copied', succeeded, args.typedIds.length, failures);
    void load();
  };

  const nameOfAssetId = React.useCallback((id: string): string => assets.find((a) => a.id === id)?.filename ?? 'File', [assets]);

  const executeTrash = async (target: { assetIds: string[]; folderIds: string[] }) => {
    if (busy) return;
    setBusy(true);
    const failures: Array<{ typedId: string; name: string; error: string }> = [];
    let succeeded = 0;
    const succeededFolderIds: string[] = [];
    if (target.assetIds.length > 0) {
      const res = await trashMediaAssetsAction({ assetIds: target.assetIds });
      if (res.ok) succeeded += target.assetIds.length;
      else for (const id of target.assetIds) failures.push({ typedId: assetTypedId(id), name: nameOfAssetId(id), error: res.error ?? 'The files could not be deleted.' });
    }
    if (target.folderIds.length > 0) {
      const res = await trashMediaFoldersAction({ folderIds: target.folderIds });
      if (res.ok) {
        for (const r of res.data.results) {
          if (r.ok) {
            succeeded += 1;
            succeededFolderIds.push(r.folderId);
          } else {
            failures.push({ typedId: folderTypedId(r.folderId), name: nameForTypedId(folderTypedId(r.folderId)), error: r.error ?? 'The folder could not be deleted.' });
          }
        }
      } else {
        for (const id of target.folderIds) failures.push({ typedId: folderTypedId(id), name: nameForTypedId(folderTypedId(id)), error: res.error ?? 'The folders could not be deleted.' });
      }
    }
    setBusy(false);
    endOverlay('confirmTrash');
    setConfirmDelete(null);
    setSelected(new Set(failures.map((f) => f.typedId)));
    reportBulk('Moved to the recycle bin', succeeded, target.assetIds.length + target.folderIds.length, failures);
    ensureCurrentFolderValid(succeededFolderIds);
    void load();
  };

  const executePermanentDelete = async (target: { assetIds: string[]; folderIds: string[] }) => {
    if (busy) return;
    setBusy(true);
    const failures: Array<{ typedId: string; name: string; error: string }> = [];
    let succeeded = 0;
    const nameOf = (tid: string) => recycleEntries.find((e) => `${e.kind}:${e.id}` === tid)?.name ?? nameForTypedId(tid);
    if (target.assetIds.length > 0) {
      const res = await permanentDeleteMediaAssetsAction({ assetIds: target.assetIds });
      if (res.ok) {
        for (const r of res.data.results) {
          if (r.ok) succeeded += 1;
          else failures.push({ typedId: assetTypedId(r.assetId), name: nameOf(assetTypedId(r.assetId)), error: r.error ?? 'Could not permanently delete.' });
        }
      } else {
        for (const id of target.assetIds) failures.push({ typedId: assetTypedId(id), name: nameOf(assetTypedId(id)), error: res.error ?? 'Could not permanently delete.' });
      }
    }
    if (target.folderIds.length > 0) {
      const res = await permanentDeleteMediaFoldersAction({ folderIds: target.folderIds });
      if (res.ok) {
        for (const r of res.data.results) {
          if (r.ok) succeeded += 1;
          else failures.push({ typedId: folderTypedId(r.folderId), name: nameOf(folderTypedId(r.folderId)), error: r.error ?? 'Could not permanently delete.' });
        }
      } else {
        for (const id of target.folderIds) failures.push({ typedId: folderTypedId(id), name: nameOf(folderTypedId(id)), error: res.error ?? 'Could not permanently delete.' });
      }
    }
    setBusy(false);
    endOverlay('confirmPermanent');
    setConfirmPermanent(null);
    setSelected(new Set(failures.map((f) => f.typedId)));
    reportBulk('Permanently deleted', succeeded, target.assetIds.length + target.folderIds.length, failures);
    void load();
  };

  const submitRename = async (item: MediaItem, rawName: string): Promise<string | null> => {
    const name = rawName.trim();
    if (!name || name === itemName(item)) return null;
    const res = item.kind === 'asset'
      ? await renameMediaAssetAction({ assetId: item.asset.id, filename: name })
      : await renameMediaFolderAction({ folderId: item.folder.id, name });
    if (!res.ok) return res.error ?? 'Rename failed.';
    toast.success('Renamed.');
    void load();
    return null;
  };

  const submitRenameDialog = async () => {
    if (!renameDialogItem || busy) return;
    setBusy(true);
    const err = await submitRename(renameDialogItem, renameDraft);
    setBusy(false);
    if (err) {
      setRenameError(err);
      return;
    }
    endOverlay('renameDialog');
    setRenameDialogItem(null);
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files as ArrayLike<File>);
    // Uploads always land in the folder being browsed.
    const destFolderId = folderId;
    const itemsIn: UploadProgressItem[] = list.map((f, i) => ({ key: `${Date.now()}-${i}`, filename: f.name, progress: 0, status: 'uploading' }));
    setUploads((prev) => [...prev, ...itemsIn]);
    const results = await uploadMediaFiles(list, destFolderId, (percent) => {
      setUploads((prev) => prev.map((u) => (u.status === 'uploading' ? { ...u, progress: percent } : u)));
    });
    setUploads((prev) => {
      const used = new Set<number>();
      return prev.map((u) => {
        if (u.status !== 'uploading') return u;
        const idx = results.findIndex((r, i) => !used.has(i) && r.filename === u.filename);
        if (idx < 0) return u;
        used.add(idx);
        const match = results[idx];
        return match.ok ? { ...u, status: 'done' as const, progress: 100, asset: match.asset } : { ...u, status: 'error' as const, error: match.error };
      });
    });
    const failures = results.filter((r) => !r.ok);
    if (failures.length > 0) toast.error(`${failures.length} upload${failures.length === 1 ? '' : 's'} failed.`);
    else toast.success('Upload complete.');
    void load();
  };

  const doCreateFolder = async () => {
    if (busy || !newFolderName.trim()) return;
    setBusy(true);
    const res = await createMediaFolderAction({ name: newFolderName.trim(), parentId: folderId });
    setBusy(false);
    if (!res.ok) {
      setNewFolderError(res.error ?? 'Could not create the folder.');
      return;
    }
    toast.success('Folder created.');
    endOverlay('newFolder');
    setNewFolderOpen(false);
    setNewFolderName('');
    setNewFolderError(null);
    void load();
  };

  // -------------------------------------------------------------------------
  // Drag and drop (internal move on pointer devices; external files upload)
  // -------------------------------------------------------------------------

  const isValidDropTarget = React.useCallback((target: MediaFolderDto, payloadOverride?: string[] | null): boolean => {
    const payload = payloadOverride ?? dragPayloadRef.current;
    if (!payload) return false;
    for (const tid of payload) {
      if (tid === folderTypedId(target.id)) return false;
      if (tid.startsWith('folder:')) {
        const src = tree.find((f) => f.id === tid.slice('folder:'.length));
        if (src && (target.path === src.path || target.path.startsWith(`${src.path}/`))) return false;
      }
    }
    return true;
  }, [tree]);

  const dragStart = (item: MediaItem) => (e: React.DragEvent) => {
    if (isMobile || editingTypedId === item.typedId) {
      e.preventDefault();
      return;
    }
    const payload = selected.has(item.typedId) ? [...selected] : [item.typedId];
    if (!selected.has(item.typedId)) {
      setSelected(new Set([item.typedId]));
      anchorRef.current = item.typedId;
    }
    dragPayloadRef.current = payload;
    e.dataTransfer.setData('text/plain', payload.join(','));
    e.dataTransfer.effectAllowed = 'move';
  };

  const dragEnd = () => {
    dragPayloadRef.current = null;
    setDragOverFolderId(null);
  };

  const folderDropHandlers = (folder: MediaFolderDto) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragPayloadRef.current || !isValidDropTarget(folder)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDragOverFolderId(folder.id);
    },
    onDragLeave: () => setDragOverFolderId((cur) => (cur === folder.id ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const payload = dragPayloadRef.current;
      setDragOverFolderId(null);
      dragPayloadRef.current = null;
      if (payload && isValidDropTarget(folder, payload)) {
        void executeMoveCopy({ mode: 'move', typedIds: payload, destFolderId: folder.id });
      }
    },
  });

  // -------------------------------------------------------------------------
  // Keyboard shortcuts (guarded: never while typing or in an overlay)
  // -------------------------------------------------------------------------

  const keyHandlerRef = React.useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (overlayRef.current) return;
    const target = e.target as HTMLElement | null;
    const editable = !!target?.closest?.('input, textarea, select, [contenteditable="true"]');
    if (e.key === 'Escape') {
      if (editingTypedId) {
        setEditingTypedId(null);
        return;
      }
      if (!editable && selected.size > 0) {
        setSelected(new Set());
        setSelectionMode(false);
      }
      return;
    }
    if (editable) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const ids = recycle ? recycleTypedIds : items.map((i) => i.typedId);
      setSelected(new Set(ids));
      if (isMobile) setSelectionMode(true);
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      goBack();
      return;
    }
    if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      goForward();
      return;
    }
    if (e.key === 'Delete' && capabilities.canDelete && selectedItems.length > 0) {
      e.preventDefault();
      if (!recycle) {
        const assetIds = selectedItems.filter((i) => i.kind === 'asset').map((i) => i.id);
        const folderIds = selectedItems.filter((i) => i.kind === 'folder').map((i) => i.id);
        beginOverlay('confirmTrash');
        setConfirmDelete({ assetIds, folderIds });
      }
      return;
    }
    if (e.key === 'F2' && capabilities.canEdit && singleSelectedItem) {
      e.preventDefault();
      startRenameItem(singleSelectedItem);
      return;
    }
    if (e.key === 'Backspace' && selected.size === 0 && !editingTypedId) {
      e.preventDefault();
      navigateUp();
      return;
    }
    if (e.key === 'Enter' && !(target instanceof HTMLButtonElement) && singleSelectedItem) {
      e.preventDefault();
      openItem(singleSelectedItem);
    }
  };

  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // -------------------------------------------------------------------------
  // Derived view data
  // -------------------------------------------------------------------------

  const childCountByParent = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const f of tree) if (f.parentId) map.set(f.parentId, (map.get(f.parentId) ?? 0) + 1);
    return map;
  }, [tree]);

  const treeRows = React.useMemo(() => {
    const childrenOf = new Map<string | null, MediaFolderDto[]>();
    for (const f of tree) {
      const arr = childrenOf.get(f.parentId) ?? [];
      arr.push(f);
      childrenOf.set(f.parentId, arr);
    }
    const rows: Array<{ folder: MediaFolderDto; depth: number; hasChildren: boolean }> = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const f of childrenOf.get(parentId) ?? []) {
        rows.push({ folder: f, depth, hasChildren: (childrenOf.get(f.id)?.length ?? 0) > 0 });
        if (!collapsed.has(f.id)) walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return rows;
  }, [tree, collapsed]);

  const visibleRecycleEntries = React.useMemo<RecycleEntry[]>(
    () => [...recycleEntries.filter((e) => e.kind === 'folder'), ...recycleEntries.filter((e) => e.kind === 'asset')],
    [recycleEntries],
  );
  const recycleTypedIds = React.useMemo(() => visibleRecycleEntries.map((e) => `${e.kind}:${e.id}`), [visibleRecycleEntries]);
  const selectedRecycleEntries = React.useMemo(
    () => visibleRecycleEntries.filter((e) => selected.has(`${e.kind}:${e.id}`)),
    [visibleRecycleEntries, selected],
  );

  const moveCopyDisabled = React.useMemo(() => {
    const disabled = new Set<string>();
    if (!moveCopy) return disabled;
    const srcPaths = moveCopy.typedIds
      .filter((t) => t.startsWith('folder:'))
      .map((t) => tree.find((f) => f.id === t.slice('folder:'.length))?.path)
      .filter((p): p is string => Boolean(p));
    for (const f of tree) {
      if (srcPaths.some((p) => f.path === p || f.path.startsWith(`${p}/`))) disabled.add(f.id);
    }
    return disabled;
  }, [moveCopy, tree]);

  const folderPathOf = (asset: MediaAssetDto): string => {
    const idx = asset.storageKey.lastIndexOf('/');
    return idx >= 0 ? asset.storageKey.slice(0, idx) : '';
  };

  const itemSubtitle = (item: MediaItem): string => {
    if (item.kind === 'folder') {
      if (searching) return item.folder.path;
      const count = childCountByParent.get(item.folder.id) ?? 0;
      return count > 0 ? `Folder · ${count} subfolder${count === 1 ? '' : 's'}` : 'Folder';
    }
    const parts = [formatSize(item.asset.sizeBytes)];
    if (item.asset.referenceCount > 0) parts.push(`${item.asset.referenceCount} ref${item.asset.referenceCount === 1 ? '' : 's'}`);
    if (searching) {
      const loc = folderPathOf(item.asset);
      parts.push(loc || 'Root');
    }
    return parts.join(' · ');
  };

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  const clearSelection = () => {
    setSelected(new Set());
    setSelectionMode(false);
    anchorRef.current = null;
  };

  const selectAllVisible = () => {
    const ids = recycle ? recycleTypedIds : items.map((i) => i.typedId);
    setSelected(new Set(ids));
    if (isMobile) setSelectionMode(true);
  };

  const requestTrashSelection = () => {
    if (recycle) return;
    const assetIds = selectedItems.filter((i) => i.kind === 'asset').map((i) => i.id);
    const folderIds = selectedItems.filter((i) => i.kind === 'folder').map((i) => i.id);
    if (assetIds.length === 0 && folderIds.length === 0) return;
    beginOverlay('confirmTrash');
    setConfirmDelete({ assetIds, folderIds });
  };

  const openSelectionMoveCopy = (mode: 'move' | 'copy') => {
    const typedIds = selectedItems.map((i) => i.typedId);
    if (typedIds.length === 0) return;
    openMoveCopy(mode, typedIds, folderId);
  };

  const recycleSelectClick = (entry: RecycleEntry, e: React.MouseEvent) => {
    const typedId = `${entry.kind}:${entry.id}`;
    if (longPressFiredRef.current === typedId) {
      longPressFiredRef.current = null;
      return;
    }
    if (isMobile) {
      toggleTyped(typedId);
      setSelectionMode(true);
      return;
    }
    applySelectClick(typedId, recycleTypedIds, e);
  };

  const recycleLongPress = (entry: RecycleEntry) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      clearLongPressTimer();
      longPressPosRef.current = { x: e.clientX, y: e.clientY };
      const typedId = `${entry.kind}:${entry.id}`;
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressFiredRef.current = typedId;
        setSelectionMode(true);
        setSelected((prev) => new Set(prev).add(typedId));
        navigator.vibrate?.(10);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = longPressPosRef.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_MOVE_PX) clearLongPressTimer();
    },
    onPointerUp: clearLongPressTimer,
    onPointerCancel: clearLongPressTimer,
    onPointerLeave: clearLongPressTimer,
  });

  const gridThumb = (item: MediaItem) => {
    if (item.kind === 'folder') {
      return (
        <span className="flex aspect-[4/3] items-center justify-center rounded bg-muted/40">
          <FolderIcon className="size-12 text-amber-500" />
        </span>
      );
    }
    return (
      <span className="relative block aspect-[4/3] overflow-hidden rounded bg-muted/40">
        {item.asset.mimeType.startsWith('image/') ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.asset.url} alt={item.asset.altText ?? item.asset.filename} className="size-full object-cover" loading="lazy" />
        ) : (
          <span className="flex size-full items-center justify-center"><KindIcon mimeType={item.asset.mimeType} large /></span>
        )}
      </span>
    );
  };

  const renderGridCard = (item: MediaItem) => {
    const isSelected = selected.has(item.typedId);
    const isEditing = editingTypedId === item.typedId;
    const isDropTarget = item.kind === 'folder' && dragOverFolderId === item.folder.id;
    return (
      <li key={item.typedId}>
        <div
          className={cn(
            'group relative rounded-lg border bg-background transition-colors',
            isSelected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-accent/40',
            isDropTarget && 'outline-dashed outline-2 outline-primary',
          )}
          draggable={!isMobile && !isEditing}
          onDragStart={dragStart(item)}
          onDragEnd={dragEnd}
          {...(item.kind === 'folder' ? folderDropHandlers(item.folder) : {})}
        >
          {isEditing ? (
            <div className="p-2">
              <InlineRenameInput
                key={item.typedId}
                initialName={itemName(item)}
                onSubmit={(name) => submitRename(item, name)}
                onDone={() => setEditingTypedId(null)}
              />
              <p className="mt-1 truncate text-xs text-muted-foreground">{itemSubtitle(item)}</p>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="block w-full rounded-lg p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={item.kind === 'folder' ? `Open folder ${item.folder.name}` : `Select ${item.asset.filename}`}
                aria-pressed={isSelected}
                onClick={(e) => handleItemClick(item, e)}
                onKeyDown={handleItemKeyDown(item)}
                onKeyUp={handleItemKeyUp(item)}
                onContextMenu={(e) => handleItemContextMenu(item, e)}
                {...longPressHandlers(item)}
              >
                {gridThumb(item)}
                <span className="mt-1.5 block truncate text-sm font-medium">{itemName(item)}</span>
                <span className="block truncate text-xs text-muted-foreground">{itemSubtitle(item)}</span>
              </button>
              {isSelected ? (
                <span className="pointer-events-none absolute top-3 left-3 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-3.5" />
                </span>
              ) : null}
              {itemMenuButton(item, 'absolute top-1 right-1 bg-background/80 backdrop-blur hover:bg-background')}
            </>
          )}
        </div>
      </li>
    );
  };

  const renderListRow = (item: MediaItem) => {
    const isSelected = selected.has(item.typedId);
    const isEditing = editingTypedId === item.typedId;
    const isDropTarget = item.kind === 'folder' && dragOverFolderId === item.folder.id;
    return (
      <li
        key={item.typedId}
        className={cn(
          'flex items-center',
          isSelected && 'bg-primary/5 ring-1 ring-primary ring-inset',
          isDropTarget && 'outline-dashed outline-2 outline-primary -outline-offset-2',
        )}
        draggable={!isMobile && !isEditing}
        onDragStart={dragStart(item)}
        onDragEnd={dragEnd}
        {...(item.kind === 'folder' ? folderDropHandlers(item.folder) : {})}
      >
        {isEditing ? (
          <div className="min-w-0 flex-1 p-2">
            <InlineRenameInput
              key={item.typedId}
              initialName={itemName(item)}
              onSubmit={(name) => submitRename(item, name)}
              onDone={() => setEditingTypedId(null)}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={item.kind === 'folder' ? `Open folder ${item.folder.name}` : `Select ${item.asset.filename}`}
              aria-pressed={isSelected}
              onClick={(e) => handleItemClick(item, e)}
              onKeyDown={handleItemKeyDown(item)}
              onKeyUp={handleItemKeyUp(item)}
              onContextMenu={(e) => handleItemContextMenu(item, e)}
              {...longPressHandlers(item)}
            >
              {item.kind === 'folder' ? (
                <FolderIcon className="size-8 shrink-0 text-amber-500" />
              ) : item.asset.mimeType.startsWith('image/') ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.asset.url} alt="" className="size-10 shrink-0 rounded object-cover" loading="lazy" />
              ) : (
                <span className="flex size-10 shrink-0 items-center justify-center rounded bg-muted"><KindIcon mimeType={item.asset.mimeType} /></span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{itemName(item)}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {item.kind === 'folder' ? itemSubtitle(item) : item.asset.storageKey}
                </span>
              </span>
              {item.kind === 'asset' ? (
                <>
                  <span className="hidden text-xs text-muted-foreground sm:block">{formatSize(item.asset.sizeBytes)}</span>
                  <span className="hidden text-xs text-muted-foreground md:block">{new Date(item.asset.createdAt).toLocaleDateString()}</span>
                </>
              ) : (
                <span className="hidden text-xs text-muted-foreground md:block">{new Date(item.folder.createdAt).toLocaleDateString()}</span>
              )}
            </button>
            {itemMenuButton(item, 'mr-2 shrink-0')}
          </>
        )}
      </li>
    );
  };

  const browserContent = items.length === 0 ? (
    <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
      {searching ? (
        <>
          <p>No files or folders match “{query.trim()}”.</p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => setQuery('')}>Clear search</Button>
        </>
      ) : (
        <>
          <p>This folder is empty.{capabilities.canWrite ? ' Upload a file or create a folder to get started.' : ''}</p>
          {capabilities.canWrite ? (
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <Button type="button" size="sm" onClick={() => fileInputRef.current?.click()}><UploadCloud className="size-4" /> Upload</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => { setNewFolderError(null); beginOverlay('newFolder'); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> New folder</Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  ) : view === 'grid' ? (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5" aria-label="Library items">
      {items.map(renderGridCard)}
    </ul>
  ) : (
    <ul className="divide-y rounded-lg border" aria-label="Library items">
      {items.map(renderListRow)}
    </ul>
  );

  const recycleGridCard = (entry: RecycleEntry) => {
    const typedId = `${entry.kind}:${entry.id}`;
    const isSelected = selected.has(typedId);
    return (
      <li key={typedId}>
        <div className={cn('rounded-lg border bg-background', isSelected && 'border-primary bg-primary/5 ring-1 ring-primary')}>
          <button
            type="button"
            className="block w-full rounded-t-lg p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-pressed={isSelected}
            aria-label={`Select ${entry.name}`}
            onClick={(e) => recycleSelectClick(entry, e)}
            onContextMenu={(e) => e.preventDefault()}
            {...recycleLongPress(entry)}
          >
            <span className="flex aspect-[4/3] items-center justify-center rounded bg-muted/40">
              {entry.kind === 'folder' ? <FolderIcon className="size-12 text-amber-500" /> : <span className="flex size-full items-center justify-center"><KindIcon mimeType="" large /></span>}
            </span>
            <span className="mt-1.5 block truncate text-sm font-medium">{entry.name}</span>
            <span className="block truncate text-xs text-muted-foreground">Was: {entry.originalPath}</span>
            <span className="block text-xs text-muted-foreground">
              Deleted {new Date(entry.deletedAt).toLocaleDateString()}
              {entry.sizeBytes != null ? ` · ${formatSize(entry.sizeBytes)}` : ''}
              {entry.referenceCount > 0 ? ` · ${entry.referenceCount} ref${entry.referenceCount === 1 ? '' : 's'}` : ''}
            </span>
          </button>
          <div className="flex gap-1 px-2 pb-2">
            {capabilities.canRestore ? (
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void restoreRecycleEntries([entry])}>
                <RotateCcw className="size-4" /> Restore
              </Button>
            ) : null}
            {capabilities.canPermanentDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => { beginOverlay('confirmPermanent'); setConfirmPermanent(entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] }); }}
              >
                Delete forever
              </Button>
            ) : null}
          </div>
        </div>
      </li>
    );
  };

  const recycleListRow = (entry: RecycleEntry) => {
    const typedId = `${entry.kind}:${entry.id}`;
    const isSelected = selected.has(typedId);
    return (
      <li key={typedId} className={cn('flex items-center gap-3 px-3 py-2.5', isSelected && 'bg-primary/5 ring-1 ring-primary ring-inset')}>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-pressed={isSelected}
          aria-label={`Select ${entry.name}`}
          onClick={(e) => recycleSelectClick(entry, e)}
          onContextMenu={(e) => e.preventDefault()}
          {...recycleLongPress(entry)}
        >
          {entry.kind === 'folder' ? <FolderIcon className="size-8 shrink-0 text-amber-500" /> : <FileText className="size-8 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{entry.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              Was: {entry.originalPath} · deleted {new Date(entry.deletedAt).toLocaleString()}
              {entry.sizeBytes != null ? ` · ${formatSize(entry.sizeBytes)}` : ''}
              {entry.referenceCount > 0 ? ` · ${entry.referenceCount} reference${entry.referenceCount === 1 ? '' : 's'}` : ''}
            </span>
          </span>
        </button>
        {capabilities.canRestore ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void restoreRecycleEntries([entry])}>
            <RotateCcw className="size-4" /> Restore
          </Button>
        ) : null}
        {capabilities.canPermanentDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={() => { beginOverlay('confirmPermanent'); setConfirmPermanent(entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] }); }}
          >
            Delete forever
          </Button>
        ) : null}
      </li>
    );
  };

  const restoreRecycleEntries = async (entries: RecycleEntry[]) => {
    if (busy || entries.length === 0) return;
    setBusy(true);
    const res = await restoreMediaAction({
      assetIds: entries.filter((e) => e.kind === 'asset').map((e) => e.id),
      folderIds: entries.filter((e) => e.kind === 'folder').map((e) => e.id),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error ?? 'Restore failed.');
      return;
    }
    toast.success(`Restored ${res.data.restoredAssets + res.data.restoredFolders} item${res.data.restoredAssets + res.data.restoredFolders === 1 ? '' : 's'}.`);
    setSelected(new Set());
    void load();
  };

  const viewToggle = (
    <div className="flex items-center gap-1" role="group" aria-label="View mode">
      <Button type="button" variant={view === 'grid' ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => changeView('grid')} aria-label="Grid view" aria-pressed={view === 'grid'}><Grid2x2 className="size-4" /></Button>
      <Button type="button" variant={view === 'list' ? 'secondary' : 'ghost'} size="icon-sm" onClick={() => changeView('list')} aria-label="List view" aria-pressed={view === 'list'}><List className="size-4" /></Button>
    </div>
  );

  const recycleContent = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Recycle bin</h2>
        <span className="text-sm text-muted-foreground">Deleted files and folders are kept here until restored or permanently deleted.</span>
        <span className="ml-auto flex items-center gap-2">
          {viewToggle}
          {capabilities.canPermanentDelete && recycleEntries.length > 0 ? (
            <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => { beginOverlay('confirmEmpty'); setConfirmEmptyBin(true); }}>
              <Trash2 className="size-4" /> Empty recycle bin
            </Button>
          ) : null}
        </span>
      </div>
      {visibleRecycleEntries.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">The recycle bin is empty.</div>
      ) : view === 'grid' ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" aria-label="Recycle bin items">
          {visibleRecycleEntries.map(recycleGridCard)}
        </ul>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label="Recycle bin items">
          {visibleRecycleEntries.map(recycleListRow)}
        </ul>
      )}
    </div>
  );

  // -- Chrome pieces ----------------------------------------------------------

  const breadcrumbsBar = searching ? (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <span className="truncate text-muted-foreground">
        Results for “<span className="font-medium text-foreground">{query.trim()}</span>”
      </span>
      <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={() => setQuery('')} aria-label="Clear search">
        <X className="size-4" /> Clear
      </Button>
    </div>
  ) : (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm whitespace-nowrap">
      {breadcrumbs.map((crumb, index) => (
        <span key={`${crumb.id ?? 'root'}-${index}`} className="flex items-center gap-1">
          {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
          <button
            type="button"
            className={cn('rounded px-1 py-0.5 font-medium hover:bg-accent', index < breadcrumbs.length - 1 && 'text-muted-foreground')}
            aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
            onClick={() => navigateTo({ folderId: crumb.id, recycle: false })}
          >
            {crumb.name}
          </button>
        </span>
      ))}
    </nav>
  );

  const navButtons = (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Navigation history">
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Back" disabled={!canGoBack} onClick={goBack}><ArrowLeft className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Forward" disabled={!canGoForward} onClick={goForward}><ArrowRight className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Up one level" disabled={recycle || folderId === null} onClick={navigateUp}><ArrowUp className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Root folder" disabled={recycle || folderId === null} onClick={() => navigateTo({ folderId: null, recycle: false })}><Home className="size-4" /></Button>
    </div>
  );


  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 basis-full sm:max-w-xs sm:basis-auto">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search files and folders…"
          className="pr-8 pl-8"
          aria-label="Search media library"
        />
        {query ? (
          <button type="button" aria-label="Clear search" className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => setQuery('')}>
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      <select value={kind} onChange={(e) => setKind(e.target.value as KindKey)} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="File type filter">
        <option value="all">All types</option>
        <option value="images">Images</option>
        <option value="documents">Documents</option>
        <option value="media">Audio &amp; video</option>
      </select>
      <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Sort files">
        <option value="name">Name</option>
        <option value="date">Newest</option>
        <option value="size">Size</option>
        <option value="type">Type</option>
      </select>
      {/* View toggle is available at every size; the choice persists locally. */}
      {viewToggle}
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      {capabilities.canWrite ? (
        <>
          <input ref={fileInputRef} type="file" multiple className="sr-only" aria-hidden tabIndex={-1} onChange={(e) => { void handleFiles(e.currentTarget.files); e.currentTarget.value = ''; }} />
          <Button type="button" size="sm" aria-label="Upload files" onClick={() => fileInputRef.current?.click()}><UploadCloud className="size-4" /> <span className="hidden sm:inline">Upload</span></Button>
          <Button type="button" variant="outline" size="sm" aria-label="New folder" onClick={() => { setNewFolderError(null); beginOverlay('newFolder'); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> <span className="hidden sm:inline">New folder</span></Button>
        </>
      ) : null}
    </div>
  );

  const uploadsBar = uploads.length > 0 ? (
    <div className="space-y-2" aria-label="Upload progress">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">Uploads</span>
        {!uploads.some((u) => u.status === 'uploading') ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setUploads([])}>Clear</Button>
        ) : null}
      </div>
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

  const selectionSummary = (assetCount: number, folderCount: number) => {
    const parts: string[] = [];
    if (assetCount > 0) parts.push(`${assetCount} file${assetCount === 1 ? '' : 's'}`);
    if (folderCount > 0) parts.push(`${folderCount} folder${folderCount === 1 ? '' : 's'}`);
    return parts.join(' and ');
  };

  const browserSelectionBar = !recycle && selectedItems.length > 0 ? (
    <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Selected items">
      <span className="font-medium">
        {selectedItems.length} selected{' '}
        <span className="font-normal text-muted-foreground">
          ({selectionSummary(selectedItems.filter((i) => i.kind === 'asset').length, selectedItems.filter((i) => i.kind === 'folder').length)})
        </span>
      </span>
      <Button type="button" variant="outline" size="sm" onClick={selectAllVisible}>Select all</Button>
      {capabilities.canEdit ? (
        <>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('move')}><MoveRight className="size-4" /> Move</Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('copy')}><Copy className="size-4" /> Copy</Button>
        </>
      ) : null}
      {capabilities.canDelete ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} className="text-destructive hover:text-destructive" onClick={requestTrashSelection}>
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Clear</Button>
    </div>
  ) : null;

  const recycleSelectionBar = recycle && selectedRecycleEntries.length > 0 ? (
    <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Selected recycle bin items">
      <span className="font-medium">
        {selectedRecycleEntries.length} selected{' '}
        <span className="font-normal text-muted-foreground">
          ({selectionSummary(selectedRecycleEntries.filter((e) => e.kind === 'asset').length, selectedRecycleEntries.filter((e) => e.kind === 'folder').length)})
        </span>
      </span>
      <Button type="button" variant="outline" size="sm" onClick={selectAllVisible}>Select all</Button>
      {capabilities.canRestore ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void restoreRecycleEntries(selectedRecycleEntries)}>
          <RotateCcw className="size-4" /> Restore
        </Button>
      ) : null}
      {capabilities.canPermanentDelete ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          className="text-destructive hover:text-destructive"
          onClick={() => { beginOverlay('confirmPermanent'); setConfirmPermanent({ assetIds: selectedRecycleEntries.filter((e) => e.kind === 'asset').map((e) => e.id), folderIds: selectedRecycleEntries.filter((e) => e.kind === 'folder').map((e) => e.id) }); }}
        >
          <Trash2 className="size-4" /> Delete forever
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Clear</Button>
    </div>
  ) : null;

  const activeSelectionBar = recycle ? recycleSelectionBar : browserSelectionBar;

  const treeAside = (
    <aside className="hidden lg:block" aria-label="Folders">
      <div className="space-y-0.5">
        <button
          type="button"
          onClick={() => navigateTo({ folderId: null, recycle: false })}
          aria-current={!recycle && folderId === null ? 'page' : undefined}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent', !recycle && folderId === null && 'bg-accent')}
        >
          <FolderIcon className="size-4 shrink-0 text-amber-500" /> All files
        </button>
        {treeRows.map(({ folder, depth, hasChildren }) => {
          const isCurrent = !recycle && folderId === folder.id;
          const isCollapsed = collapsed.has(folder.id);
          return (
            <div
              key={folder.id}
              className={cn('flex items-center rounded-md hover:bg-accent', isCurrent && 'bg-accent font-medium', dragOverFolderId === folder.id && 'outline-dashed outline-1 outline-primary')}
              style={{ paddingLeft: `${4 + depth * 14}px` }}
              {...folderDropHandlers(folder)}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label={isCollapsed ? `Expand ${folder.name}` : `Collapse ${folder.name}`}
                  aria-expanded={!isCollapsed}
                  onClick={() => setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(folder.id)) next.delete(folder.id);
                    else next.add(folder.id);
                    return next;
                  })}
                >
                  {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                </button>
              ) : (
                <span className="w-5 shrink-0" />
              )}
              <button
                type="button"
                onClick={() => navigateTo({ folderId: folder.id, recycle: false })}
                aria-current={isCurrent ? 'page' : undefined}
                className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-1.5 text-left text-sm"
              >
                <FolderIcon className="size-4 shrink-0 text-amber-500" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              </button>
              {itemMenuButton(toFolderItem(folder), 'shrink-0')}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => navigateTo({ folderId, recycle: true })}
          aria-current={recycle ? 'page' : undefined}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground', recycle && 'bg-accent font-medium text-foreground')}
        >
          <Trash2 className="size-4 shrink-0" /> Recycle bin
        </button>
      </div>
    </aside>
  );

  const detailsPanel = (() => {
    if (selectedItems.length > 1) {
      return (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Details</h2>
          <p className="text-sm text-muted-foreground">
            {selectedItems.length} items selected ({selectionSummary(selectedItems.filter((i) => i.kind === 'asset').length, selectedItems.filter((i) => i.kind === 'folder').length)}).
          </p>
          <p className="text-sm text-muted-foreground">Select a single item to see its preview, metadata and references.</p>
        </div>
      );
    }
    if (singleSelectedItem?.kind === 'folder') {
      const folder = singleSelectedItem.folder;
      const isCurrent = folder.id === folderId && !searching;
      const subfolders = childCountByParent.get(folder.id) ?? 0;
      return (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Details</h2>
          <div className="flex h-32 items-center justify-center rounded-lg border bg-muted/30">
            <FolderIcon className="size-16 text-amber-500" />
          </div>
          <dl className="space-y-1.5 text-sm">
            <div><dt className="text-xs text-muted-foreground">Name</dt><dd className="font-medium break-all">{folder.name}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Location</dt><dd className="break-all">{folder.path}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Type</dt><dd>Folder</dd></div>
            <div><dt className="text-xs text-muted-foreground">Subfolders</dt><dd>{subfolders}</dd></div>
            {isCurrent ? <div><dt className="text-xs text-muted-foreground">Contents</dt><dd>{items.length} item{items.length === 1 ? '' : 's'} shown</dd></div> : null}
            <div><dt className="text-xs text-muted-foreground">Created</dt><dd>{new Date(folder.createdAt).toLocaleString()}</dd></div>
          </dl>
          {renderButtonActions(folderMenuActions(folder))}
        </div>
      );
    }
    if (singleSelectedItem?.kind === 'asset') {
      const asset = detail?.asset ?? singleSelectedItem.asset;
      return (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Details</h2>
          <div className="overflow-hidden rounded-lg border bg-muted/30">
            {asset.mimeType.startsWith('image/') ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={asset.url} alt={asset.altText ?? asset.filename} className="max-h-48 w-full object-contain" />
            ) : (
              <div className="flex h-32 items-center justify-center"><KindIcon mimeType={asset.mimeType} large /></div>
            )}
          </div>
          <dl className="space-y-1.5 text-sm">
            <div><dt className="text-xs text-muted-foreground">Filename</dt><dd className="font-medium break-all">{asset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Location</dt><dd className="break-all">{detail?.folderPath ? `${detail.folderPath}/` : ''}{asset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{asset.mimeType}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Size</dt><dd>{formatSize(asset.sizeBytes)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">References</dt><dd>{asset.referenceCount}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Uploaded</dt><dd>{new Date(asset.createdAt).toLocaleString()}</dd></div>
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
          ) : detail ? (
            <p className="text-xs text-muted-foreground">Not referenced anywhere yet.</p>
          ) : null}
          {capabilities.canEdit ? (
            <AltTextEditor asset={asset} onSaved={() => void load()} />
          ) : asset.altText ? (
            <div><h3 className="text-xs font-medium text-muted-foreground">Default alt text</h3><p className="text-sm">{asset.altText}</p></div>
          ) : null}
          {renderButtonActions(assetMenuActions(asset))}
        </div>
      );
    }
    return (
      <div className="space-y-4">
        <h2 className="text-sm font-semibold">Details</h2>
        <p className="text-sm text-muted-foreground">Select a file or folder to see its preview, metadata and references.</p>
      </div>
    );
  })();

  const targetNamesPreview = (assetIds: string[], folderIds: string[], source: 'browser' | 'recycle') => {
    const names = [
      ...assetIds.map((id) => (source === 'recycle' ? recycleEntries.find((e) => e.id === id)?.name : nameOfAssetId(id)) ?? 'File'),
      ...folderIds.map((id) => (source === 'recycle' ? recycleEntries.find((e) => e.id === id)?.name : tree.find((f) => f.id === id)?.name) ?? 'Folder'),
    ];
    if (names.length === 0) return '';
    return `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`;
  };

  const dialogs = (
    <>
      <MediaViewer asset={viewer} onClose={() => { endOverlay('viewer'); setViewer(null); }} />

      {/* Single shared dropdown (desktop): anchored at the invoking button
          or at the right-click point; one barrier entry covers it. */}
      <DropdownMenu open={!!menuState} onOpenChange={(open) => { if (!open) { setMenuState(null); endOverlay('menu'); } }}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed z-0 size-px opacity-0"
            style={{ left: menuState?.x ?? 0, top: menuState?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align={menuState?.align ?? 'start'} className="w-52">
          {menuState ? renderDropdownActions(actionsForItem(menuState.item)) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Touch action sheet */}
      <DraggableBottomSheet
        open={!!actionsItem}
        onOpenChange={(open) => { if (!open) { setActionsItem(null); endOverlay('actions'); } }}
        title={actionsItem ? itemName(actionsItem) : 'Actions'}
        defaultHeight={0.5}
      >
        {actionsItem ? <div className="p-2">{renderButtonActions(actionsForItem(actionsItem))}</div> : null}
      </DraggableBottomSheet>

      {/* Rename (touch / small screens use the dialog; desktop renames inline) */}
      <ResponsiveDialog
        mobileDefaultHeight={0.55}
        open={!!renameDialogItem}
        onOpenChange={(open) => { if (!open) { setRenameDialogItem(null); endOverlay('renameDialog'); } }}
        title={renameDialogItem?.kind === 'folder' ? 'Rename folder' : 'Rename file'}
        description="The previous URL keeps working through a redirect alias."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setRenameDialogItem(null); endOverlay('renameDialog'); }}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void submitRenameDialog()} disabled={busy || !renameDraft.trim()}>Rename</Button>
          </>
        }
      >
        <div className="space-y-2">
          <Label htmlFor="media-rename">New name</Label>
          <Input
            id="media-rename"
            value={renameDraft}
            onChange={(e) => { setRenameDraft(e.target.value); setRenameError(null); }}
            autoFocus
            disabled={busy}
            aria-invalid={!!renameError}
            onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void submitRenameDialog(); }}
          />
          {renameDialogItem?.kind === 'asset' ? (
            <p className="text-xs text-muted-foreground">Leave the extension off to keep the current one. It can only change between equivalent formats (for example .jpg ↔ .jpeg) — the file type itself cannot change.</p>
          ) : null}
          {renameError ? <p role="alert" className="text-sm text-destructive">{renameError}</p> : null}
        </div>
      </ResponsiveDialog>

      {/* Move / copy destination picker */}
      <ResponsiveDialog
        mobileDefaultHeight={0.7}
        open={!!moveCopy}
        onOpenChange={(open) => { if (!open) { setMoveCopy(null); endOverlay('moveCopy'); } }}
        title={moveCopy ? `${moveCopy.mode === 'move' ? 'Move' : 'Copy'} to folder` : ''}
        description={
          moveCopy
            ? `${selectionSummary(moveCopy.typedIds.filter((t) => t.startsWith('asset:')).length, moveCopy.typedIds.filter((t) => t.startsWith('folder:')).length)} will be ${moveCopy.mode === 'move' ? 'moved' : 'copied'} to the chosen folder. Files keep working at their old URLs.`
            : ''
        }
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setMoveCopy(null); endOverlay('moveCopy'); }}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !moveCopy}
              onClick={async () => {
                if (!moveCopy) return;
                const target = { mode: moveCopy.mode, typedIds: moveCopy.typedIds, destFolderId: moveCopyDest };
                endOverlay('moveCopy');
                setMoveCopy(null);
                await executeMoveCopy(target);
              }}
            >
              {moveCopy?.mode === 'move' ? 'Move here' : 'Copy here'}
            </Button>
          </>
        }
      >
        <FolderPicker tree={tree} value={moveCopyDest} onChange={setMoveCopyDest} disabledIds={moveCopyDisabled} />
      </ResponsiveDialog>

      {/* New folder */}
      <ResponsiveDialog
        mobileDefaultHeight={0.55}
        open={newFolderOpen}
        onOpenChange={(open) => { if (!open) { setNewFolderOpen(false); endOverlay('newFolder'); } }}
        title="New folder"
        description={`Inside ${searching ? 'the current folder' : (breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files')}.`}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setNewFolderOpen(false); endOverlay('newFolder'); }}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void doCreateFolder()} disabled={busy || !newFolderName.trim()}>Create folder</Button>
          </>
        }
      >
        <div className="space-y-2">
          <Label htmlFor="media-new-folder">Folder name</Label>
          <Input
            id="media-new-folder"
            value={newFolderName}
            onChange={(e) => { setNewFolderName(e.target.value); setNewFolderError(null); }}
            autoFocus
            disabled={busy}
            aria-invalid={!!newFolderError}
            onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void doCreateFolder(); }}
          />
          {newFolderError ? <p role="alert" className="text-sm text-destructive">{newFolderError}</p> : null}
        </div>
      </ResponsiveDialog>

      {/* Confirm: trash */}
      <ConfirmDialog
        open={!!confirmDelete}
        onOpenChange={(open) => { if (!open) { setConfirmDelete(null); endOverlay('confirmTrash'); } }}
        title="Move to recycle bin?"
        description={
          confirmDelete
            ? `Move ${selectionSummary(confirmDelete.assetIds.length, confirmDelete.folderIds.length) || 'these items'} to the recycle bin? ${targetNamesPreview(confirmDelete.assetIds, confirmDelete.folderIds, 'browser')}. They stay recoverable until permanently deleted. Items still referenced by other records will be refused and named.`
            : ''
        }
        confirmLabel="Move to recycle bin"
        loading={busy}
        onConfirm={() => { if (confirmDelete) void executeTrash(confirmDelete); }}
      />

      {/* Confirm: permanent delete */}
      <ConfirmDialog
        open={!!confirmPermanent}
        onOpenChange={(open) => { if (!open) { setConfirmPermanent(null); endOverlay('confirmPermanent'); } }}
        title="Delete permanently?"
        description={
          confirmPermanent
            ? `Permanently delete ${selectionSummary(confirmPermanent.assetIds.length, confirmPermanent.folderIds.length) || 'these items'}? ${targetNamesPreview(confirmPermanent.assetIds, confirmPermanent.folderIds, 'recycle')}. This removes the physical files and cannot be undone. Referenced items are refused by the server.`
            : ''
        }
        confirmLabel="Delete permanently"
        loading={busy}
        onConfirm={() => { if (confirmPermanent) void executePermanentDelete(confirmPermanent); }}
      />

      {/* Confirm: empty bin */}
      <ConfirmDialog
        open={confirmEmptyBin}
        onOpenChange={(open) => { if (!open) { setConfirmEmptyBin(false); endOverlay('confirmEmpty'); } }}
        title="Empty the recycle bin?"
        description={`Everything in the recycle bin (${recycleEntries.length} item${recycleEntries.length === 1 ? '' : 's'}) will be permanently deleted, except items that are still referenced — those are kept and reported.`}
        confirmLabel="Empty recycle bin"
        loading={busy}
        onConfirm={async () => {
          setBusy(true);
          const res = await emptyRecycleBinAction({});
          setBusy(false);
          endOverlay('confirmEmpty');
          setConfirmEmptyBin(false);
          if (res.ok) {
            toast.success(`Deleted ${res.data.deleted} item${res.data.deleted === 1 ? '' : 's'}.`);
            if (res.data.skipped.length) toast.warning(`Kept (still referenced): ${res.data.skipped.join(', ')}`);
          } else toast.error(res.error);
          void load();
        }}
      />
    </>
  );

  const errorBox = error && !loading ? (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
      <span className="min-w-0 flex-1">{error}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Retry</Button>
    </div>
  ) : null;

  return (
    <div className={cn('space-y-3 pb-24 lg:pb-8', activeSelectionBar !== null && 'pb-40 lg:pb-28')}>
      <div className="flex items-center gap-2">
        {navButtons}
        <div className="min-w-0 flex-1">{breadcrumbsBar}</div>
        {!recycle ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 lg:hidden"
            aria-label="Recycle bin"
            onClick={() => navigateTo({ folderId, recycle: true })}
          >
            <Trash2 className="size-4" />
          </Button>
        ) : null}
        {recycle && !searching ? (
          <Button type="button" variant="outline" size="sm" onClick={() => navigateTo({ folderId, recycle: false })}>
            <ArrowLeft className="size-4" /> Back to library
          </Button>
        ) : null}
      </div>
      {!recycle ? toolbar : null}
      {!recycle ? uploadsBar : null}

      <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)_320px]">
        {treeAside}
        <section className="min-w-0 space-y-3" aria-label={recycle ? 'Recycle bin' : 'Library items'}>
          {errorBox}
          {loading ? (
            <LoadingRow />
          ) : (
            <div
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('Files')) {
                  e.preventDefault();
                  setContainerDrag(true);
                }
              }}
              onDragLeave={() => setContainerDrag(false)}
              onDrop={(e) => {
                setContainerDrag(false);
                if (e.dataTransfer.files.length > 0) {
                  e.preventDefault();
                  void handleFiles(e.dataTransfer.files);
                }
              }}
              className={cn(containerDrag && 'rounded-lg outline-dashed outline-2 outline-primary')}
            >
              {recycle ? recycleContent : browserContent}
            </div>
          )}
        </section>
        <aside className="hidden lg:block" aria-label="Item details">
          <div className="sticky top-4 rounded-lg border p-4">{recycle ? (
            <div className="space-y-3">
              <h2 className="text-sm font-semibold">Recycle bin</h2>
              <p className="text-sm text-muted-foreground">
                {recycleEntries.length} item{recycleEntries.length === 1 ? '' : 's'} awaiting restore or permanent deletion.
              </p>
              <p className="text-sm text-muted-foreground">Restoring a file or folder also restores any trashed folders above it.</p>
            </div>
          ) : detailsPanel}</div>
        </aside>
      </div>

      {/* Floating selection bar: fixed on every viewport so appearing on
          the first click never shifts layout (which would break the
          second click of a double-click). On phones it docks above the
          app bottom navigation; on desktop it centers as a pill. */}
      {activeSelectionBar !== null ? (
        <div className="fixed inset-x-3 bottom-[calc(var(--mobile-bottom-nav-height,3.75rem)+0.5rem+env(safe-area-inset-bottom))] z-30 lg:inset-x-auto lg:right-auto lg:bottom-6 lg:left-1/2 lg:-translate-x-1/2">
          <div className="mx-auto w-fit max-w-full rounded-lg border bg-background/95 px-3 py-2 shadow-lg backdrop-blur">
            {activeSelectionBar}
          </div>
        </div>
      ) : null}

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

function KindIcon({ mimeType, large = false }: { mimeType: string; large?: boolean }) {
  const cls = large ? 'size-10 text-muted-foreground' : 'size-5 text-muted-foreground';
  if (mimeType.startsWith('video/')) return <Video className={cls} />;
  if (mimeType.startsWith('audio/')) return <Music className={cls} />;
  return <FileText className={cls} />;
}

/**
 * Desktop inline rename: pre-filled with the current name, filename stem
 * selected, Enter commits, Esc cancels, blur commits, errors stay inline
 * and the input disables while submitting so a rename cannot double-fire.
 */
function InlineRenameInput({
  initialName,
  onSubmit,
  onDone,
}: {
  initialName: string;
  onSubmit: (name: string) => Promise<string | null>;
  onDone: () => void;
}) {
  const [draft, setDraft] = React.useState(initialName);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const settledRef = React.useRef(false);

  React.useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const dot = initialName.lastIndexOf('.');
    const end = dot > 0 ? dot : initialName.length;
    try {
      el.setSelectionRange(0, end);
    } catch {
      /* selection unsupported — focus alone is fine */
    }
  }, [initialName]);

  const finish = React.useCallback(() => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDone();
  }, [onDone]);

  const submittingRef = React.useRef(false);

  // The input is disabled while submitting, which drops focus to <body>.
  // Refocus after the error render commits (calling focus() synchronously
  // after setBusy(false) is a no-op because the input is still disabled
  // until React flushes). Without this, Escape never reaches the input.
  React.useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  const commit = async () => {
    if (settledRef.current || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    const err = await onSubmit(draft);
    submittingRef.current = false;
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    finish();
  };

  return (
    <div
      className="space-y-1"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onKeyPress={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        <Input
          ref={inputRef}
          value={draft}
          disabled={busy}
          aria-label="New name"
          aria-invalid={!!error}
          className="h-8"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              settledRef.current = true;
              onDone();
            }
          }}
          onKeyUp={(e) => e.stopPropagation()}
          onBlur={() => {
            if (!settledRef.current && !submittingRef.current) void commit();
          }}
        />
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">{error}</p>
      ) : null}
    </div>
  );
}

function FolderPicker({
  tree,
  value,
  onChange,
  disabledIds,
}: {
  tree: MediaFolderDto[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabledIds?: ReadonlySet<string>;
}) {
  return (
    <div className="max-h-72 space-y-0.5 overflow-y-auto" role="radiogroup" aria-label="Destination folder">
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        onClick={() => onChange(null)}
        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent', value === null && 'bg-accent font-medium')}
      >
        <FolderIcon className="size-4 shrink-0 text-amber-500" /> All files (root)
        {value === null ? <Check className="ml-auto size-4" /> : null}
      </button>
      {tree.map((folder) => {
        const depth = folder.path.split('/').length - 1;
        const disabled = disabledIds?.has(folder.id) ?? false;
        return (
          <button
            key={folder.id}
            type="button"
            role="radio"
            aria-checked={value === folder.id}
            disabled={disabled}
            title={disabled ? 'A selected folder cannot be moved into itself or a subfolder' : undefined}
            onClick={() => onChange(folder.id)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent',
              value === folder.id && 'bg-accent font-medium',
              disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent',
            )}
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
