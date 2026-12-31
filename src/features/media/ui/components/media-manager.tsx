'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { hasRegisteredOverlays, markCurrentEntryAsOverlaySentinel, OverlayHistoryBypassProvider } from '@/lib/overlay-history';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Copy,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  FolderTree,
  FolderUp,
  Archive,
  Home,
  Info,
  Eye,
  EyeOff,
  Loader2,
  MoreHorizontal,
  MoveRight,
  PanelLeft,
  PanelRight,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Trash2,
  UploadCloud,
  X,
  Link2,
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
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
  setMediaAssetVisibilityAction,
  updateMediaAssetMetadataAction,
} from '../../server/actions';
import { formatSize, MediaViewer } from './media-viewer';
import {
  collectFilesFromDataTransfer,
  collectFilesFromInput,
  createUploadQueue,
  folderUploadRoot,
  type DroppedFile,
  type QueueItem,
} from './media-upload-queue';
import {
  extractMediaArchiveAction,
  inspectMediaArchiveAction,
  ensureMediaFolderPathAction,
} from '../../server/actions';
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
  /** Umbrella organize flag: any granular organize capability. */
  canEdit: boolean;
  canRename: boolean;
  canMove: boolean;
  canCopy: boolean;
  canManageFolders: boolean;
  canManageMetadata: boolean;
  canManageVisibility: boolean;
  canDelete: boolean;
  canRestore: boolean;
  canPermanentDelete: boolean;
  canManageSettings: boolean;
  /** Server-side ZIP archive support is enabled in settings. */
  zipExtractionEnabled: boolean;
  maxFileSizeBytes: number;
  maxFilesPerUpload: number;
};

type SortKey = MediaSortKey;
type KindKey = MediaKindKey;

type NavView = { folderId: string | null; recycle: boolean; recent?: boolean; fileId?: string | null };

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
  if (v.recent) params.set('view', 'recent');
  else if (v.folderId) params.set('folder', v.folderId);
  if (v.recycle) params.set('view', 'recycle');
  // The file preview IS a history entry (?folder=X&file=Y): Back closes
  // the preview and returns to the previous folder, Forward reopens it.
  if (v.fileId) params.set('file', v.fileId);
  const qs = params.toString();
  const path = window.location.pathname || '/media';
  return qs ? `${path}?${qs}` : path;
}

/**
 * Inverse of `mediaUrlForView` for the CURRENT location: a popped history
 * entry's URL is the committed truth, so the restored view is parsed from
 * it directly instead of waiting for the server to re-describe it (Next
 * does not re-render the page when its URL state already matches — a
 * same-document Back would otherwise apply nothing).
 */
function parseViewFromLocation(): NavView {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  return {
    folderId: params.get('folder')?.slice(0, 64) ?? null,
    recycle: view === 'recycle',
    recent: view === 'recent',
    fileId: params.get('file')?.slice(0, 64) ?? null,
  };
}

function viewsEqual(a: NavView, b: NavView): boolean {
  return (
    (a.folderId ?? null) === (b.folderId ?? null) &&
    Boolean(a.recycle) === Boolean(b.recycle) &&
    Boolean(a.recent) === Boolean(b.recent) &&
    (a.fileId ?? null) === (b.fileId ?? null)
  );
}
/**
 * Overlays covered by the manager's own barrier session. Only the desktop
 * context menu keeps one: every dialog that replaces the menu is handed to
 * the global overlay-history guard instead (see `openOverlayAfterMenu`).
 */
type OverlayKind = 'menu';

/**
 * The one shared desktop dropdown serves three invocation shapes: an item
 * (browser card/row or tree node), a recycle-bin entry, or the browser
 * background (blank space). Actions are resolved per shape at render.
 */
type MenuState =
  | { kind: 'item'; item: MediaItem; x: number; y: number; align: 'start' | 'end' }
  | { kind: 'recycle'; entry: RecycleEntry; x: number; y: number; align: 'start' | 'end' }
  | { kind: 'background'; destFolderId: string | null; x: number; y: number; align: 'start' | 'end' };
type MoveCopyState = { mode: 'move' | 'copy'; typedIds: string[] } | null;
type ConfirmState = { assetIds: string[]; folderIds: string[] } | null;
type RecycleEntry = MediaRecycleEntry;
/** Server-inspected archive plan for the extraction dialog. */
type ExtractPlan = {
  filename: string;
  sizeBytes: number;
  files: Array<{ path: string; sizeBytes: number }>;
  directories: Array<{ path: string }>;
  totalUncompressedBytes: number;
  skipped: Array<{ path: string; reason: string }>;
};
const LONG_PRESS_MS = 450;
const LONG_PRESS_MOVE_PX = 12;
const SIDEBAR_OPEN_KEY = 'bms-media-sidebar-open';
const INSPECTOR_OPEN_KEY = 'bms-media-inspector-open';
const TREE_COLLAPSED_KEY = 'bms-media-tree-collapsed';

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
export function MediaManager({ capabilities, initialFolderId = null, initialRecycle = false, initialRecent = false, initialFileId = null }: { capabilities: MediaCapabilities; initialFolderId?: string | null; initialRecycle?: boolean; initialRecent?: boolean; initialFileId?: string | null }) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const [folderId, setFolderId] = React.useState<string | null>(initialFolderId);
  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [kind, setKind] = React.useState<KindKey>('all');
  const [sort, setSort] = React.useState<SortKey>('name');
  const [view, setView] = React.useState<'grid' | 'list'>('grid');
  const [recycle, setRecycle] = React.useState(initialRecycle);
  const [recent, setRecent] = React.useState(initialRecent);
  const [sortDir, setSortDir] = React.useState<MediaSortDir>('asc');
  // Listing data (folders/assets/tree/breadcrumbs/recycle entries) is
  // owned by useMediaListing below — the same hook the picker uses.
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = React.useState(false);
  const [detail, setDetail] = React.useState<{ asset: MediaAssetDto; references: Array<{ label: string; detail: string; href: string | null }>; folderPath: string } | null>(null);
  const [viewer, setViewer] = React.useState<MediaAssetDto | null>(null);
  // The `file` URL param of the current view (drives the viewer resolve).
  const [viewerFileId, setViewerFileId] = React.useState<string | null>(initialFileId);
  const [uploads, setUploads] = React.useState<QueueItem[]>([]);
  const [editingTypedId, setEditingTypedId] = React.useState<string | null>(null);
  const [moveCopy, setMoveCopy] = React.useState<MoveCopyState>(null);
  const [moveCopyDest, setMoveCopyDest] = React.useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [newFolderError, setNewFolderError] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState<ConfirmState>(null);
  const [confirmPermanent, setConfirmPermanent] = React.useState<ConfirmState>(null);
  const [confirmEmptyBin, setConfirmEmptyBin] = React.useState(false);
  // ZIP extraction dialog: the asset plus its server-inspected plan.
  const [extractDialog, setExtractDialog] = React.useState<{ asset: MediaAssetDto; plan: ExtractPlan | null; inspecting: boolean; mode: 'here' | 'new' | 'existing'; keepOriginal: boolean; busy: boolean; error: string | null } | null>(null);
  // "Download selection as ZIP" job (streamed, cancellable).
  const [zipDownload, setZipDownload] = React.useState<{ busy: boolean; controller: AbortController | null }>({ busy: false, controller: null });
  // Folder-upload pre-flight (folder input / external folder drop).
  const [folderUpload, setFolderUpload] = React.useState<{ files: DroppedFile[]; destFolderId: string | null } | null>(null);
  const [actionsItem, setActionsItem] = React.useState<MediaItem | null>(null);
  const [menuState, setMenuState] = React.useState<MenuState | null>(null);
  const [clipboard, setClipboard] = React.useState<MediaClipboard>(null);
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [inspectorOpen, setInspectorOpen] = React.useState(true);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  // Items with a mutation in flight: rendered faded and inert until the
  // background refresh reconciles (rename/move/copy/trash).
  const [pendingTypedIds, setPendingTypedIds] = React.useState<ReadonlySet<string>>(new Set());
  // Optimistic rename labels shown while the server round-trip is pending.
  const [optimisticNames, setOptimisticNames] = React.useState<ReadonlyMap<string, string>>(new Map());
  // Mobile surfaces: folder-navigation drawer and the details sheet.
  const [folderDrawerOpen, setFolderDrawerOpen] = React.useState(false);
  const [detailsSheetItem, setDetailsSheetItem] = React.useState<MediaItem | null>(null);
  // Explicit folder targets for "Upload into…" / "New subfolder" invoked
  // from a folder's context menu (null = the folder being browsed).
  const [newFolderParentId, setNewFolderParentId] = React.useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = React.useState<string | null>(null);
  const [containerDrag, setContainerDrag] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [canGoBack, setCanGoBack] = React.useState(false);
  const [canGoForward, setCanGoForward] = React.useState(false);

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const folderInputRef = React.useRef<HTMLInputElement>(null);
  // Destination folder the NEXT file-picker selection uploads into
  // ("Upload into…" menu). Cleared when the chooser is dismissed without
  // picking (the input's `cancel` event) so a later Upload never lands in
  // a folder the user can no longer see.
  const uploadTargetFolderRef = React.useRef<string | null>(null);
  const anchorRef = React.useRef<string | null>(null);
  // (Listing sequence guard moved into useMediaListing.)
  const mirrorRef = React.useRef<NavView[]>([{ folderId: initialFolderId, recycle: initialRecycle, recent: initialRecent, fileId: initialFileId }]);
  const mirrorIndexRef = React.useRef(0);
  /**
   * The URL this component last committed to the CURRENT history entry
   * (native commits in `navigateTo`, browser pops in the popstate handler
   * below). Server-delivered props are only treated as authoritative when
   * they describe THIS entry — Next's asynchronous re-renders (alignment
   * responses for superseded navigations, Server-Action re-renders behind a
   * not-yet-aligned canonical route) otherwise carry stale params that
   * would revert the already-applied view.
   */
  const committedUrlRef = React.useRef<string>(
    typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/',
  );
  const currentViewRef = React.useRef<NavView>({ folderId: initialFolderId, recycle: initialRecycle, recent: initialRecent, fileId: initialFileId });
  const lastClickRef = React.useRef<{ typedId: string; time: number } | null>(null);
  const barrierRef = React.useRef(false);
  const overlayRef = React.useRef<OverlayKind | null>(null);
  const suppressClickRef = React.useRef<string | null>(null);
  const longPressTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressPosRef = React.useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = React.useRef<string | null>(null);
  const dragPayloadRef = React.useRef<string[] | null>(null);
  // The browser's own scroll region (marquee auto-scroll + item queries).
  const browserScrollRef = React.useRef<HTMLElement | null>(null);
  const marqueeRef = React.useRef<{
    startX: number; startY: number; additive: boolean; base: Set<string>; moved: boolean;
  } | null>(null);
  const [marqueeRect, setMarqueeRect] = React.useState<{ x: number; y: number; w: number; h: number } | null>(null);

  // -------------------------------------------------------------------------
  // History: media-owned entries + overlay barriers
  // -------------------------------------------------------------------------

  const syncNavButtons = React.useCallback(() => {
    setCanGoBack(mirrorIndexRef.current > 0 || barrierRef.current);
    setCanGoForward(mirrorIndexRef.current < mirrorRef.current.length - 1);
  }, []);

  const applyView = React.useCallback((v: NavView) => {
    currentViewRef.current = v;
    setFolderId(v.recent ? null : v.folderId);
    setRecycle(v.recycle);
    setRecent(Boolean(v.recent));
    setQuery('');
    // The viewer follows the `file` URL param (resolved by the effect
    // below); a view without one closes any open preview.
    setViewerFileId(v.fileId ?? null);
  }, []);

  const navigateTo = React.useCallback((v: NavView, mode: 'push' | 'replace' | 'replaceEntry' = 'push') => {
    // A live menu barrier belongs to the outgoing view; close the menu
    // and release it before pushing so the new entry is not stacked on
    // top of a live barrier.
    if (barrierRef.current) {
      barrierRef.current = false;
      overlayRef.current = null;
      setMenuState(null);
    }
    // A touch action sheet must never survive the navigation it started
    // (Open folder / upload / etc.): close it as part of the move.
    setActionsItem(null);
    if (mode !== 'replace') {
      // push / replaceEntry add a REAL history entry (Back returns to the
      // previous view); replaceEntry swaps the browser entry in place —
      // used when an overlay's temporary sentinel entry must be CONSUMED
      // by the navigation (drawer selection) instead of stacking above it.
      mirrorRef.current = [...mirrorRef.current.slice(0, mirrorIndexRef.current + 1), v];
      mirrorIndexRef.current += 1;
    } else {
      mirrorRef.current[mirrorIndexRef.current] = v;
    }
    applyView(v);
    /*
     * Commit the URL SYNCHRONOUSLY through the native History API, passing
     * Next's `__NA` state through (see barrierState/pushBarrier — native
     * pushState/replaceState is integrated into the App Router).
     *
     * `router.push` commits its entry only AFTER the RSC round-trip, which
     * produced two reproduced failure modes in real browsers:
     *   • a Back/Escape inside that window popped the PREVIOUS entry —
     *     closing the preview right after opening it navigated the app OUT
     *     of the library entirely (full-page jump to /overview);
     *   • a Server-Action re-render during the window re-applied the stale
     *     committed params, reverting the optimistic view — an upload started
     *     right after entering a folder landed "somewhere else" and the
     *     listing silently fell back to the parent folder.
     */
    if (typeof window !== 'undefined') {
      const url = mediaUrlForView(v);
      if (mode === 'push') window.history.pushState(barrierState(), '', url);
      else window.history.replaceState(barrierState(), '', url);
      committedUrlRef.current = url;
      /*
       * Align Next's canonical route state with the committed entry. Native
       * patches alone do NOT move Next's internal canonical URL (verified in
       * a traced run: router.refresh() still fetched the pre-navigation
       * route, and Next's HistoryUpdater then rewrote our entry back to the
       * stale canonical URL, reverting the view). `replace` — never `push` —
       * updates canonical/cache WITHOUT stacking a second entry on top of
       * the one committed above. Its async re-render converges with the
       * already-applied view, so the props-sync effect ignores it.
       */
      router.replace(url, { scroll: false });
    } else if (mode === 'push') {
      router.push(mediaUrlForView(v), { scroll: false });
    } else {
      router.replace(mediaUrlForView(v), { scroll: false });
    }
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
   * Hands a menu action's replacement dialog to the global overlay-history
   * guard by TRANSFERRING the live barrier entry: the entry is marked as
   * the dialog's sentinel (synchronous replaceState — see
   * `markCurrentEntryAsOverlaySentinel`), so exactly ONE entry covers the
   * dialog. Back closes the dialog; closing it releases the entry; the
   * dialog's guard registration can never be raced by an asynchronous pop
   * (which previously closed the just-opened New-Folder dialog instantly).
   * No-op transition outside a live desktop menu session: toolbar,
   * inspector and touch-sheet invocations open immediately.
   */
  const openOverlayAfterMenu = React.useCallback(
    (open: () => void) => {
      if (overlayRef.current !== 'menu' || !barrierRef.current || typeof window === 'undefined') {
        open();
        return;
      }
      barrierRef.current = false;
      overlayRef.current = null;
      setMenuState(null);
      syncNavButtons();
      markCurrentEntryAsOverlaySentinel();
      open();
    },
    [syncNavButtons],
  );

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
  }, []);

  // Sync from the URL whenever the router restores a different entry
  // (browser Back/Forward, deep links). Our own pushes echo back as the
  // current view and are ignored; everything else is classified against
  // the mirror stack so Back/Forward enablement stays truthful.
  React.useEffect(() => {
    const incoming: NavView = { folderId: initialFolderId, recycle: initialRecycle, recent: initialRecent, fileId: initialFileId };
    const current = currentViewRef.current;
    if (incoming.folderId === current.folderId && incoming.recycle === current.recycle && Boolean(incoming.recent) === Boolean(current.recent) && (incoming.fileId ?? null) === (current.fileId ?? null)) return;
    // A Server-Action re-render re-delivers the page props from Next's
    // COMMITTED route. In-app navigation commits its URL synchronously via
    // the native History API, but Next's own re-renders (alignment for a
    // superseded navigation, actions behind a not-yet-aligned canonical
    // route, and Next's HistoryUpdater rewriting the entry URL) can still
    // deliver STALE params. Only apply incoming props when they describe
    // the URL this component last committed for the current entry — that
    // is a real pop/restore (or the converging alignment response of the
    // current view, which is already applied and early-returns above).
    if (mediaUrlForView(incoming) !== committedUrlRef.current) {
      return;
    }
    const mirror = mirrorRef.current;
    const idx = mirrorIndexRef.current;
    const eq = (a: NavView, b: NavView) => a.folderId === b.folderId && a.recycle === b.recycle && Boolean(a.recent) === Boolean(b.recent) && (a.fileId ?? null) === (b.fileId ?? null);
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
  }, [initialFolderId, initialRecycle, initialRecent, initialFileId, applyView, syncNavButtons]);

  // While a barrier is live it sits directly above the host entry, so
  // the first Back (browser button or our own goBack) always lands on
  // the host view: turn it into "close the topmost overlay" rather than
  // a folder change. The URL-sync effect below then only reacts when
  // the view genuinely changes (a second Back), never for this pop.
  React.useEffect(() => {
    const onPop = () => {
      // The browser (or our own back()) restored a different entry: its URL
      // is now the committed truth — apply the view parsed from it. This
      // cannot wait for server props: a same-document pop (e.g. Back after
      // a client-state folder push where Next's URL alignment was still in
      // flight) re-delivers IDENTICAL props, so the props-driven sync
      // effect below never fires and the view would stay stuck.
      committedUrlRef.current = `${window.location.pathname}${window.location.search}`;
      if (barrierRef.current) {
        barrierRef.current = false;
        closeTopOverlay();
        syncNavButtons();
        return;
      }
      // Our own router.back()/forward() pops WITHOUT pre-applying the
      // target view, and the popped entry is then a known mirror
      // NEIGHBOR — moving the index there is what keeps Forward/Back
      // enablement truthful (replacing the top entry would strand the
      // index at the abandoned position). Only a genuinely unknown
      // entry (e.g. Next rewrote the URL mid-alignment, or a dropped
      // navigation was popped) falls back to replacing the top entry.
      const restored = parseViewFromLocation();
      if (!viewsEqual(restored, currentViewRef.current)) {
        const idx = mirrorIndexRef.current;
        if (idx > 0 && viewsEqual(mirrorRef.current[idx - 1], restored)) {
          mirrorIndexRef.current = idx - 1;
        } else if (idx < mirrorRef.current.length - 1 && viewsEqual(mirrorRef.current[idx + 1], restored)) {
          mirrorIndexRef.current = idx + 1;
        } else {
          mirrorRef.current[mirrorIndexRef.current] = restored;
        }
        applyView(restored);
      }
      syncNavButtons();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [applyView, closeTopOverlay, syncNavButtons]);

  React.useEffect(() => {
    const stored = readStoredMediaView();
    // Mobile browsers start in the compact list layout (finger-friendly
    // rows); an explicit stored choice always wins on every viewport.
    if (stored) setView(stored);
    else if (isMobile) setView('list');
    // Panel + tree-expansion preferences persist per browser.
    try {
      if (localStorage.getItem(SIDEBAR_OPEN_KEY) === '0') setSidebarOpen(false);
      if (localStorage.getItem(INSPECTOR_OPEN_KEY) === '0') setInspectorOpen(false);
      const collapsedRaw = localStorage.getItem(TREE_COLLAPSED_KEY);
      if (collapsedRaw) {
        const parsed: unknown = JSON.parse(collapsedRaw);
        if (Array.isArray(parsed)) setCollapsed(new Set(parsed.filter((v): v is string => typeof v === 'string')));
      }
    } catch {
      /* storage unavailable — defaults apply */
    }
    prefsLoadedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prefsLoadedRef = React.useRef(false);
  const persistPanelPrefs = React.useCallback(() => {
    if (!prefsLoadedRef.current) return;
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, sidebarOpen ? '1' : '0');
      localStorage.setItem(INSPECTOR_OPEN_KEY, inspectorOpen ? '1' : '0');
      localStorage.setItem(TREE_COLLAPSED_KEY, JSON.stringify([...collapsed]));
    } catch {
      /* storage unavailable — in-memory state still applies */
    }
  }, [sidebarOpen, inspectorOpen, collapsed]);

  React.useEffect(() => {
    persistPanelPrefs();
  }, [persistPanelPrefs]);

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
  const { folders, assets, breadcrumbs, tree, recycleEntries, loading, refreshing, error, loadMoreRecycle, loadingMoreRecycle, recycleHasMore, reload: load } = useMediaListing({
    folderId,
    kind,
    sort,
    sortDir,
    query: debouncedQuery,
    recycle,
    recent,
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
  }, [folderId, recycle, recent]);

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

  /**
   * Opens the file preview as a REAL history entry (`?folder=X&file=Y`):
   * Back closes the preview and returns to the previous folder, Forward
   * reopens it, and switching files rewrites the entry in place. Opened
   * from the desktop context menu the live barrier entry is REPLACED by
   * the preview entry (never two barriers for one viewer); direct opens
   * push a fresh entry. The viewer dialog itself is rendered under the
   * overlay-history BYPASS provider so it does not add a sentinel on top
   * of its own URL entry.
   */
  const openViewer = React.useCallback((asset: MediaAssetDto) => {
    setViewer(asset);
    const view = { ...currentViewRef.current, fileId: asset.id };
    if (barrierRef.current) navigateTo(view, 'replaceEntry');
    else navigateTo(view, 'push');
  }, [navigateTo]);

  /** Closes the preview and pops/replaces its URL entry. */
  const closeViewer = React.useCallback(() => {
    setViewer(null);
    const current = mirrorRef.current[mirrorIndexRef.current];
    if ((current?.fileId ?? null) !== null && mirrorIndexRef.current > 0) {
      // Our own preview entry is current: pop it. The `file` param is also
      // dropped from the live view SYNCHRONOUSLY so the resolve effect can
      // never re-open the asset in the gap before the browser's Back lands
      // (a single close stays a single close); the arriving pop then
      // reconciles the mirror against the restored view as usual.
      setViewerFileId(null);
      currentViewRef.current = { ...current, fileId: null };
      router.back();
      return;
    }
    // Direct deep link (?file= without in-app history): closing must NOT
    // exit the app — rewrite the entry to the bare folder view instead.
    if (currentViewRef.current.fileId) navigateTo({ ...currentViewRef.current, fileId: null }, 'replace');
  }, [navigateTo, router]);

  // Previous/next stepping through the CURRENT listing (folder, search or
  // recent) without losing the browsing context behind the viewer. The
  // preview entry is rewritten in place — never duplicated.
  const viewerIndex = viewer ? assets.findIndex((a) => a.id === viewer.id) : -1;
  const stepViewer = (delta: number) => {
    if (viewerIndex < 0) return;
    const next = assets[viewerIndex + delta];
    if (next) {
      setViewer(next);
      navigateTo({ ...currentViewRef.current, fileId: next.id }, 'replace');
    }
  };

  // Resolve the `file` URL param into a viewer asset: from the current
  // listing when possible, otherwise a direct detail fetch (deep links to
  // any folder). Invalid or trashed ids land back on the folder view.
  React.useEffect(() => {
    if (!viewerFileId) {
      setViewer(null);
      return;
    }
    if (viewer?.id === viewerFileId) return;
    const found = assets.find((a) => a.id === viewerFileId);
    if (found) {
      setViewer(found);
      return;
    }
    let cancelled = false;
    void getMediaAssetAction({ assetId: viewerFileId }).then((res) => {
      if (cancelled) return;
      if (res.ok && !res.data.asset.deletedAt) {
        setViewer(res.data.asset);
      } else {
        toast.warning('That file is no longer available.');
        navigateTo({ ...currentViewRef.current, fileId: null }, 'replace');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [viewerFileId, viewer, assets, navigateTo]);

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

  // -------------------------------------------------------------------------
  // Mouse marquee (drag-to-select) + blank-click deselect
  // -------------------------------------------------------------------------

  const MARQUEE_THRESHOLD_PX = 4;

  const marqueeHits = (x1: number, y1: number, x2: number, y2: number): string[] => {
    const section = browserScrollRef.current;
    if (!section) return [];
    const hits: string[] = [];
    section.querySelectorAll<HTMLElement>('[data-media-item]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.right < x1 || r.left > x2 || r.bottom < y1 || r.top > y2) return;
      const id = el.getAttribute('data-media-item');
      if (id) hits.push(id);
    });
    return hits;
  };

  const onBrowserPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch' || e.button !== 0 || editingTypedId) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-media-item], button, a, input, select, textarea, [role="toolbar"]')) return;
    marqueeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      additive: e.ctrlKey || e.metaKey,
      base: new Set(selected),
      moved: false,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onBrowserPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const m = marqueeRef.current;
    if (!m) return;
    if (!m.moved && Math.hypot(e.clientX - m.startX, e.clientY - m.startY) < MARQUEE_THRESHOLD_PX) return;
    m.moved = true;
    e.preventDefault();
    // Auto-scroll the browser when the pointer hugs an edge.
    const section = browserScrollRef.current;
    if (section) {
      const r = section.getBoundingClientRect();
      const edge = 48;
      const step = 18;
      if (e.clientX < r.left + edge) section.scrollLeft -= step;
      else if (e.clientX > r.right - edge) section.scrollLeft += step;
      if (e.clientY < r.top + edge) section.scrollTop -= step;
      else if (e.clientY > r.bottom - edge) section.scrollTop += step;
    }
    const x1 = Math.min(m.startX, e.clientX);
    const x2 = Math.max(m.startX, e.clientX);
    const y1 = Math.min(m.startY, e.clientY);
    const y2 = Math.max(m.startY, e.clientY);
    setMarqueeRect({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    const hits = marqueeHits(x1, y1, x2, y2);
    setSelected(m.additive ? new Set([...m.base, ...hits]) : new Set(hits));
  };

  const onBrowserPointerUp = () => {
    const m = marqueeRef.current;
    marqueeRef.current = null;
    setMarqueeRect(null);
    // A plain click on empty browser space (no drag) clears selection.
    // Toolbar/inspector/dialog interactions never reach these handlers
    // (the targets check above), so selection survives legitimate work.
    if (m && !m.moved) clearSelection();
  };

  // Detail fetch for the inspector (single selection) and the mobile
  // details sheet (arbitrary item).
  const detailsSheetAssetId = detailsSheetItem?.kind === 'asset' ? detailsSheetItem.asset.id : null;
  React.useEffect(() => {
    const targetId = detailsSheetAssetId ?? (singleSelectedItem?.kind === 'asset' ? singleSelectedItem.asset.id : null);
    if (!targetId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    void getMediaAssetAction({ assetId: targetId }).then((res) => {
      if (!cancelled && res.ok) setDetail(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [singleSelectedItem, detailsSheetAssetId]);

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
    setMenuState({ kind: 'item', item, x: rect.right, y: rect.bottom + 4, align: 'end' });
  };

  /**
   * Right-click selection rule (desktop file-explorer standard): if the
   * clicked item is already part of the selection, keep the whole
   * selection (the menu then acts on that item individually, as today);
   * otherwise the clicked item becomes the only selection. Items that
   * only exist in the tree (not the browsed listing) never disturb the
   * browser selection.
   */
  const applyContextSelection = (typedId: string) => {
    if (selected.has(typedId)) return;
    const visible = recycle ? recycleTypedIds : items.map((i) => i.typedId);
    if (!visible.includes(typedId)) return;
    setSelected(new Set([typedId]));
    anchorRef.current = typedId;
  };

  const handleItemContextMenu = (item: MediaItem, e: React.MouseEvent) => {
    if (editingTypedId === item.typedId) return;
    e.preventDefault();
    e.stopPropagation();
    if (isMobile) return;
    applyContextSelection(item.typedId);
    beginMenuSession();
    setMenuState({ kind: 'item', item, x: e.clientX, y: e.clientY, align: 'start' });
  };

  const handleRecycleContextMenu = (entry: RecycleEntry) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isMobile) return;
    applyContextSelection(`${entry.kind}:${entry.id}`);
    beginMenuSession();
    setMenuState({ kind: 'recycle', entry, x: e.clientX, y: e.clientY, align: 'start' });
  };

  /** Blank-space right-click inside the browser: folder background menu. */
  const handleBrowserContextMenu = (e: React.MouseEvent) => {
    if (isMobile) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-media-item], button, a, input, select, textarea')) return;
    e.preventDefault();
    beginMenuSession();
    setMenuState({ kind: 'background', destFolderId: folderId, x: e.clientX, y: e.clientY, align: 'start' });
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
    openOverlayAfterMenu(() => {
      setMoveCopyDest(dest);
      setMoveCopy({ mode, typedIds });
    });
  };

  const startRenameItem = (item: MediaItem) => {
    // An edit session must never be mistaken for the second half of a
    // double-click: clearing the click tracker here (and when the editor
    // closes) stops the next click from opening the viewer over the
    // editor — the intermittent "rename does nothing" report.
    lastClickRef.current = null;
    // Inline rename EVERYWHERE (grid card, list row, tree, desktop and
    // touch): the editor mounts in place, autofocuses with the stem
    // selected and scrolls itself into view while the keyboard opens.
    // Invoked from the closing context menu: Radix restores focus to the
    // (invisible) menu trigger as the dropdown unmounts, which would
    // instantly blur a synchronously-mounted editor and trigger its
    // blur-commit. Defer mounting until after that close settles (two
    // frames) so the editor's autofocus is the last focus change. The
    // dropdown also suppresses its focus restoration entirely (see
    // onCloseAutoFocus at the menu), so this is belt-and-braces.
    const start = () => setEditingTypedId(item.typedId);
    if (overlayRef.current === 'menu') {
      requestAnimationFrame(() => {
        requestAnimationFrame(start);
      });
      return;
    }
    start();
  };

  /**
   * Clipboard paste (cut = move, copy = duplicate) into a chosen folder.
   * A CUT clipboard is cleared only AFTER the move succeeded — a failed
   * paste keeps the cut items on the clipboard so it can be retried.
   */
  function pasteClipboard(destFolderId: string | null = folderId): void {
    if (!clipboard) return;
    const mode = clipboard.mode;
    const target = {
      mode: mode === 'cut' ? ('move' as const) : ('copy' as const),
      typedIds: clipboard.typedIds,
      destFolderId,
    };
    void executeMoveCopy(target).then((ok) => {
      if (ok && mode === 'cut') setClipboard(null);
    });
  }

  /** Opens the ZIP-extraction dialog for an archive asset. */
  const openExtractDialog = (asset: MediaAssetDto) => {
    openOverlayAfterMenu(() => {
      setExtractDialog({ asset, plan: null, inspecting: true, mode: 'here', keepOriginal: true, busy: false, error: null });
      void inspectMediaArchiveAction({ assetId: asset.id }).then((res) => {
        if (res.ok) {
          setExtractDialog((prev) => (prev && prev.asset.id === asset.id ? { ...prev, plan: res.data, inspecting: false } : prev));
        } else {
          setExtractDialog((prev) => (prev && prev.asset.id === asset.id ? { ...prev, inspecting: false, error: res.error } : prev));
        }
      });
    });
  };

  const submitExtract = async () => {
    if (!extractDialog || extractDialog.busy) return;
    setExtractDialog((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
    const res = await extractMediaArchiveAction({
      assetId: extractDialog.asset.id,
      destinationFolderId: extractDialog.mode === 'existing' ? folderId : null,
      mode: extractDialog.mode,
      keepOriginal: extractDialog.keepOriginal,
    });
    if (!res.ok) {
      setExtractDialog((prev) => (prev ? { ...prev, busy: false, error: res.error } : prev));
      return;
    }
    setExtractDialog(null);
    toast.success(`Extracted ${res.data.created} file${res.data.created === 1 ? '' : 's'}.`);
    if (res.data.folderId) navigateTo({ folderId: res.data.folderId, recycle: false });
    else void load();
  };

  /** Streams the current selection (or one asset/folder) as a ZIP. */
  const downloadSelectionAsZip = (typedIds: string[]) => {
    if (zipDownload.busy) return;
    const assetIds = typedIds.filter((t) => t.startsWith('asset:')).map((t) => t.slice('asset:'.length));
    const folderIds = typedIds.filter((t) => t.startsWith('folder:')).map((t) => t.slice('folder:'.length));
    if (assetIds.length + folderIds.length === 0) return;
    const controller = new AbortController();
    setZipDownload({ busy: true, controller });
    void (async () => {
      try {
        const res = await fetch('/api/media/download-zip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assetIds, folderIds, name: currentFolderLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'media' }),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error('The archive could not be created.');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${currentFolderLabel || 'media'}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        if ((error as Error)?.name !== 'AbortError') toast.error(error instanceof Error ? error.message : 'Download failed.');
      } finally {
        setZipDownload({ busy: false, controller: null });
      }
    })();
  };

  const itemActionDeps: MediaItemActionDeps = {
    canRename: capabilities.canRename,
    canMove: capabilities.canMove,
    canCopy: capabilities.canCopy,
    canManageFolders: capabilities.canManageFolders,
    canManageMetadata: capabilities.canManageMetadata,
    canDelete: capabilities.canDelete,
    canWrite: capabilities.canWrite,
    zipExtractionEnabled: capabilities.zipExtractionEnabled,
    currentFolderId: folderId,
    clipboard,
    onPreview: openViewer,
    onExtractArchive: openExtractDialog,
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
      openOverlayAfterMenu(() => setConfirmDelete({ assetIds: [asset.id], folderIds: [] }));
    },
    onTrashFolder: (folder) => {
      openOverlayAfterMenu(() => setConfirmDelete({ assetIds: [], folderIds: [folder.id] }));
    },
    onUploadIntoFolder: (folder) => {
      uploadTargetFolderRef.current = folder.id;
      fileInputRef.current?.click();
    },
    onNewSubfolder: (folder) => {
      openOverlayAfterMenu(() => {
        setNewFolderParentId(folder.id);
        setNewFolderError(null);
        setNewFolderOpen(true);
      });
    },
    onPasteIntoFolder: (destFolderId) => pasteClipboard(destFolderId),
  };

  const assetMenuActions = (asset: MediaAssetDto): MenuAction[] => buildAssetMenuActions(asset, itemActionDeps);
  const folderMenuActions = (folder: MediaFolderDto): MenuAction[] => buildFolderMenuActions(folder, itemActionDeps);
  const actionsForItem = (item: MediaItem): MenuAction[] => buildItemMenuActions(item, itemActionDeps);

  /** Recycle-bin entry menu (restore / delete forever, permission-gated). */
  const recycleMenuActions = (entry: RecycleEntry): MenuAction[] => {
    const acts: MenuAction[] = [];
    if (capabilities.canRestore) {
      acts.push({ key: 'restore', label: 'Restore', icon: <RotateCcw className="size-4" />, onClick: () => void restoreRecycleEntries([entry]) });
    }
    if (capabilities.canPermanentDelete) {
      acts.push({
        key: 'delete-forever',
        label: 'Delete forever',
        icon: <Trash2 className="size-4" />,
        danger: true,
        onClick: () =>
          openOverlayAfterMenu(() =>
            setConfirmPermanent(entry.kind === 'asset' ? { assetIds: [entry.id], folderIds: [] } : { assetIds: [], folderIds: [entry.id] }),
          ),
      });
    }
    return acts;
  };

  /** Browser-background menu for a specific destination folder. */
  const backgroundMenuActions = (destFolderId: string | null): MenuAction[] => {
    const acts: MenuAction[] = [];
    if (!recycle && capabilities.canWrite) {
      acts.push({
        key: 'new-folder',
        label: 'New folder',
        icon: <FolderPlus className="size-4" />,
        onClick: () => {
          // Menu → dialog hand-off: the barrier is popped first and the
          // dialog opens once the pop settles (see openOverlayAfterMenu).
          openOverlayAfterMenu(() => {
            setNewFolderParentId(destFolderId);
            setNewFolderError(null);
            setNewFolderOpen(true);
          });
        },
      });
      acts.push({
        key: 'upload',
        label: 'Upload files…',
        icon: <UploadCloud className="size-4" />,
        onClick: () => {
          uploadTargetFolderRef.current = destFolderId;
          fileInputRef.current?.click();
        },
      });
    }
    if (!recycle && capabilities.canMove && clipboard) {
      acts.push({
        key: 'paste',
        label: clipboard.mode === 'cut' ? 'Paste (move here)' : 'Paste (copy here)',
        icon: <ClipboardPaste className="size-4" />,
        onClick: () => pasteClipboard(destFolderId),
      });
      acts.push({ key: 'clear-clipboard', label: 'Clear clipboard', icon: <X className="size-4" />, onClick: () => setClipboard(null) });
    }
    acts.push({ key: 'refresh', label: 'Refresh', icon: <RefreshCw className="size-4" />, onClick: () => void load() });
    return acts;
  };

  /**
   * Runs a menu/sheet action. Desktop menu: actions that open a replacement
   * overlay hand the barrier over themselves (`openOverlayAfterMenu` — the
   * barrier pop settles BEFORE the dialog's guard registration, so the pop
   * can never close the new dialog); the viewer replaces the barrier with
   * its own `?file=` entry; every other action (inline rename, copy URL,
   * download, clipboard) leaves the session untouched, so the barrier is
   * released with a real history pop here. Touch sheet: it is
   * guard-registered like every dialog, so when the action opens a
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
    if (viewer || moveCopy || confirmDelete || confirmPermanent || confirmEmptyBin || newFolderOpen || detailsSheetItem || extractDialog) {
      setActionsItem(null);
    }
  }, [actionsItem, viewer, moveCopy, confirmDelete, confirmPermanent, confirmEmptyBin, newFolderOpen, detailsSheetItem, extractDialog]);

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

  const markPending = (typedIds: string[]) => {
    if (typedIds.length === 0) return;
    setPendingTypedIds((prev) => new Set([...prev, ...typedIds]));
  };
  const clearPending = (typedIds: string[]) => {
    if (typedIds.length === 0) return;
    setPendingTypedIds((prev) => {
      const next = new Set(prev);
      for (const t of typedIds) next.delete(t);
      return next;
    });
  };

  const executeMoveCopy = async (args: { mode: 'move' | 'copy'; typedIds: string[]; destFolderId: string | null }): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    markPending(args.typedIds);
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
    await load();
    clearPending(args.typedIds);
    return failures.length === 0;
  };

  const nameOfAssetId = React.useCallback((id: string): string => assets.find((a) => a.id === id)?.filename ?? 'File', [assets]);

  const executeTrash = async (target: { assetIds: string[]; folderIds: string[] }) => {
    if (busy) return;
    setBusy(true);
    const pendingIds = [...target.assetIds.map(assetTypedId), ...target.folderIds.map(folderTypedId)];
    markPending(pendingIds);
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
    await load();
    clearPending(pendingIds);
  };

  const executePermanentDelete = async (target: { assetIds: string[]; folderIds: string[] }) => {
    if (busy) return;
    setBusy(true);
    const pendingIds = [...target.assetIds.map((id) => `asset:${id}`), ...target.folderIds.map((id) => `folder:${id}`)];
    markPending(pendingIds);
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
    await load();
    clearPending(pendingIds);
  };

  const submitRename = async (item: MediaItem, rawName: string): Promise<string | null> => {
    const name = rawName.trim();
    if (!name || name === itemName(item)) return null;
    // Optimistic label while the round-trip is pending (the server appends
    // the kept extension when the draft omits one — mirror that here).
    const optimistic = item.kind === 'asset' && !name.includes('.') ? `${name}.${item.asset.extension}` : name;
    markPending([item.typedId]);
    setOptimisticNames((prev) => new Map(prev).set(item.typedId, optimistic));
    const settleRename = () => {
      clearPending([item.typedId]);
      setOptimisticNames((prev) => {
        const next = new Map(prev);
        next.delete(item.typedId);
        return next;
      });
    };
    const res = item.kind === 'asset'
      ? await renameMediaAssetAction({ assetId: item.asset.id, filename: name })
      : await renameMediaFolderAction({ folderId: item.folder.id, name });
    if (!res.ok) {
      settleRename();
      return res.error ?? 'Rename failed.';
    }
    toast.success('Renamed.');
    await load();
    settleRename();
    return null;
  };

  /**
   * The per-file upload queue (bounded concurrency, truthful per-file
   * progress, per-item cancel, retry against the ORIGINAL destination —
   * see `media-upload-queue.ts`). The manager holds one instance for its
   * lifetime; the queue survives folder navigation while uploading.
   */
  const queueRef = React.useRef<ReturnType<typeof createUploadQueue> | null>(null);
  /*
   * The queue's batch-complete refresh must use the CURRENT listing
   * params, not the ones captured when the queue was created: the queue
   * outlives navigations, so its mount-time `load` closure refetched the
   * MOUNT view — uploading into a folder snapped the listing back to
   * "All files" (folders/assets/breadcrumbs overwritten by the root
   * response) while the internal state still pointed at the folder.
   * Latest-ref mirrors `unavailableRef` in useMediaListing.
   */
  const loadRef = React.useRef<() => Promise<void>>(load);
  loadRef.current = load;
  if (!queueRef.current && typeof window !== 'undefined') {
    queueRef.current = createUploadQueue({
      concurrency: 3,
      onUpdate: (items) => setUploads(items),
      onBatchComplete: (batch) => {
        if (batch.failed > 0) toast.warning(`Upload finished with ${batch.failed} failure${batch.failed === 1 ? '' : 's'} — retry below.`);
        else if (batch.cancelled > 0) toast.info('Upload cancelled.');
        else toast.success(`Uploaded ${batch.done} file${batch.done === 1 ? '' : 's'}.`);
        void loadRef.current();
      },
    });
  }
  const uploadQueue = queueRef.current;

  // The file choosers fire a `cancel` event when dismissed WITHOUT a
  // selection: the folder destination captured for "Upload into…" is
  // stale the moment that menu context is gone — clear it so a later
  // plain Upload never lands in an invisible folder.
  React.useEffect(() => {
    const clearTarget = () => { uploadTargetFolderRef.current = null; };
    const fileInput = fileInputRef.current;
    const folderInput = folderInputRef.current;
    fileInput?.addEventListener('cancel', clearTarget);
    folderInput?.addEventListener('cancel', clearTarget);
    return () => {
      fileInput?.removeEventListener('cancel', clearTarget);
      folderInput?.removeEventListener('cancel', clearTarget);
    };
  }, [capabilities.canWrite]);

  const enqueueFiles = (files: DroppedFile[], destFolderId: string | null) => {
    if (!uploadQueue || files.length === 0 || !capabilities.canWrite) return;
    uploadQueue.enqueue(files, destFolderId);
  };

  /** Plain multi-file upload (file input / flat drop) into a folder. */
  const handleFiles = (files: FileList | File[] | null, destOverride?: string | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files as ArrayLike<File>).map((file) => ({ file, relativePath: '' }));
    // Uploads land in the browsed folder, unless invoked for a specific
    // folder ("Upload into…") via uploadTargetFolderRef (consumed here or
    // on chooser-cancel — never carried over to a later upload).
    const dest = destOverride !== undefined ? destOverride : uploadTargetFolderRef.current ?? folderId;
    uploadTargetFolderRef.current = null;
    enqueueFiles(list, dest);
  };

  /**
   * Folder upload (picker input or external folder drop): a pre-flight
   * shows counts/size/structure BEFORE anything uploads; the dropped
   * folder keeps its name BENEATH the destination. Empty directories are
   * materialized through the folder-path service so they are kept.
   */
  const requestFolderUpload = (files: DroppedFile[], destFolderId: string | null) => {
    if (files.length === 0 || !capabilities.canWrite) return;
    setFolderUpload({ files, destFolderId });
  };

  const confirmFolderUpload = async () => {
    if (!folderUpload) return;
    const { files, destFolderId } = folderUpload;
    setFolderUpload(null);
    // Empty directories inside the dropped tree are created up front so
    // they survive the upload (files alone would leave them missing).
    const root = folderUploadRoot(files);
    const emptyDirs = collectEmptyDirectories(files);
    if (emptyDirs.length > 0 && capabilities.canManageFolders) {
      for (const dir of emptyDirs) {
        await ensureMediaFolderPathAction({ parentId: destFolderId, relativePath: root ? `${root}/${dir}` : dir });
      }
    }
    enqueueFiles(files, destFolderId);
    void load();
  };

  /** Retries one failed/cancelled queue row with its ORIGINAL destination. */
  const retryUpload = (item: QueueItem) => {
    uploadQueue?.retry(item.key);
  };

  const doCreateFolder = async () => {
    if (busy || !newFolderName.trim()) return;
    setBusy(true);
    const res = await createMediaFolderAction({ name: newFolderName.trim(), parentId: newFolderParentId ?? folderId });
    setBusy(false);
    if (!res.ok) {
      setNewFolderError(res.error ?? 'Could not create the folder.');
      return;
    }
    toast.success('Folder created.');
    setNewFolderOpen(false);
    setNewFolderName('');
    setNewFolderError(null);
    setNewFolderParentId(null);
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
    if (isMobile || editingTypedId === item.typedId || !capabilities.canMove) {
      e.preventDefault();
      return;
    }
    // Internal payload marker: folder drops can tell library rows apart
    // from OS files (an internal drag is never an upload).
    e.dataTransfer.setData('application/x-bms-media', '1');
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
      // Library rows (internal move) accept only when dragging is allowed
      // and the target is valid; OS file drops accept only with write
      // access. Both mark the folder as the active drop target.
      const internal = Boolean(dragPayloadRef.current) && isValidDropTarget(folder);
      const external = !dragPayloadRef.current && capabilities.canWrite && e.dataTransfer.types.includes('Files');
      if (!internal && !external) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
      setDragOverFolderId(folder.id);
    },
    onDragLeave: () => setDragOverFolderId((cur) => (cur === folder.id ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      const payload = dragPayloadRef.current;
      setDragOverFolderId(null);
      dragPayloadRef.current = null;
      if (payload) {
        // Internal move: only valid targets consume the drop.
        if (isValidDropTarget(folder, payload)) {
          e.preventDefault();
          e.stopPropagation();
          void executeMoveCopy({ mode: 'move', typedIds: payload, destFolderId: folder.id });
        }
        return;
      }
      // External OS drop onto a folder: upload the dropped tree INTO this
      // folder (paths preserved, dropped folder keeps its name beneath).
      // Without write access the drop is refused — never accepted-and-ignored.
      if (!capabilities.canWrite || !e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.stopPropagation();
      void collectFilesFromDataTransfer(e.dataTransfer).then((collected) => {
        if (collected.internal) return;
        if (collected.files.length > 0) requestFolderUpload(collected.files, folder.id);
        else if (collected.emptyDirectories.length > 0) requestFolderUpload([], folder.id);
      });
    },
  });

  // -------------------------------------------------------------------------
  // Keyboard shortcuts (guarded: never while typing or in an overlay)
  // -------------------------------------------------------------------------

  const keyHandlerRef = React.useRef<(e: KeyboardEvent) => void>(() => undefined);
  // Escape that just closed an overlay must not fall through to
  // "clear selection": Radix closes the menu and React re-renders
  // (keyHandlerRef.current refreshed) BEFORE this bubble-phase document
  // listener runs, so state/refs already look bare-explorer. A close
  // timestamp survives listener ordering regardless of phase.
  const lastOverlayClosedAtRef = React.useRef(0);
  const overlayWasOpenRef = React.useRef(false);
  const anyOverlayOpen = !!(menuState || actionsItem || viewer || moveCopy || confirmDelete || confirmPermanent || confirmEmptyBin || newFolderOpen || extractDialog || folderUpload);
  // Stamped during render (not a passive effect) so the timestamp is
  // already set when our document listener runs after Radix's close.
  if (overlayWasOpenRef.current && !anyOverlayOpen) {
    lastOverlayClosedAtRef.current = Date.now();
  }
  overlayWasOpenRef.current = anyOverlayOpen;
  keyHandlerRef.current = (e: KeyboardEvent) => {
    // ANY open overlay — this component's own dialogs (including the
    // bypassed viewer, which deliberately does NOT register with the
    // overlay-history guard because it owns its own `?file=` entry) AND
    // any Radix sheet/dialog registered app-wide — suspends every explorer
    // shortcut. Radix handles Escape itself; nothing below may run.
    if (overlayRef.current || anyOverlayOpen || hasRegisteredOverlays()) return;
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    const editable = !!target?.closest?.('input, textarea, select, [contenteditable="true"]');
    if (e.key === 'Escape') {
      // Radix overlays consume Escape in the CAPTURE phase (before this
      // bubble-phase listener) and release their barrier state inline —
      // by the time we run, overlayRef may already be null. The state
      // closures still reflect the pre-close render, so any open overlay
      // surface counts as "Escape consumed" here; selection clearing is
      // only for a bare explorer with nothing above it.
      if (menuState || actionsItem || viewer || moveCopy || confirmDelete || confirmPermanent || confirmEmptyBin || newFolderOpen || extractDialog || folderUpload) return;
      if (Date.now() - lastOverlayClosedAtRef.current < 750) return;
      if (editingTypedId) {
        setEditingTypedId(null);
        lastClickRef.current = null;
        return;
      }
      if (!editable && clipboard) {
        // Escape (one layer at a time): with nothing else to close, a
        // cut/copy clipboard is cleared first, selection second.
        setClipboard(null);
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedItems.length > 0) {
      e.preventDefault();
      itemActionDeps.onCopyItems(selectedItems.map((i) => i.typedId));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && selectedItems.length > 0) {
      e.preventDefault();
      itemActionDeps.onCutItems(selectedItems.map((i) => i.typedId));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboard) {
      e.preventDefault();
      pasteClipboard();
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
    if (e.key === 'F2' && capabilities.canRename && singleSelectedItem) {
      e.preventDefault();
      startRenameItem(singleSelectedItem);
      return;
    }
    // Backspace walks UP one level only from the bare explorer: never
    // while a toolbar button/link holds focus (Backspace must not navigate
    // up from toolbar focus) and never while editing.
    if (
      e.key === 'Backspace' &&
      selected.size === 0 &&
      !editingTypedId &&
      !(target instanceof HTMLButtonElement) &&
      !(target instanceof HTMLAnchorElement) &&
      !target?.closest?.('button, a, [role="toolbar"]')
    ) {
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

  const displayName = (item: MediaItem): string => optimisticNames.get(item.typedId) ?? itemName(item);

  const renderGridCard = (item: MediaItem) => {
    const isSelected = selected.has(item.typedId);
    const isEditing = editingTypedId === item.typedId;
    const isDropTarget = item.kind === 'folder' && dragOverFolderId === item.folder.id;
    const isPending = pendingTypedIds.has(item.typedId);
    const isCut = clipboard?.mode === 'cut' && clipboard.typedIds.includes(item.typedId);
    return (
      <li key={item.typedId} aria-busy={isPending || undefined}>
        <div
          data-media-item={item.typedId}
          className={cn(
            'media-item-in group relative rounded-lg border bg-background motion-safe:transition-opacity',
            isSelected ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-accent/40',
            isDropTarget && 'outline-dashed outline-2 outline-primary',
            isPending && 'pointer-events-none opacity-50',
            isCut && 'opacity-60',
          )}
          draggable={!isMobile && !isEditing && capabilities.canMove}
          onDragStart={dragStart(item)}
          onDragEnd={dragEnd}
          {...(item.kind === 'folder' ? folderDropHandlers(item.folder) : {})}
        >
          {/* ONE stable card through the whole rename lifecycle: the click
              target (thumbnail + labels) stays mounted, so the preview never
              remounts (no image reload, no scroll jump). While editing, the
              labels only go invisible (layout preserved) and the editor
              overlays exactly the name/subtitle zone — the thumbnail and
              folder icon stay visible above it. The inert button ignores
              pointer events, so no click can open or select while renaming. */}
          <button
            type="button"
            className={cn(
              'block w-full rounded-lg p-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]',
              isEditing && 'pointer-events-none',
            )}
            aria-label={item.kind === 'folder' ? `Open folder ${item.folder.name}` : `Select ${item.asset.filename}`}
            aria-pressed={isSelected}
            tabIndex={isEditing ? -1 : undefined}
            onClick={(e) => handleItemClick(item, e)}
            onKeyDown={handleItemKeyDown(item)}
            onKeyUp={handleItemKeyUp(item)}
            onContextMenu={(e) => handleItemContextMenu(item, e)}
            {...longPressHandlers(item)}
          >
            {gridThumb(item)}
            <span className={cn('mt-1.5 block truncate text-sm font-medium', isEditing && 'invisible')}>{displayName(item)}</span>
            <span className={cn('block truncate text-xs text-muted-foreground', isEditing && 'invisible')}>{itemSubtitle(item)}</span>
          </button>
          {isEditing ? (
            <div className="absolute inset-x-2 bottom-2 z-10" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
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
          ) : null}
          {isSelected && !isEditing ? (
            <span className="pointer-events-none absolute top-3 left-3 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-3.5" />
            </span>
          ) : null}
          {!isEditing ? itemMenuButton(item, 'absolute top-1 right-1 bg-background/80 backdrop-blur hover:bg-background') : null}
        </div>
      </li>
    );
  };

  const renderListRow = (item: MediaItem) => {
    const isSelected = selected.has(item.typedId);
    const isEditing = editingTypedId === item.typedId;
    const isDropTarget = item.kind === 'folder' && dragOverFolderId === item.folder.id;
    const isPending = pendingTypedIds.has(item.typedId);
    const isCut = clipboard?.mode === 'cut' && clipboard.typedIds.includes(item.typedId);
    return (
      <li
        key={item.typedId}
        data-media-item={item.typedId}
        aria-busy={isPending || undefined}
        className={cn(
          'relative flex items-center motion-safe:transition-opacity',
          isSelected && 'bg-primary/5 ring-1 ring-primary ring-inset',
          isDropTarget && 'outline-dashed outline-2 outline-primary -outline-offset-2',
          isPending && 'pointer-events-none opacity-50',
          isCut && 'opacity-60',
        )}
        draggable={!isMobile && !isEditing && capabilities.canMove}
        onDragStart={dragStart(item)}
        onDragEnd={dragEnd}
        {...(item.kind === 'folder' ? folderDropHandlers(item.folder) : {})}
      >
        {/* ONE stable row through the whole rename lifecycle: thumbnail (or
            folder icon) and the size/date columns stay mounted and visible;
            only the filename/subtitle labels go invisible while the editor
            overlays exactly their zone. The inert button ignores pointer
            events, so no click can open or select while renaming. */}
        <button
          type="button"
          className={cn(
            'flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]',
            isEditing && 'pointer-events-none',
          )}
          aria-label={item.kind === 'folder' ? `Open folder ${item.folder.name}` : `Select ${item.asset.filename}`}
          aria-pressed={isSelected}
          tabIndex={isEditing ? -1 : undefined}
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
            <span className={cn('block truncate text-sm font-medium', isEditing && 'invisible')}>{displayName(item)}</span>
            <span className={cn('block truncate text-xs text-muted-foreground', isEditing && 'invisible')}>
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
        {isEditing ? (
          <div
            className="absolute inset-y-0 right-2 left-14 z-10 flex items-center"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 flex-1">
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
          </div>
        ) : null}
        {!isEditing ? itemMenuButton(item, 'mr-2 shrink-0') : null}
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
      ) : recent ? (
        <p>No recent files yet. Uploaded and modified files will appear here, newest first.</p>
      ) : (
        <>
          <p>This folder is empty.{capabilities.canWrite ? ' Upload a file or create a folder to get started.' : ''}</p>
          {capabilities.canWrite ? (
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <Button type="button" size="sm" onClick={() => { uploadTargetFolderRef.current = null; fileInputRef.current?.click(); }}><UploadCloud className="size-4" /> Upload</Button>
              <Button type="button" variant="outline" size="sm" onClick={() => { setNewFolderParentId(folderId); setNewFolderError(null); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> New folder</Button>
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
    const isPending = pendingTypedIds.has(typedId);
    return (
      <li key={typedId} aria-busy={isPending || undefined}>
        <div
          data-media-item={typedId}
          className={cn('media-item-in rounded-lg border bg-background motion-safe:transition-opacity', isSelected && 'border-primary bg-primary/5 ring-1 ring-primary', isPending && 'pointer-events-none opacity-50')}
        >
          <button
            type="button"
            className="block w-full rounded-t-lg p-2 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
            aria-pressed={isSelected}
            aria-label={`Select ${entry.name}`}
            onClick={(e) => recycleSelectClick(entry, e)}
            onContextMenu={handleRecycleContextMenu(entry)}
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
    const isPending = pendingTypedIds.has(typedId);
    return (
      <li
        key={typedId}
        data-media-item={typedId}
        aria-busy={isPending || undefined}
        className={cn('flex items-center gap-3 px-3 py-2.5 motion-safe:transition-opacity', isSelected && 'bg-primary/5 ring-1 ring-primary ring-inset', isPending && 'pointer-events-none opacity-50')}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [-webkit-touch-callout:none]"
          aria-pressed={isSelected}
          aria-label={`Select ${entry.name}`}
          onClick={(e) => recycleSelectClick(entry, e)}
          onContextMenu={handleRecycleContextMenu(entry)}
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
    const pendingIds = entries.map((e) => `${e.kind}:${e.id}`);
    markPending(pendingIds);
    const res = await restoreMediaAction({
      assetIds: entries.filter((e) => e.kind === 'asset').map((e) => e.id),
      folderIds: entries.filter((e) => e.kind === 'folder').map((e) => e.id),
    });
    setBusy(false);
    if (!res.ok) {
      clearPending(pendingIds);
      toast.error(res.error ?? 'Restore failed.');
      return;
    }
    toast.success(`Restored ${res.data.restoredAssets + res.data.restoredFolders} item${res.data.restoredAssets + res.data.restoredFolders === 1 ? '' : 's'}.`);
    setSelected(new Set());
    await load();
    clearPending(pendingIds);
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
      {recycleHasMore ? (
        <div className="pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingMoreRecycle}
            onClick={() => void loadMoreRecycle()}
          >
            {loadingMoreRecycle ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      ) : null}
    </div>
  );

  // -- Chrome pieces ----------------------------------------------------------

  const breadcrumbsBar = recent && !searching ? (
    <span className="text-sm font-medium">Recent files</span>
  ) : (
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
      <Button type="button" variant="ghost" size="icon-sm" onClick={() => void load()} disabled={loading || refreshing} aria-label="Refresh"><RefreshCw className={cn('size-4', (loading || refreshing) && 'animate-spin')} /></Button>
      {capabilities.canWrite ? (
        <>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            aria-hidden
            tabIndex={-1}
            onChange={(e) => {
              const dest = uploadTargetFolderRef.current;
              uploadTargetFolderRef.current = null;
              handleFiles(e.currentTarget.files, dest ?? undefined);
              e.currentTarget.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            className="sr-only"
            aria-hidden
            tabIndex={-1}
            // Recursive folder selection (webkitdirectory). The chosen
            // root folder keeps its name beneath the destination.
            {...({ webkitdirectory: 'true', directory: 'true' } as Record<string, string>)}
            onChange={(e) => {
              const collected = collectFilesFromInput(e.currentTarget.files);
              if (collected.length > 0) requestFolderUpload(collected, uploadTargetFolderRef.current ?? folderId);
              uploadTargetFolderRef.current = null;
              e.currentTarget.value = '';
            }}
          />
          <Button type="button" size="sm" className="h-11 lg:h-9" aria-label="Upload files" onClick={() => { uploadTargetFolderRef.current = null; fileInputRef.current?.click(); }}><UploadCloud className="size-4" /> <span className="hidden sm:inline">Upload</span></Button>
          <Button type="button" variant="outline" size="sm" className="h-11 lg:h-9" aria-label="Upload folder" onClick={() => { uploadTargetFolderRef.current = null; folderInputRef.current?.click(); }} title="Upload a whole folder"><FolderUp className="size-4" /> <span className="hidden sm:inline">Folder</span></Button>
          {capabilities.canManageFolders ? (
            <Button type="button" variant="outline" size="sm" className="h-11 lg:h-9" aria-label="New folder" onClick={() => { setNewFolderParentId(folderId); setNewFolderError(null); setNewFolderOpen(true); }}><FolderPlus className="size-4" /> <span className="hidden sm:inline">New folder</span></Button>
          ) : null}
        </>
      ) : null}
    </div>
  );

  // Per-file upload rows: progress is per XHR (one request per file), so
  // the numbers here are truthful per row — never a batch aggregate
  // applied to every row. Retry keeps the row's ORIGINAL destination.
  const uploadsBar = uploads.length > 0 ? (
    <div className="max-h-44 shrink-0 space-y-2 overflow-y-auto" aria-label="Upload progress">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">Uploads</span>
        <div className="flex items-center gap-1">
          {uploads.some((u) => u.status === 'error') ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => { for (const u of uploads) if (u.status === 'error') uploadQueue?.retry(u.key); }}>
              Retry failed
            </Button>
          ) : null}
          {uploads.some((u) => u.status === 'uploading' || u.status === 'queued') ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => { for (const u of uploads) if (u.status === 'uploading' || u.status === 'queued') uploadQueue?.cancel(u.key); }}>
              Cancel uploads
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => uploadQueue?.clearFinished()}>
              Clear
            </Button>
          )}
        </div>
      </div>
      {uploads.map((item) => (
        <div key={item.key} className="flex items-center gap-3 rounded-lg border p-2 text-sm" data-upload-item={item.key} data-status={item.status}>
          <span className="min-w-0 flex-1 truncate">
            {item.filename}
            {item.relativePath && item.relativePath.includes('/') ? <span className="block truncate text-xs text-muted-foreground">{item.relativePath.split('/').slice(0, -1).join('/')}</span> : null}
          </span>
          {item.status === 'uploading' || item.status === 'queued' ? (
            <>
              <span className="h-2 w-28 shrink-0 overflow-hidden rounded bg-muted"><span className="block h-full bg-primary transition-[width]" style={{ width: `${item.status === 'queued' ? 0 : item.progress}%` }} /></span>
              <span className="w-10 text-right text-xs text-muted-foreground">{item.status === 'queued' ? '…' : `${item.progress}%`}</span>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Cancel ${item.filename}`} onClick={() => uploadQueue?.cancel(item.key)}>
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
              <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => retryUpload(item)}>
                Retry
              </Button>
            </>
          )}
          {item.status !== 'uploading' && item.status !== 'queued' ? (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Dismiss ${item.filename}`} onClick={() => uploadQueue?.dismiss(item.key)}>
              <X className="size-4" />
            </Button>
          ) : null}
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
      {capabilities.canMove ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => itemActionDeps.onCutItems(selectedItems.map((i) => i.typedId))}
          >
            <Scissors className="size-4" /> Cut
          </Button>
      ) : null}
      {capabilities.canCopy ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => itemActionDeps.onCopyItems(selectedItems.map((i) => i.typedId))}
          >
            <Copy className="size-4" /> Copy
          </Button>
      ) : null}
      {clipboard && capabilities.canMove ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => pasteClipboard()}>
              <ClipboardPaste className="size-4" /> Paste
            </Button>
      ) : null}
      {capabilities.canMove ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('move')}><MoveRight className="size-4" /> Move to…</Button>
      ) : null}
      {capabilities.canCopy ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openSelectionMoveCopy('copy')}><Copy className="size-4" /> Copy to…</Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={zipDownload.busy}
        onClick={() => downloadSelectionAsZip(selectedItems.map((i) => i.typedId))}
      >
        <Archive className="size-4" /> {zipDownload.busy ? 'Zipping…' : 'Download ZIP'}
      </Button>
      {zipDownload.busy ? (
        <Button type="button" variant="ghost" size="sm" onClick={() => zipDownload.controller?.abort()}>
          Cancel
        </Button>
      ) : null}
      {capabilities.canDelete ? (
        <Button type="button" variant="outline" size="sm" disabled={busy} className="text-destructive hover:text-destructive" onClick={requestTrashSelection}>
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Clear</Button>
      {singleSelectedItem && isMobile ? (
        <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setDetailsSheetItem(singleSelectedItem)}>
          <Info className="size-4" /> Details
        </Button>
      ) : null}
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

  /**
   * Tree navigation used by the desktop sidebar AND the mobile drawer.
   * From the drawer, the navigation must TAKE OVER the drawer's guard
   * sentinel (close disposition 'keep' + router replace below): a plain
   * close would pop the sentinel with history.back() and race/undo the
   * push — the same pattern the app-shell mobile nav drawer uses.
   */
  const drawerNavigatingRef = React.useRef(false);
  React.useEffect(() => {
    if (folderDrawerOpen) drawerNavigatingRef.current = false;
  }, [folderDrawerOpen]);
  const navigateTree = (v: NavView) => {
    if (folderDrawerOpen) {
      // Drawer selection: the drawer's temporary sentinel entry is
      // CONSUMED by the navigation ('keep' disposition + router replace
      // below swap it in place), while the mirror still PUSHES the new
      // view — so folder B is a real history entry and Back returns to
      // folder A, with no duplicate sentinel left behind.
      drawerNavigatingRef.current = true;
      setFolderDrawerOpen(false);
      navigateTo(v, 'replaceEntry');
    } else {
      navigateTo(v);
    }
  };

  const rootContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isMobile) return;
    beginMenuSession();
    setMenuState({ kind: 'background', destFolderId: null, x: e.clientX, y: e.clientY, align: 'start' });
  };

  const treeNavContent = (
    <div className="space-y-0.5">
        <button
          type="button"
          onClick={() => navigateTree({ folderId: null, recycle: false })}
          onContextMenu={rootContextMenu}
          aria-current={!recycle && !recent && folderId === null ? 'page' : undefined}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent', !recycle && !recent && folderId === null && 'bg-accent')}
        >
          <FolderIcon className="size-4 shrink-0 text-amber-500" /> All files
        </button>
        <button
          type="button"
          onClick={() => navigateTree({ folderId: null, recycle: false, recent: true })}
          aria-current={recent && !recycle ? 'page' : undefined}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium hover:bg-accent', recent && !recycle && 'bg-accent')}
        >
          <Clock className="size-4 shrink-0 text-muted-foreground" /> Recent files
        </button>
        {treeRows.map(({ folder, depth, hasChildren }) => {
          const isCurrent = !recycle && !recent && folderId === folder.id;
          const isCollapsed = collapsed.has(folder.id);
          return (
            <div
              key={folder.id}
              className={cn('flex items-center rounded-md hover:bg-accent', isCurrent && 'bg-accent font-medium', dragOverFolderId === folder.id && 'outline-dashed outline-1 outline-primary')}
              style={{ paddingLeft: `${4 + depth * 14}px` }}
              onContextMenu={(e) => handleItemContextMenu(toFolderItem(folder), e)}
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
                onClick={() => navigateTree({ folderId: folder.id, recycle: false })}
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
          onClick={() => navigateTree({ folderId, recycle: true })}
          aria-current={recycle ? 'page' : undefined}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground', recycle && 'bg-accent font-medium text-foreground')}
        >
          <Trash2 className="size-4 shrink-0" /> Recycle bin
        </button>
    </div>
  );

  const treeAside = (
    <aside className="hidden min-h-0 w-60 shrink-0 flex-col border-r lg:flex" aria-label="Folders">
      <div className="min-h-0 flex-1 overflow-y-auto p-2">{treeNavContent}</div>
    </aside>
  );

  // Shared detail content: the desktop inspector and the mobile details
  // sheet render the same source data through these two functions.
  const folderDetailsContent = (folder: MediaFolderDto) => {
    const isCurrent = folder.id === folderId && !searching && !recent;
    const subfolders = childCountByParent.get(folder.id) ?? 0;
    return (
      <div className="space-y-4">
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
  };

  const assetDetailsContent = (asset: MediaAssetDto, detailData: typeof detail) => (
    <div className="space-y-4">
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
        <div><dt className="text-xs text-muted-foreground">Location</dt><dd className="break-all">{detailData?.folderPath ? `${detailData.folderPath}/` : ''}{asset.filename}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Type</dt><dd>{asset.mimeType}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Size</dt><dd>{formatSize(asset.sizeBytes)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">References</dt><dd>{asset.referenceCount}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Uploaded</dt><dd>{new Date(asset.createdAt).toLocaleString()}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Modified</dt><dd>{new Date(asset.updatedAt).toLocaleString()}</dd></div>
      </dl>
      {detailData && detailData.references.length > 0 ? (
        <div>
          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Used by</h3>
          <ol className="space-y-1.5 text-sm">
            {detailData.references.map((ref, i) => (
              <li key={i} className="rounded-md border px-2 py-1.5">
                {ref.href ? (
                  <a href={ref.href} target="_blank" rel="noreferrer" className="block font-medium text-primary hover:underline">
                    {ref.label}
                  </a>
                ) : (
                  <span className="block font-medium">{ref.label}</span>
                )}
                <span className="block text-xs text-muted-foreground">{ref.detail}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : detailData ? (
        <p className="text-xs text-muted-foreground">Not referenced anywhere yet.</p>
      ) : null}
      {capabilities.canManageVisibility ? (
        <VisibilityControl asset={asset} onSaved={() => void load()} />
      ) : (
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">Visibility</h3>
          <p className="text-sm">{asset.visibility === 'PUBLIC' ? 'Public' : 'Private'}</p>
        </div>
      )}
      {capabilities.canManageMetadata ? (
        <AltTextEditor asset={asset} onSaved={() => void load()} />
      ) : asset.altText ? (
        <div><h3 className="text-xs font-medium text-muted-foreground">Default alt text</h3><p className="text-sm">{asset.altText}</p></div>
      ) : null}
      {renderButtonActions(assetMenuActions(asset))}
    </div>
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
      return (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Details</h2>
          {folderDetailsContent(singleSelectedItem.folder)}
        </div>
      );
    }
    if (singleSelectedItem?.kind === 'asset') {
      const asset = detail?.asset ?? singleSelectedItem.asset;
      return (
        <div className="space-y-4">
          <h2 className="text-sm font-semibold">Details</h2>
          {assetDetailsContent(asset, detail)}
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
      {/* The viewer owns a real history entry (?file=…) — bypass the
          overlay-history sentinel so ONE Back press pops the URL entry
          itself (Back closes preview → previous folder; Forward reopens). */}
      <OverlayHistoryBypassProvider value={!!viewer}>
        <MediaViewer
          asset={viewer}
          onClose={closeViewer}
          onPrev={viewerIndex > 0 ? () => stepViewer(-1) : undefined}
          onNext={viewerIndex >= 0 && viewerIndex < assets.length - 1 ? () => stepViewer(1) : undefined}
          positionLabel={viewerIndex >= 0 ? `${viewerIndex + 1} of ${assets.length}` : undefined}
        />
      </OverlayHistoryBypassProvider>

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
        <DropdownMenuContent
          align={menuState?.align ?? 'start'}
          className="w-52"
          // The trigger is an invisible positioning dummy; restoring focus
          // to it would blur whatever the menu action just mounted (the
          // inline rename editor). Focus is the action's to claim.
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {menuState
            ? renderDropdownActions(
                menuState.kind === 'item'
                  ? actionsForItem(menuState.item)
                  : menuState.kind === 'recycle'
                    ? recycleMenuActions(menuState.entry)
                    : backgroundMenuActions(menuState.destFolderId),
              )
            : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Touch action sheet */}
      <DraggableBottomSheet
        open={!!actionsItem}
        onOpenChange={(open) => { if (!open) { setActionsItem(null); } }}
        title={actionsItem ? itemName(actionsItem) : 'Actions'}
        defaultHeight={0.5}
      >
        {actionsItem ? (
          <div className="space-y-2 p-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 w-full justify-start lg:hidden"
              onClick={() => setDetailsSheetItem(actionsItem)}
            >
              <Info className="size-4" /> Details
            </Button>
            {renderButtonActions(actionsForItem(actionsItem))}
          </div>
        ) : null}
      </DraggableBottomSheet>

      {/* Mobile folder-navigation drawer: the full tree without giving up
          browser width. Selecting a destination closes it (navigateTree). */}
      <Sheet
        open={folderDrawerOpen}
        onOpenChange={setFolderDrawerOpen}
        overlayCloseDisposition={() => (drawerNavigatingRef.current ? 'keep' : 'pop')}
      >
        <SheetContent side="left" className="flex w-[min(20rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] flex-col p-0">
          <SheetHeader className="border-b px-4 py-3">
            <SheetTitle>Folders</SheetTitle>
            <SheetDescription className="sr-only">Browse media folders.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">{treeNavContent}</div>
        </SheetContent>
      </Sheet>

      {/* Mobile details: the same content as the desktop inspector, in a
          draggable sheet that expands when reference lists are long. */}
      <DraggableBottomSheet
        open={!!detailsSheetItem}
        onOpenChange={(open) => { if (!open) { setDetailsSheetItem(null); } }}
        title={detailsSheetItem ? itemName(detailsSheetItem) : 'Details'}
        defaultHeight={0.6}
      >
        {detailsSheetItem ? (
          <div className="p-3">
            {detailsSheetItem.kind === 'folder'
              ? folderDetailsContent(detailsSheetItem.folder)
              : assetDetailsContent(detailsSheetItem.asset, detail?.asset.id === detailsSheetItem.asset.id ? detail : null)}
          </div>
        ) : null}
      </DraggableBottomSheet>

      {/* ZIP extraction: plan preview (entries, size, structure, unsafe
          entries) → destination choice → extract. Original kept or trashed
          after success; a failed extraction leaves nothing partial
          (server-side two-phase flow). */}
      <ResponsiveDialog
        mobileDefaultHeight={0.7}
        open={!!extractDialog}
        onOpenChange={(open) => { if (!open && !extractDialog?.busy) setExtractDialog(null); }}
        title={`Extract “${extractDialog?.asset.filename ?? ''}”`}
        description="The archive is inspected and validated server-side before anything is written. Unsafe entries (path traversal, absolute paths, special files) are rejected."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setExtractDialog(null)} disabled={!extractDialog || extractDialog.busy}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void submitExtract()} disabled={!extractDialog?.plan || extractDialog?.busy || !!extractDialog?.error}>
              {extractDialog?.busy ? <Loader2 className="size-4 animate-spin" /> : <Archive className="size-4" />} Extract here
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {extractDialog?.inspecting ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Inspecting the archive…</p>
          ) : null}
          {extractDialog?.plan ? (
            <div className="space-y-2 text-sm">
              <p>
                <span className="font-medium">{extractDialog.plan.files.length}</span> file{extractDialog.plan.files.length === 1 ? '' : 's'} and{' '}
                <span className="font-medium">{extractDialog.plan.directories.length}</span> folder{extractDialog.plan.directories.length === 1 ? '' : 's'} ·{' '}
                {formatSize(extractDialog.plan.totalUncompressedBytes)} extracted
              </p>
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs text-muted-foreground" aria-label="Archive structure">
                {extractDialog.plan.files.slice(0, 30).map((f) => (
                  <li key={f.path} className="truncate">{f.path} <span className="text-muted-foreground/70">({formatSize(f.sizeBytes)})</span></li>
                ))}
                {extractDialog.plan.files.length > 30 ? <li>…and {extractDialog.plan.files.length - 30} more files</li> : null}
              </ul>
              {extractDialog.plan.skipped.length > 0 ? (
                <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs" role="alert">
                  <p className="font-medium text-destructive">{extractDialog.plan.skipped.length} unsafe entr{extractDialog.plan.skipped.length === 1 ? 'y' : 'ies'} will be skipped:</p>
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {extractDialog.plan.skipped.slice(0, 4).map((sk) => <li key={sk.path} className="truncate">{sk.path} — {sk.reason}</li>)}
                  </ul>
                </div>
              ) : null}
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-muted-foreground">Destination</legend>
                {([['here', `Into this folder (“${breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files'}”)`], ['new', 'Into a new subfolder named after the archive'], ['existing', `Into “${breadcrumbs[breadcrumbs.length - 1]?.name ?? 'the current folder'}”`]] as const).map(([value, label]) => (
                  <label key={value} className="flex min-h-9 items-center gap-2 rounded-md border px-2 py-1.5 text-sm has-[[data-state=checked]]:border-primary">
                    <input
                      type="radio"
                      name="media-extract-mode"
                      value={value}
                      checked={extractDialog.mode === value}
                      onChange={() => setExtractDialog((prev) => (prev ? { ...prev, mode: value } : prev))}
                      disabled={extractDialog.busy}
                      className="accent-primary"
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <label className="flex min-h-9 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={extractDialog.keepOriginal}
                  onChange={(e) => setExtractDialog((prev) => (prev ? { ...prev, keepOriginal: e.target.checked } : prev))}
                  disabled={extractDialog.busy}
                  className="accent-primary"
                />
                Keep the original archive after extraction
              </label>
            </div>
          ) : null}
          {extractDialog?.error ? <p role="alert" className="text-sm text-destructive">{extractDialog.error}</p> : null}
        </div>
      </ResponsiveDialog>
      {/* Folder-upload pre-flight: counts, size and structure shown BEFORE
          anything uploads; cancelling uploads nothing. */}
      <ResponsiveDialog
        mobileDefaultHeight={0.55}
        open={!!folderUpload}
        onOpenChange={(open) => { if (!open) setFolderUpload(null); }}
        title="Upload folder"
        description="The folder structure is recreated beneath the destination; empty folders are kept."
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setFolderUpload(null)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void confirmFolderUpload()}>Upload {folderUpload ? folderUpload.files.length : 0} files</Button>
          </>
        }
      >
        {folderUpload ? (
          <div className="space-y-2 text-sm" data-testid="folder-upload-preflight">
            <p><span className="font-medium">{folderUpload.files.length}</span> file{folderUpload.files.length === 1 ? '' : 's'} · {formatSize(folderUpload.files.reduce((sum, f) => sum + f.file.size, 0))}</p>
            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs text-muted-foreground" aria-label="Folder structure">
              {folderUpload.files.slice(0, 30).map(({ file, relativePath }) => (
                <li key={`${relativePath}-${file.name}`} className="truncate">{relativePath || file.name}</li>
              ))}
              {folderUpload.files.length > 30 ? <li>…and {folderUpload.files.length - 30} more</li> : null}
            </ul>
          </div>
        ) : null}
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
        onOpenChange={(open) => { if (!open) { setNewFolderOpen(false); setNewFolderParentId(null); } }}
        title="New folder"
        description={`Inside ${newFolderParentId ? `“${tree.find((f) => f.id === newFolderParentId)?.name ?? 'the chosen folder'}”` : searching ? 'the current folder' : (breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files')}.`}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setNewFolderOpen(false); setNewFolderParentId(null); }}>Cancel</Button>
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

  const currentFolderLabel = recycle
    ? 'Recycle bin'
    : recent && !searching
      ? 'Recent files'
      : searching
        ? 'Search results'
        : (breadcrumbs[breadcrumbs.length - 1]?.name ?? 'All files');

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* One unified workspace: a single bordered box wraps the navigation
          strip, toolbar and all three panes (tree / browser / inspector),
          divided by borders. Phones go edge-to-edge inside the content
          region (the page wrapper cancels <main>'s padding) and the
          border appears at lg. */}
      <div data-media-workspace className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background lg:rounded-xl lg:border lg:shadow-sm">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        {/* At the library ROOT the internal Back stack is exhausted: the
            first header button becomes the app EXIT — router.back() to the
            route the user came from (the immersive surface has no shell
            chrome of its own). */}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-11 shrink-0 lg:hidden"
          aria-label="Leave media library"
          onClick={() => router.back()}
        >
          <ArrowLeft className="size-4" />
        </Button>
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
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11 min-w-0 shrink lg:hidden"
          aria-label={`Browse folders — ${currentFolderLabel}`}
          onClick={() => setFolderDrawerOpen(true)}
        >
          <FolderTree className="size-4 shrink-0" />
          <span className="truncate">{currentFolderLabel}</span>
        </Button>
        <div className="hidden min-w-0 flex-1 lg:block">{breadcrumbsBar}</div>
        <div className="min-w-0 flex-1 lg:hidden" />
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
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="hidden size-11 shrink-0 lg:inline-flex lg:size-9"
          aria-label="Toggle details panel"
          aria-expanded={inspectorOpen}
          title={inspectorOpen ? 'Hide details panel' : 'Show details panel'}
          onClick={() => setInspectorOpen((open) => !open)}
        >
          <PanelRight className="size-4" />
        </Button>
      </div>
      {!recycle ? <div className="shrink-0 px-3 pt-2">{toolbar}</div> : null}
      {!recycle && uploadsBar ? <div className="shrink-0 px-3 pt-2">{uploadsBar}</div> : null}

      <div className="flex min-h-0 flex-1">
        {sidebarOpen ? treeAside : null}
        <section
          ref={browserScrollRef}
          aria-label={recycle ? 'Recycle bin' : 'Library items'}
          onPointerDown={onBrowserPointerDown}
          onPointerMove={onBrowserPointerMove}
          onPointerUp={onBrowserPointerUp}
          onPointerCancel={onBrowserPointerUp}
          onContextMenu={handleBrowserContextMenu}
          className={cn(
            'min-h-0 min-w-0 flex-1 touch-pan-y overflow-y-auto px-3 py-3 lg:px-4',
            marqueeRect && 'select-none',
          )}
        >
          {errorBox}
          {loading ? (
            <LoadingRow />
          ) : (
            <div
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('Files') && capabilities.canWrite) {
                  e.preventDefault();
                  setContainerDrag(true);
                }
              }}
              onDragLeave={() => setContainerDrag(false)}
              onDrop={(e) => {
                setContainerDrag(false);
                if (!capabilities.canWrite || dragPayloadRef.current) return;
                // External drop (folders included) onto the background:
                // recursive collection keeps structure; a flat file drop
                // uploads straight into the browsed folder.
                if (e.dataTransfer.types.includes('Files')) {
                  e.preventDefault();
                  const dest = uploadTargetFolderRef.current ?? folderId;
                  uploadTargetFolderRef.current = null;
                  void collectFilesFromDataTransfer(e.dataTransfer).then((collected) => {
                    if (collected.internal) return;
                    const deep = collected.files.some((f) => f.relativePath.includes('/'));
                    if (deep) requestFolderUpload(collected.files, dest);
                    else if (collected.files.length > 0) enqueueFiles(collected.files, dest);
                  });
                }
              }}
              className={cn(
                containerDrag && 'rounded-lg outline-dashed outline-2 outline-primary',
                // Reserve room so the fixed selection bar never covers the
                // last row of the scrollable browser.
                activeSelectionBar !== null && 'pb-24 lg:pb-6',
              )}
            >
              {recycle ? recycleContent : recent && !searching ? (
                <div className="space-y-3">
                  <div>
                    <h2 className="text-base font-semibold">Recent files</h2>
                    <p className="text-sm text-muted-foreground">Recently uploaded or modified files across the whole library.</p>
                  </div>
                  {browserContent}
                </div>
              ) : browserContent}
            </div>
          )}
          {marqueeRect ? (
            <div
              aria-hidden
              className="pointer-events-none fixed z-30 rounded-sm border border-primary/60 bg-primary/10"
              style={{ left: marqueeRect.x, top: marqueeRect.y, width: marqueeRect.w, height: marqueeRect.h }}
            />
          ) : null}
        </section>
        {inspectorOpen ? (
          <aside className="hidden min-h-0 w-80 shrink-0 flex-col border-l lg:flex" aria-label="Item details">
            <div className="min-h-0 flex-1 overflow-y-auto p-4">{recycle ? (
              <div className="space-y-3">
                <h2 className="text-sm font-semibold">Recycle bin</h2>
                <p className="text-sm text-muted-foreground">
                  {recycleEntries.length} item{recycleEntries.length === 1 ? '' : 's'} awaiting restore or permanent deletion.
                </p>
                <p className="text-sm text-muted-foreground">Restoring a file or folder also restores any trashed folders above it.</p>
              </div>
            ) : detailsPanel}</div>
          </aside>
        ) : null}
      </div>
      </div>

      {/* Floating selection bar: fixed on every viewport so appearing on
          the first click never shifts layout (which would break the
          second click of a double-click). On phones it docks above the
          app bottom navigation; on desktop it centers as a pill. */}
      {activeSelectionBar !== null ? (
        <div className="fixed inset-x-3 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-30 lg:inset-x-auto lg:right-auto lg:bottom-6 lg:left-1/2 lg:-translate-x-1/2">
          <div className="mx-auto w-fit max-w-full rounded-lg border bg-background/95 px-3 py-2 shadow-lg backdrop-blur">
            {activeSelectionBar}
          </div>
        </div>
      ) : null}

      {dialogs}
    </div>
  );
}

/**
 * Directory prefixes that contain no files at all (from a recursive
 * external drop). Input: relative file paths.
 */
function collectEmptyDirectories(files: DroppedFile[]): string[] {
  const allDirs = new Set<string>();
  const dirsContainingFiles = new Set<string>();
  for (const { relativePath } of files) {
    const segments = relativePath.split('/');
    segments.pop();
    let acc = '';
    for (const segment of segments) {
      const parent = acc;
      acc = acc ? `${acc}/${segment}` : segment;
      allDirs.add(acc);
      if (parent) dirsContainingFiles.add(parent);
    }
  }
  return [...allDirs].filter((d) => !dirsContainingFiles.has(d) && !files.some((f) => f.relativePath.startsWith(`${d}/`)));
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
 * selected, Enter commits, Esc cancels, errors stay inline and the input
 * disables while submitting so a rename cannot double-fire.
 *
 * Focus lifecycle: the editor is often mounted in the same tick the
 * context menu closes, and Radix restores focus to its trigger during
 * that close — an unconditional blur-commit would instantly submit the
 * unchanged draft and unmount the editor ("rename does nothing"). Two
 * guards prevent that: mounts within a short grace window simply
 * refocus (treating the blur as focus theft, not user intent), and a
 * blur with an UNCHANGED draft cancels without submitting. A changed
 * draft still commits on blur, like native explorers.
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
  const mountedAtRef = React.useRef(Date.now());

  React.useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    // Keep the edited row visible while the on-screen keyboard opens
    // (mobile): bring the editor into the scroll viewport first, then
    // focus and preselect the stem (extension preserved by the server).
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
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
    if (draft.trim() === initialName.trim()) {
      // Unchanged draft: close quietly, never submit.
      finish();
      return;
    }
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

  const cancel = () => {
    if (submittingRef.current) return;
    settledRef.current = true;
    onDone();
  };

  const handleBlur = () => {
    if (settledRef.current || submittingRef.current) return;
    // Focus stolen right after mount (menu-close restoration): not a
    // user decision — take focus back and stay open.
    if (Date.now() - mountedAtRef.current < 400) {
      inputRef.current?.focus();
      return;
    }
    void commit();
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
          className="h-8 min-w-0 flex-1"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            // IME composition: Enter confirms the candidate word — never
            // submit the rename while composing.
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancel();
            }
          }}
          onKeyUp={(e) => e.stopPropagation()}
          onBlur={handleBlur}
        />
        {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-8 shrink-0"
          aria-label="Save name"
          disabled={busy}
          // mousedown fires before blur: commit explicitly and keep blur
          // from double-submitting (submittingRef guards the race).
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void commit()}
        >
          <Check className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-8 shrink-0"
          aria-label="Cancel rename"
          disabled={busy}
          onMouseDown={(e) => e.preventDefault()}
          onClick={cancel}
        >
          <X className="size-4" />
        </Button>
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

/**
 * Public visibility control (asset details): shows whether the image is
 * currently anonymously accessible and lets `media.edit` holders publish or
 * unpublish it. Only image assets can ever be published — non-images render
 * the control disabled with the reason. Server actions enforce the same
 * rules; this is convenience UI, never the security boundary.
 */
function VisibilityControl({ asset, onSaved }: { asset: MediaAssetDto; onSaved: () => void }) {
  const isImage = asset.mimeType.startsWith('image/');
  const [busy, setBusy] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const toggle = async () => {
    setBusy(true);
    const res = await setMediaAssetVisibilityAction({
      assetId: asset.id,
      visibility: asset.visibility === 'PUBLIC' ? 'PRIVATE' : 'PUBLIC',
    });
    setBusy(false);
    if (res.ok) {
      toast.success(res.data.asset.visibility === 'PUBLIC' ? 'Image published to the public media domain.' : 'Image set to private.');
      onSaved();
    } else {
      toast.error(res.error);
    }
  };
  const copyPublicUrl = async () => {
    if (!asset.publicUrl) return;
    try {
      await navigator.clipboard.writeText(asset.publicUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('The public URL could not be copied.');
    }
  };
  return (
    <div className="space-y-1.5" data-testid="media-visibility-control">
      <h3 className="text-xs font-medium text-muted-foreground">Public visibility</h3>
      <p className="text-sm">
        {asset.visibility === 'PUBLIC'
          ? 'Public — anonymously accessible on the public media domain.'
          : 'Private — only reachable through authenticated BMS URLs.'}
      </p>
      {!isImage ? (
        <p className="text-xs text-muted-foreground">Only image files can be published.</p>
      ) : null}
      {asset.visibility === 'PUBLIC' && asset.publicUrl ? (
        <p className="break-all font-mono text-xs text-muted-foreground">{asset.publicUrl}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void toggle()}
          disabled={busy || !isImage}
          data-testid="media-visibility-toggle"
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : asset.visibility === 'PUBLIC' ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          {asset.visibility === 'PUBLIC' ? 'Make private' : 'Make public'}
        </Button>
        {asset.visibility === 'PUBLIC' && asset.publicUrl ? (
          <Button type="button" variant="outline" size="sm" onClick={() => void copyPublicUrl()}>
            <Link2 className="size-4" /> {copied ? 'Copied' : 'Copy public URL'}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Publishing makes the image reachable without login via its stable URL. Unpublishing revokes access; CDN caches
        refresh within five minutes.
      </p>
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
