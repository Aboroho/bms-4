'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Home,
  Loader2,
  MoreHorizontal,
  MoveRight,
  PanelLeft,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Trash2,
  UploadCloud,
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
import {
  MediaAssetThumb,
  MediaBreadcrumbs,
  MediaKindIcon,
  MediaViewToggle,
  assetTypedId,
  folderTypedId,
  mediaItemName as itemName,
  readStoredMediaView,
  storeMediaView,
  toAssetItem,
  toFolderItem,
  useMediaListing,
  type MediaItem,
  type MediaKindKey,
  type MediaRecycleEntry,
  type MediaSortDir,
  type MediaSortKey,
} from './media-explorer';
import {
  buildAssetMenuActions,
  buildFolderMenuActions,
  buildItemMenuActions,
  type MediaClipboard,
  type MediaItemActionDeps,
  type MenuAction,
} from './media-actions';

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

type SortKey = MediaSortKey;
type KindKey = MediaKindKey;

type NavView = { folderId: string | null; recycle: boolean };

/**
 * History ownership: folder/recycle navigation is real router entries
 * (`?folder=` / `?view=recycle`) driven by a mirror stack for the
 * Back/Forward buttons. Dialogs and bottom sheets register with the
 * global overlay-history guard (`useOverlayHistoryGuard` in the shared
 * roots), which closes the topmost overlay on Back. The ONE exception is
 * the desktop context menu (Radix DropdownMenu is not guard-wired): it
 * owns a same-URL barrier entry here — see `pushBarrier`.
 */

function mediaUrlForView(v: NavView): string {
  const params = new URLSearchParams();
  if (v.folderId) params.set('folder', v.folderId);
  if (v.recycle) params.set('view', 'recycle');
  const qs = params.toString();
  const path = window.location.pathname || '/media';
  return qs ? `${path}?${qs}` : path;
}
/** Overlays that can own the context-menu barrier session after a swap. */
type OverlayKind = 'menu' | 'viewer' | 'moveCopy' | 'confirmTrash';

type MenuState = { item: MediaItem; x: number; y: number; align: 'start' | 'end' };
type MoveCopyState = { mode: 'move' | 'copy'; typedIds: string[] } | null;
type ConfirmState = { assetIds: string[]; folderIds: string[] } | null;
type RecycleEntry = MediaRecycleEntry;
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
  const [sortDir, setSortDir] = React.useState<MediaSortDir>('asc');
  // Listing data (folders/assets/tree/breadcrumbs/recycle entries) is
  // owned by useMediaListing below — the same hook the picker uses.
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
  const [clipboard, setClipboard] = React.useState<MediaClipboard>(null);
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [dragOverFolderId, setDragOverFolderId] = React.useState<string | null>(null);
  const [containerDrag, setContainerDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [canGoBack, setCanGoBack] = React.useState(false);
  const [canGoForward, setCanGoForward] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const uploadFilesRef = React.useRef(new Map<string, File>());
  const uploadAbortRef = React.useRef<AbortController | null>(null);
  const anchorRef = React.useRef<string | null>(null);
  // (Listing sequence guard moved into useMediaListing.)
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
    // A live menu barrier belongs to the outgoing view; close the menu
    // and release it before pushing so the new entry is not stacked on
    // top of a live barrier.
    if (barrierRef.current) {
      barrierRef.current = false;
      overlayRef.current = null;
      setMenuState(null);
    }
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

  /** Opens the barrier session for the desktop context menu. */
  const beginMenuSession = React.useCallback(() => {
    overlayRef.current = 'menu';
    pushBarrier();
  }, [pushBarrier]);

  /**
   * Hands the live barrier to a replacement overlay opened FROM the menu
   * (viewer, move/copy dialog, trash confirmation): the same entry now
   * covers that overlay, and the popstate handler closes it on Back
   * exactly as it would the menu. No-op without a live barrier — direct
   * opens are covered by the global overlay guard alone.
   */
  const adoptOverlay = React.useCallback((kind: OverlayKind) => {
    if (barrierRef.current) overlayRef.current = kind;
  }, []);

  /**
   * Releases the menu barrier when the menu action opened NO replacement
   * overlay (inline rename, copy URL, download): the barrier entry is
   * still the current entry, so pop it for real — leaving it spent would
   * eat the next Back press on a duplicate entry. The resulting popstate
   * finds `barrierRef` already clear and the URL unchanged, so both this
   * handler and the router ignore it.
   */
  const releaseMenuSession = React.useCallback(() => {
    if (!barrierRef.current) {
      overlayRef.current = null;
      return;
    }
    barrierRef.current = false;
    overlayRef.current = null;
    syncNavButtons();
    if (typeof window !== 'undefined') window.history.back();
  }, [syncNavButtons]);

  const closeTopOverlay = React.useCallback(() => {
    const kind = overlayRef.current;
    overlayRef.current = null;
    if (kind === 'menu') setMenuState(null);
    else if (kind === 'viewer') setViewer(null);
    else if (kind === 'moveCopy') setMoveCopy(null);
    else if (kind === 'confirmTrash') setConfirmDelete(null);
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
    const stored = readStoredMediaView();
    if (stored) setView(stored);
  }, []);

  const changeView = (v: 'grid' | 'list') => {
    setView(v);
    storeMediaView(v);
  };

  // -------------------------------------------------------------------------
  // Data loading (stale responses are dropped)
  // -------------------------------------------------------------------------

  // Shared listing source (the picker uses the same hook): folder/search
  // contents, tree and recycle entries with stale-response dropping.
  // `load` keeps its name so every post-mutation refresh stays one call.
  const { folders, assets, breadcrumbs, tree, recycleEntries, loading, error, reload: load } = useMediaListing({
    folderId,
    kind,
    sort,
    sortDir,
    query: debouncedQuery,
    recycle,
    includeTree: true,
    onFolderUnavailable: () => {
      // Deleted/trashed deep-link or the open folder vanished: land on
      // the root with a clean URL instead of a stuck error state.
      navigateTo({ folderId: null, recycle: false }, 'replace');
      toast.warning('That folder is no longer available.');
    },
  });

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
    // From the context menu the barrier session carries over; opened
    // directly (double-click/Enter) the global guard covers it alone.
    adoptOverlay('viewer');
    setViewer(asset);
  }, [adoptOverlay]);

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
        // Long-press enters selection mode with this item selected
        // (Drive-style). Per-item actions stay on the ⋯ button, which
        // opens the touch sheet; opening a sheet here would hide the
        // selection bar behind it and break multi-select flows.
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

  // MenuAction + the action definitions themselves live in media-actions
  // (shared by context menu, inspector buttons, toolbar and touch sheet).

  const handleMenuButton = (item: MediaItem) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (isMobile) {
      // Touch sheet is a guard-registered drawer — no barrier needed.
      setActionsItem(item);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    beginMenuSession();
    setMenuState({ item, x: rect.right, y: rect.bottom + 4, align: 'end' });
  };

  const handleItemContextMenu = (item: MediaItem, e: React.MouseEvent) => {
    if (editingTypedId === item.typedId) return;
    e.preventDefault();
    if (isMobile) return;
    beginMenuSession();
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
    adoptOverlay('moveCopy');
    setMoveCopy({ mode, typedIds });
  };

  const startRenameItem = (item: MediaItem) => {
    // An edit session must never be mistaken for the second half of a
    // double-click: clearing the click tracker here (and when the editor
    // closes) stops the next click from opening the viewer over the
    // editor — the intermittent "rename does nothing" report.
    lastClickRef.current = null;
    if (isMobile) {
      setRenameDraft(itemName(item));
      setRenameError(null);
      setRenameDialogItem(item);
      return;
    }
    setEditingTypedId(item.typedId);
  };

  /** Clipboard paste into the folder being browsed (cut = move, copy = duplicate). */
  function pasteClipboard(): void {
    if (!clipboard) return;
    const target = {
      mode: clipboard.mode === 'cut' ? ('move' as const) : ('copy' as const),
      typedIds: clipboard.typedIds,
      destFolderId: folderId,
    };
    if (clipboard.mode === 'cut') setClipboard(null);
    void executeMoveCopy(target);
  }

  const itemActionDeps: MediaItemActionDeps = {
    canEdit: capabilities.canEdit,
    canDelete: capabilities.canDelete,
    clipboard,
    onPreview: openViewer,
    onOpenFolder: (folder) => navigateTo({ folderId: folder.id, recycle: false }),
    onRename: startRenameItem,
    onMoveTo: (item) => openMoveCopy('move', [item.typedId], item.kind === 'asset' ? item.asset.folderId : item.folder.parentId),
    onCopyTo: (item) => openMoveCopy('copy', [item.typedId], item.kind === 'asset' ? item.asset.folderId : item.folder.parentId),
    onCutItems: (typedIds) => {
      setClipboard({ mode: 'cut', typedIds });
      toast.info(`Cut ${typedIds.length} item${typedIds.length === 1 ? '' : 's'} — use Paste in this folder or another.`);
    },
    onCopyItems: (typedIds) => {
      setClipboard({ mode: 'copy', typedIds });
      toast.info(`Copied ${typedIds.length} item${typedIds.length === 1 ? '' : 's'} — use Paste in this folder or another.`);
    },
    onPaste: pasteClipboard,
    onCopyUrl: (asset) => void copyUrl(asset),
    onTrashAsset: (asset) => {
      adoptOverlay('confirmTrash');
      setConfirmDelete({ assetIds: [asset.id], folderIds: [] });
    },
    onTrashFolder: (folder) => {
      adoptOverlay('confirmTrash');
      setConfirmDelete({ assetIds: [], folderIds: [folder.id] });
    },
  };

  const assetMenuActions = (asset: MediaAssetDto): MenuAction[] => buildAssetMenuActions(asset, itemActionDeps);
  const folderMenuActions = (folder: MediaFolderDto): MenuAction[] => buildFolderMenuActions(folder, itemActionDeps);
  const actionsForItem = (item: MediaItem): MenuAction[] => buildItemMenuActions(item, itemActionDeps);

  /**
   * Runs a menu/sheet action. Desktop menu: the action may adopt the
   * barrier session for a replacement overlay (viewer/dialog/confirm);
   * if it didn't — inline rename, copy URL — release the barrier with a
   * real history pop so no spent entry eats the next Back. Touch sheet:
   * it is guard-registered like every dialog, so when the action opens a
   * replacement the sheet closes only AFTER that dialog has mounted and
   * registered (effect below) — never with an empty registry mid-swap,
   * which would make the guard pop the new dialog's sentinel.
   */
  const runMenuAction = (action: MenuAction) => {
    const fromMenuSession = overlayRef.current === 'menu';
    setMenuState(null);
    if ('onClick' in action) action.onClick();
    if (fromMenuSession && overlayRef.current === 'menu') releaseMenuSession();
    if (action.key === 'copy-url' || action.key === 'download') setActionsItem(null);
  };

  const handleDownloadClick = () => {
    const fromMenuSession = overlayRef.current === 'menu';
    setMenuState(null);
    setActionsItem(null);
    if (fromMenuSession) releaseMenuSession();
  };

  // Close the touch sheet once a replacement overlay it spawned is open
  // (see runMenuAction). Selection made by long-press is kept.
  React.useEffect(() => {
    if (!actionsItem) return;
    if (viewer || renameDialogItem || moveCopy || confirmDelete || confirmPermanent || confirmEmptyBin || newFolderOpen) {
      setActionsItem(null);
    }
  }, [actionsItem, viewer, renameDialogItem, moveCopy, confirmDelete, confirmPermanent, confirmEmptyBin, newFolderOpen]);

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
      className={cn('size-11 lg:size-9', className)}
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
    setRenameDialogItem(null);
  };

  const handleFiles = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files as ArrayLike<File>);
    // Uploads always land in the folder being browsed. Files are stashed
    // by progress-key so a failed row can be RETRIED with the same File;
    // one AbortController per batch backs the Cancel button.
    const destFolderId = folderId;
    const stamp = Date.now();
    const itemsIn: UploadProgressItem[] = list.map((f, i) => {
      const key = `${stamp}-${i}`;
      uploadFilesRef.current.set(key, f);
      return { key, filename: f.name, progress: 0, status: 'uploading' as const };
    });
    setUploads((prev) => [...prev, ...itemsIn]);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const results = await uploadMediaFiles(
      list,
      destFolderId,
      (percent) => {
        setUploads((prev) => prev.map((u) => (u.status === 'uploading' ? { ...u, progress: percent } : u)));
      },
      controller.signal,
    );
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
    if (failures.length > 0) {
      if (controller.signal.aborted) toast.info('Upload cancelled.');
      else toast.error(`${failures.length} upload${failures.length === 1 ? '' : 's'} failed.`);
    } else toast.success('Upload complete.');
    void load();
  };

  /** Retries one failed/cancelled upload row with its stashed File. */
  const retryUpload = async (item: UploadProgressItem) => {
    const file = uploadFilesRef.current.get(item.key);
    if (!file) return;
    setUploads((prev) => prev.map((u) => (u.key === item.key ? { ...u, status: 'uploading' as const, progress: 0, error: undefined } : u)));
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const [result] = await uploadMediaFiles(
      [file],
      folderId,
      (percent) => {
        setUploads((prev) => prev.map((u) => (u.key === item.key && u.status === 'uploading' ? { ...u, progress: percent } : u)));
      },
      controller.signal,
    );
    setUploads((prev) =>
      prev.map((u) =>
        u.key === item.key
          ? result.ok
            ? { ...u, status: 'done' as const, progress: 100, asset: result.asset }
            : { ...u, status: 'error' as const, error: result.error }
          : u,
      ),
    );
    if (result.ok) {
      toast.success('Upload complete.');
      void load();
    } else if (result.error !== 'Upload cancelled.') {
      toast.error(result.error ?? 'Upload failed.');
    }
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
        lastClickRef.current = null;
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
    return <MediaAssetThumb asset={item.asset} />;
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
                onDone={() => {
                  setEditingTypedId(null);
                  lastClickRef.current = null;
                }}
              />
              <p className="mt-1 truncate text-xs text-muted-foreground">{itemSubtitle(item)}</p>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="block w-full rounded-lg p-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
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
              onDone={() => {
                setEditingTypedId(null);
                lastClickRef.current = null;
              }}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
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
                <span className="flex size-10 shrink-0 items-center justify-center rounded bg-muted"><MediaKindIcon mimeType={item.asset.mimeType} /></span>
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
              <Button type="button" variant="outline" size="sm" onClick={() => { setNewFolderError(null); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> New folder</Button>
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
            className="block w-full rounded-t-lg p-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
            aria-pressed={isSelected}
            aria-label={`Select ${entry.name}`}
            onClick={(e) => recycleSelectClick(entry, e)}
            onContextMenu={(e) => e.preventDefault()}
            {...recycleLongPress(entry)}
          >
            <span className="flex aspect-[4/3] items-center justify-center rounded bg-muted/40">
              {entry.kind === 'folder' ? <FolderIcon className="size-12 text-amber-500" /> : <span className="flex size-full items-center justify-center"><MediaKindIcon mimeType="" className="size-10" /></span>}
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
                onClick={() => { setConfirmPermanent(entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] }); }}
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
          className="flex min-w-0 flex-1 items-center gap-3 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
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
            onClick={() => { setConfirmPermanent(entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] }); }}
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

  const viewToggle = <MediaViewToggle view={view} onChange={changeView} touchTargets />;

  const recycleContent = (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Recycle bin</h2>
        <span className="text-sm text-muted-foreground">Deleted files and folders are kept here until restored or permanently deleted.</span>
        <span className="ml-auto flex items-center gap-2">
          {viewToggle}
          {capabilities.canPermanentDelete && recycleEntries.length > 0 ? (
            <Button type="button" variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={() => { setConfirmEmptyBin(true); }}>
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

  const breadcrumbsBar = (
    <MediaBreadcrumbs
      breadcrumbs={breadcrumbs}
      onNavigate={(id) => navigateTo({ folderId: id, recycle: false })}
      searching={searching}
      query={query}
      onClearSearch={() => setQuery('')}
    />
  );

  const navButtons = (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Navigation history">
      <Button type="button" variant="ghost" size="icon-sm" className="size-11 lg:size-9" aria-label="Back" disabled={!canGoBack} onClick={goBack}><ArrowLeft className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-11 lg:size-9" aria-label="Forward" disabled={!canGoForward} onClick={goForward}><ArrowRight className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-11 lg:size-9" aria-label="Up one level" disabled={recycle || folderId === null} onClick={navigateUp}><ArrowUp className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" className="size-11 lg:size-9" aria-label="Root folder" disabled={recycle || folderId === null} onClick={() => navigateTo({ folderId: null, recycle: false })}><Home className="size-4" /></Button>
    </div>
  );


  const toolbar = (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 basis-full sm:max-w-xs sm:basis-auto">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search files and folders…"
          className="h-11 pr-8 pl-8 lg:h-9"
          aria-label="Search media library"
        />
        {query ? (
          <button type="button" aria-label="Clear search" className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" onClick={() => setQuery('')}>
            <X className="size-4" />
          </button>
        ) : null}
      </div>
      <select value={kind} onChange={(e) => setKind(e.target.value as KindKey)} className="h-11 rounded-md border bg-background px-2 text-sm lg:h-9" aria-label="File type filter">
        <option value="all">All types</option>
        <option value="images">Images</option>
        <option value="documents">Documents</option>
        <option value="media">Audio &amp; video</option>
      </select>
      <select
        value={sort}
        onChange={(e) => {
          const next = e.target.value as SortKey;
          setSort(next);
          // Per-field default direction (newest/largest first), flippable
          // with the direction toggle — the server applies the same rule.
          setSortDir(next === 'date' || next === 'size' ? 'desc' : 'asc');
        }}
        className="h-11 rounded-md border bg-background px-2 text-sm lg:h-9"
        aria-label="Sort files"
      >
        <option value="name">Name</option>
        <option value="date">Newest</option>
        <option value="size">Size</option>
        <option value="type">Type</option>
      </select>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="size-11 lg:size-9"
        aria-label={sortDir === 'asc' ? 'Sort ascending' : 'Sort descending'}
        aria-pressed={sortDir === 'desc'}
        title={sortDir === 'asc' ? 'Ascending' : 'Descending'}
        onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
      >
        <ArrowUpDown className="size-4" />
      </Button>
      {/* View toggle is available at every size; the choice persists locally. */}
      {viewToggle}
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      {capabilities.canWrite ? (
        <>
          <input ref={fileInputRef} type="file" multiple className="sr-only" aria-hidden tabIndex={-1} onChange={(e) => { void handleFiles(e.currentTarget.files); e.currentTarget.value = ''; }} />
          <Button type="button" size="sm" className="h-11 lg:h-9" aria-label="Upload files" onClick={() => fileInputRef.current?.click()}><UploadCloud className="size-4" /> <span className="hidden sm:inline">Upload</span></Button>
          <Button type="button" variant="outline" size="sm" className="h-11 lg:h-9" aria-label="New folder" onClick={() => { setNewFolderError(null); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> <span className="hidden sm:inline">New folder</span></Button>
        </>
      ) : null}
    </div>
  );

  const uploadsBar = uploads.length > 0 ? (
    <div className="max-h-44 shrink-0 space-y-2 overflow-y-auto" aria-label="Upload progress">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">Uploads</span>
        {uploads.some((u) => u.status === 'uploading') ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => uploadAbortRef.current?.abort()}>Cancel uploads</Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setUploads([]);
              uploadFilesRef.current.clear();
            }}
          >
            Clear
          </Button>
        )}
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
            <>
              <span className="min-w-0 truncate text-xs text-destructive">{item.error}</span>
              <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => void retryUpload(item)}>
                Retry
              </Button>
            </>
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
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => itemActionDeps.onCutItems(selectedItems.map((i) => i.typedId))}
          >
            <Scissors className="size-4" /> Cut
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => itemActionDeps.onCopyItems(selectedItems.map((i) => i.typedId))}
          >
            <Copy className="size-4" /> Copy
          </Button>
          {clipboard ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={pasteClipboard}>
              <ClipboardPaste className="size-4" /> Paste
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('move')}><MoveRight className="size-4" /> Move to…</Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('copy')}><Copy className="size-4" /> Copy to…</Button>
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
          onClick={() => { setConfirmPermanent({ assetIds: selectedRecycleEntries.filter((e) => e.kind === 'asset').map((e) => e.id), folderIds: selectedRecycleEntries.filter((e) => e.kind === 'folder').map((e) => e.id) }); }}
        >
          <Trash2 className="size-4" /> Delete forever
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Clear</Button>
    </div>
  ) : null;

  const activeSelectionBar = recycle ? recycleSelectionBar : browserSelectionBar;

  const treeAside = (
    <aside className="hidden min-h-0 lg:flex lg:flex-col" aria-label="Folders">
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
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
              <div className="flex h-32 items-center justify-center"><MediaKindIcon mimeType={asset.mimeType} className="size-10" /></div>
            )}
          </div>
          <dl className="space-y-1.5 text-sm">
            <div><dt className="text-xs text-muted-foreground">Filename</dt><dd className="font-medium break-all">{asset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Location</dt><dd className="break-all">{detail?.folderPath ? `${detail.folderPath}/` : ''}{asset.filename}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{asset.mimeType}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Size</dt><dd>{formatSize(asset.sizeBytes)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">References</dt><dd>{asset.referenceCount}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Uploaded</dt><dd>{new Date(asset.createdAt).toLocaleString()}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Modified</dt><dd>{new Date(asset.updatedAt).toLocaleString()}</dd></div>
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
      <MediaViewer asset={viewer} onClose={() => { setViewer(null); }} />

      {/* Single shared dropdown (desktop): anchored at the invoking button
          or at the right-click point; one barrier entry covers it. */}
      <DropdownMenu
        open={!!menuState}
        onOpenChange={(open) => {
          if (!open) {
            setMenuState(null);
            // User dismissal (Escape/outside click) of a menu that no
            // action adopted: release the barrier with a real pop.
            if (overlayRef.current === 'menu') releaseMenuSession();
          }
        }}
      >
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
        onOpenChange={(open) => { if (!open) { setActionsItem(null); } }}
        title={actionsItem ? itemName(actionsItem) : 'Actions'}
        defaultHeight={0.5}
      >
        {actionsItem ? <div className="p-2">{renderButtonActions(actionsForItem(actionsItem))}</div> : null}
      </DraggableBottomSheet>

      {/* Rename (touch / small screens use the dialog; desktop renames inline) */}
      <ResponsiveDialog
        mobileDefaultHeight={0.55}
        open={!!renameDialogItem}
        onOpenChange={(open) => { if (!open) { setRenameDialogItem(null); } }}
        title={renameDialogItem?.kind === 'folder' ? 'Rename folder' : 'Rename file'}
        description="Records that reference this item are updated to the new name; the old address keeps working through a redirect."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setRenameDialogItem(null); }}>Cancel</Button>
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
        onOpenChange={(open) => { if (!open) { setMoveCopy(null); } }}
        title={moveCopy ? `${moveCopy.mode === 'move' ? 'Move' : 'Copy'} to folder` : ''}
        description={
          moveCopy
            ? `${selectionSummary(moveCopy.typedIds.filter((t) => t.startsWith('asset:')).length, moveCopy.typedIds.filter((t) => t.startsWith('folder:')).length)} will be ${moveCopy.mode === 'move' ? 'moved' : 'copied'} to the chosen folder. ${moveCopy.mode === 'move' ? 'Records referencing them are updated to the new location.' : 'The originals and their references are untouched.'}`
            : ''
        }
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setMoveCopy(null); }}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !moveCopy}
              onClick={async () => {
                if (!moveCopy) return;
                const target = { mode: moveCopy.mode, typedIds: moveCopy.typedIds, destFolderId: moveCopyDest };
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
        onOpenChange={(open) => { if (!open) { setNewFolderOpen(false); } }}
        title="New folder"
        description={`Inside ${searching ? 'the current folder' : (breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files')}.`}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setNewFolderOpen(false); }}>Cancel</Button>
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
        onOpenChange={(open) => { if (!open) { setConfirmDelete(null); } }}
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
        onOpenChange={(open) => { if (!open) { setConfirmPermanent(null); } }}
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
        onOpenChange={(open) => { if (!open) { setConfirmEmptyBin(false); } }}
        title="Empty the recycle bin?"
        description={`Everything in the recycle bin (${recycleEntries.length} item${recycleEntries.length === 1 ? '' : 's'}) will be permanently deleted, except items that are still referenced — those are kept and reported.`}
        confirmLabel="Empty recycle bin"
        loading={busy}
        onConfirm={async () => {
          setBusy(true);
          const res = await emptyRecycleBinAction({});
          setBusy(false);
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
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex shrink-0 items-center gap-2">
        {navButtons}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hidden size-11 shrink-0 lg:inline-flex lg:size-9"
          aria-label="Toggle folders panel"
          aria-expanded={sidebarOpen}
          title={sidebarOpen ? 'Hide folders panel' : 'Show folders panel'}
          onClick={() => setSidebarOpen((open) => !open)}
        >
          <PanelLeft className="size-4" />
        </Button>
        <div className="min-w-0 flex-1">{breadcrumbsBar}</div>
        {!recycle ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-11 shrink-0 lg:hidden"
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

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-4 lg:grid lg:grid-rows-[minmax(0,1fr)]',
          sidebarOpen ? 'lg:grid-cols-[240px_minmax(0,1fr)_320px]' : 'lg:grid-cols-[minmax(0,1fr)_320px]',
        )}
      >
        {sidebarOpen ? treeAside : null}
        <section className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto pr-1" aria-label={recycle ? 'Recycle bin' : 'Library items'}>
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
              className={cn(
                containerDrag && 'rounded-lg outline-dashed outline-2 outline-primary',
                // Reserve room so the fixed selection bar never covers the
                // last row of the scrollable browser.
                activeSelectionBar !== null && 'pb-24 lg:pb-6',
              )}
            >
              {recycle ? recycleContent : browserContent}
            </div>
          )}
        </section>
        <aside className="hidden min-h-0 lg:flex lg:flex-col" aria-label="Item details">
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border p-4">{recycle ? (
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

// (KindIcon lives in media-explorer as MediaKindIcon, shared with the picker.)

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
