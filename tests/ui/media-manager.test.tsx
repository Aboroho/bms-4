import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { MediaManager, type MediaCapabilities } from '@/features/media/ui/components/media-manager';
import type { MediaAssetDto, MediaFolderDto } from '@/features/media/application/context';

const actions = vi.hoisted(() => ({
  copyMediaAssetsAction: vi.fn(),
  copyMediaFolderAction: vi.fn(),
  createMediaFolderAction: vi.fn(),
  emptyRecycleBinAction: vi.fn(),
  extractMediaArchiveAction: vi.fn(),
  getMediaAssetAction: vi.fn(),
  inspectMediaArchiveAction: vi.fn(),
  listMediaFolderAction: vi.fn(),
  listMediaTreeAction: vi.fn(),
  listRecycleBinAction: vi.fn(),
  moveMediaAssetsAction: vi.fn(),
  moveMediaFolderAction: vi.fn(),
  permanentDeleteMediaAssetsAction: vi.fn(),
  permanentDeleteMediaFoldersAction: vi.fn(),
  renameMediaAssetAction: vi.fn(),
  renameMediaFolderAction: vi.fn(),
  restoreMediaAction: vi.fn(),
  trashMediaAssetsAction: vi.fn(),
  trashMediaFoldersAction: vi.fn(),
  updateMediaAssetMetadataAction: vi.fn(),
}));

vi.mock('@/features/media/server/actions', () => actions);

// The router object must be a stable singleton: the manager memoizes
// navigation callbacks on it, and a fresh object per render would make
// its data-loading effect refire after every render.
const routerStub = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => routerStub,
  usePathname: () => '/media',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const stamp = '2026-01-01T00:00:00.000Z';

/** Mutable per-test asset state (see beforeEach). */
let assetState: MediaAssetDto;

const folder: MediaFolderDto = {
  id: 'f1', name: 'products', parentId: null, path: 'products', deletedAt: null,
  createdAt: stamp, updatedAt: stamp,
};

const asset: MediaAssetDto = {
  id: 'a1', folderId: 'f1', filename: 'shoe.png', originalFilename: 'shoe.png',
  storageKey: 'products/shoe.png', extension: 'png', mimeType: 'image/png',
  sizeBytes: 2048, altText: 'Red shoe', url: '/media/products/shoe.png',
  visibility: 'PRIVATE', publicUrl: null,
  referenceCount: 2, deletedAt: null, createdAt: stamp, updatedAt: stamp,
};

const full: MediaCapabilities = {
  canRead: true, canWrite: true, canEdit: true,
  canRename: true, canMove: true, canCopy: true,
  canManageFolders: true, canManageMetadata: true, canManageVisibility: true,
  canDelete: true, canRestore: true, canPermanentDelete: true, canManageSettings: false,
  zipExtractionEnabled: true,
  maxFileSizeBytes: 10_000_000, maxFilesPerUpload: 20,
};

const readOnly: MediaCapabilities = {
  canRead: true, canWrite: false, canEdit: false,
  canRename: false, canMove: false, canCopy: false,
  canManageFolders: false, canManageMetadata: false, canManageVisibility: false,
  canDelete: false, canRestore: true, canPermanentDelete: true, canManageSettings: false,
  zipExtractionEnabled: false,
  maxFileSizeBytes: 10_000_000, maxFilesPerUpload: 20,
};

function stubViewport(mobile: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: mobile && query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }) as MediaQueryList);
}

beforeEach(() => {
  vi.clearAllMocks();
  stubViewport(false);
  // View-mode persistence (localStorage) and panel prefs leak across tests
  // in the same file — every test must start from the default grid view.
  localStorage.clear();
  // The jsdom window (and its History) is shared across tests in this file,
  // and the manager commits navigation through the native History API —
  // without a reset, a `?file=`/`?folder=` URL left by an earlier test
  // leaks into the next one (the popstate handler reads the popped URL as
  // the committed truth, exactly like the real app). The real app
  // guarantees mount-props ⇔ URL agreement (the server renders from the
  // URL); restore that invariant before every test.
  window.history.replaceState({}, '', '/');
  // Mutable so rename/extraction tests can flip fields and assert the
  // post-mutation listing really shows the new state.
  assetState = { ...asset };
  actions.listMediaFolderAction.mockImplementation(async (input: { folderId: string | null }) => {
    if (input.folderId === 'f1') {
      return {
        ok: true,
        data: {
          mode: 'folder',
          folder,
          breadcrumbs: [{ id: null, name: 'All files' }, { id: 'f1', name: 'products' }],
          folders: [],
          assets: [{ ...assetState }],
        },
      };
    }
    return {
      ok: true,
      data: {
        mode: 'folder',
        folder: null,
        breadcrumbs: [{ id: null, name: 'All files' }],
        folders: [folder],
        assets: [],
      },
    };
  });
  actions.listMediaTreeAction.mockResolvedValue({ ok: true, data: { folders: [folder] } });
  actions.getMediaAssetAction.mockResolvedValue({
    ok: true,
    data: {
      asset: { ...assetState },
      folderPath: 'products',
      references: [
        { label: 'Product: Media shoe', detail: 'Primary image · MED-1' },
        { label: 'Product: Media shoe', detail: 'Gallery image' },
      ],
    },
  });
  actions.createMediaFolderAction.mockResolvedValue({ ok: true, data: { folder } });
  actions.renameMediaAssetAction.mockResolvedValue({ ok: true, data: {} });
  actions.inspectMediaArchiveAction.mockResolvedValue({
    ok: true,
    data: { filename: 'bundle.zip', sizeBytes: 1024, files: [{ path: 'bundle/pic.png', sizeBytes: 512 }], directories: [{ path: 'bundle' }], totalUncompressedBytes: 512, skipped: [] },
  });
  actions.extractMediaArchiveAction.mockResolvedValue({ ok: true, data: { created: 1, folderId: 'f2', keptOriginal: true } });
  actions.listRecycleBinAction.mockResolvedValue({
    ok: true,
    data: {
      entries: [{
        kind: 'asset', id: 'a9', name: 'old.png', originalPath: 'old.png',
        deletedAt: stamp, sizeBytes: 512, referenceCount: 0,
  visibility: 'PRIVATE' as const,
  publicUrl: null,
      }],
    },
  });
  actions.trashMediaAssetsAction.mockResolvedValue({ ok: true, data: { moved: 1 } });
  actions.restoreMediaAction.mockResolvedValue({ ok: true, data: { restored: 1 } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Desktop opens folders on double-click (two quick clicks); a single
// click only selects.
function dblClick(el: HTMLElement) {
  fireEvent.click(el);
  fireEvent.click(el);
}

describe('MediaManager (desktop)', () => {
  it('renders the folder tree and navigates into folders', async () => {
    render(<MediaManager capabilities={full} />);
    const open = await screen.findByRole('button', { name: /Open folder products/ });
    expect(screen.getByRole('button', { name: /New folder/ })).toBeInTheDocument();
    dblClick(open);
    expect(await screen.findByText('shoe.png')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('products');
  });

  it('shows file details, reference count and where the file is used', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    expect(await screen.findByText('Used by')).toBeInTheDocument();
    expect(screen.getAllByText('Product: Media shoe')).toHaveLength(2);
    expect(screen.getByText(/Primary image/)).toBeInTheDocument();
    expect(actions.getMediaAssetAction).toHaveBeenCalledWith({ assetId: 'a1' });
  });

  it('requires confirmation before trashing and calls the trash action', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    // Both the selection toolbar and the details panel offer Delete;
    // the toolbar is the bulk-action path under test.
    fireEvent.click(within(await screen.findByRole('toolbar', { name: 'Selected items' })).getByRole('button', { name: /^Delete$/ }));
    expect(await screen.findByText('Move to recycle bin?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move to recycle bin' }));
    await waitFor(() => expect(actions.trashMediaAssetsAction).toHaveBeenCalledWith({ assetIds: ['a1'] }));
  });

  it('hides write controls for read-only users but still browses', async () => {
    render(<MediaManager capabilities={{ ...full, canWrite: false, canEdit: false, canDelete: false }} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    expect(screen.queryByRole('button', { name: /New folder/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Upload$/ })).not.toBeInTheDocument();
  });

  it('shows the recycle bin with original locations and restores items', async () => {
    render(<MediaManager capabilities={full} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    fireEvent.click(screen.getAllByRole('button', { name: /Recycle bin/ })[0]!);
    expect(await screen.findByText('old.png')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Restore old\.png|Restore/ }));
    await waitFor(() => expect(actions.restoreMediaAction).toHaveBeenCalled());
  });

  it('surfaces listing errors instead of an empty grid', async () => {
    actions.listMediaFolderAction.mockResolvedValue({ ok: false, error: 'Library unavailable' });
    render(<MediaManager capabilities={full} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Library unavailable');
  });

  it('gates drag-to-move behind media.move (bug B)', async () => {
    render(<MediaManager capabilities={readOnly} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    expect(screen.queryByRole('button', { name: /^Upload$/ })).not.toBeInTheDocument();
    // The folder card in a read-only surface is not a drag source.
    const card = document.querySelector('[data-media-item="folder:f1"]');
    expect(card).not.toBeNull();
    expect(card!.getAttribute('draggable')).toBe('false');
  });

  it('deep-links ?file= into the preview and closing stays in the app (no exit)', async () => {
    render(<MediaManager capabilities={full} initialFolderId="f1" initialFileId="a1" />);
    // The viewer resolves the deep-linked asset through the detail action.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('shoe.png').length).toBeGreaterThan(0);
    expect(actions.getMediaAssetAction).toHaveBeenCalledWith({ assetId: 'a1' });
    // A DIRECT deep link has no in-app history: closing REPLACES the URL
    // (no back()) instead of popping past the media root.
    const replaceSpy = spyHistoryReplace();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(currentUrl()).toBe('/?folder=f1'));
    expect(replaceSpy).toHaveBeenCalled();
    expect(routerStub.back).not.toHaveBeenCalled();
  });

  it('suspends explorer shortcuts while any overlay is open (bug I)', async () => {
    const first = render(<MediaManager capabilities={full} initialFolderId="f1" />);
    first.unmount();
    render(<MediaManager capabilities={full} initialFolderId="f1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    // Open the viewer (an overlay): the Delete shortcut must NOT open the
    // trash confirmation underneath it.
    fireEvent.click(screen.getAllByRole('button', { name: 'Preview' })[0]!);
    const dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(screen.queryByText('Move to recycle bin?')).not.toBeInTheDocument();
    // Closing the preview pops its history entry (?file=): the close is a
    // real router.back(), never an app exit.
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(routerStub.back).toHaveBeenCalled());
  });

  it('Delete works with no overlay open (control for the suspension test)', async () => {
    render(<MediaManager capabilities={full} initialFolderId="f1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(await screen.findByText('Move to recycle bin?')).toBeInTheDocument();
  });
});

describe('MediaManager (mobile)', () => {
  it('uses the touch layout with upload shortcut and recycle entry', async () => {
    stubViewport(true);
    render(<MediaManager capabilities={full} />);
    expect(await screen.findByRole('button', { name: 'Upload files' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Recycle bin/ }).length).toBeGreaterThan(0);
    // Back is disabled at the root; folders still open by tap.
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Open folder products/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled());
  });
});

// ---------------------------------------------------------------------------
// Helpers for the viewer / context-menu / rename regression suites
// ---------------------------------------------------------------------------
const pushes = () => routerStub.push.mock.calls.map((c) => c[0] as string);

/**
 * Counts real pushState calls during a window — the concrete signal that a
 * guard sentinel or barrier entry was (or was not) stacked. Robust across
 * tests, which share one jsdom history.
 */
function spyHistoryPush() {
  return vi.spyOn(window.history, 'pushState');
}

function spyHistoryReplace() {
  return vi.spyOn(window.history, 'replaceState');
}

/**
 * The committed URL of the CURRENT history entry. In-app navigation commits
 * synchronously through the native History API (Next's `__NA` passthrough),
 * so this reflects the manager's view immediately.
 */
function currentUrl() {
  return `${window.location.pathname}${window.location.search}`;
}

/** Settles the deferred menu→dialog hand-off (real popstate + fallback). */
async function settleOverlayHandoff() {
  await new Promise((resolve) => setTimeout(resolve, 160));
}

describe('Media viewer history ownership', () => {
  async function openPreviewFromGrid() {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    dblClick(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    return screen.findByRole('dialog');
  }

  it('opens from the grid as ONE real ?file= entry without stacking a guard sentinel', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    const pushSpy = spyHistoryPush();
    dblClick(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText('shoe.png').length).toBeGreaterThan(0);
    // The viewer's URL entry is committed synchronously (native pushState).
    expect(currentUrl()).toBe('/?folder=f1&file=a1');
    // EXACTLY one real entry above the folder view: the viewer's own — no
    // overlay-history sentinel stacked on top of it.
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('opens from the list view with the same single-entry behaviour', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    const pushSpy = spyHistoryPush();
    dblClick(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(currentUrl()).toBe('/?folder=f1&file=a1');
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('opens from the context menu by replacing the menu barrier (never two entries)', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    const pushSpy = spyHistoryPush();
    // Right-click the asset card: the menu pushes ONE barrier entry.
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    expect(pushSpy).toHaveBeenCalledTimes(1);
    const replaceSpy = spyHistoryReplace();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    // The menu's barrier entry is REPLACED by the preview entry in place —
    // no second entry (viewer sentinel) stacked on top.
    expect(currentUrl()).toBe('/?folder=f1&file=a1');
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('closes exactly once via the footer Close (single router.back, folder view intact)', async () => {
    const dialog = await openPreviewFromGrid();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(routerStub.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Same folder remains: the products breadcrumb and asset card are back.
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('products');
    expect(screen.getByRole('button', { name: /Select shoe\.png/ })).toBeInTheDocument();
  });

  it('closes exactly once via the top-right X', async () => {
    const dialog = await openPreviewFromGrid();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[1]!);
    await waitFor(() => expect(routerStub.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes exactly once via Escape', async () => {
    const dialog = await openPreviewFromGrid();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(routerStub.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes exactly once via outside click', async () => {
    const user = userEvent.setup();
    await openPreviewFromGrid();
    // The modal viewer disables pointer events on <body>; restore them so
    // user-event can deliver the outside pointerdown Radix dismisses on.
    document.body.style.pointerEvents = 'auto';
    await user.click(document.body);
    await waitFor(() => expect(routerStub.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('browser Back closes the preview without leaving BMS and without double navigation', async () => {
    const view = render(<MediaManager capabilities={full} initialFolderId="f1" initialFileId="a1" />);
    await screen.findByRole('dialog');
    // The browser pops the ?file entry itself: a real Back changes the URL
    // first, then the router delivers the restored (bare folder) view —
    // emulate both steps in order.
    window.history.replaceState({}, '', '/?folder=f1');
    const replaceSpy = spyHistoryReplace();
    window.dispatchEvent(new PopStateEvent('popstate'));
    view.rerender(<MediaManager capabilities={full} initialFolderId="f1" />);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('products');
    // The app must NOT issue its own back/replace on top of the pop.
    expect(routerStub.back).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('closing a DIRECT ?file= deep link rewrites the URL instead of exiting', async () => {
    render(<MediaManager capabilities={full} initialFolderId="f1" initialFileId="a1" />);
    const dialog = await screen.findByRole('dialog');
    const replaceSpy = spyHistoryReplace();
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    // The entry is rewritten in place (native replaceState): same page, no
    // file param, and NO back that could exit the library.
    await waitFor(() => expect(currentUrl()).toBe('/?folder=f1'));
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(routerStub.back).not.toHaveBeenCalled();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('products');
  });

  it('on mobile the viewer is a Drawer and still owns its entry alone (no sentinel)', async () => {
    stubViewport(true);
    render(<MediaManager capabilities={full} />);
    fireEvent.click(await screen.findByRole('button', { name: /Open folder products/ }));
    const pushSpy = spyHistoryPush();
    fireEvent.click(await screen.findByRole('button', { name: /Select shoe\.png/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(currentUrl()).toBe('/?folder=f1&file=a1');
    expect(pushSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(routerStub.back).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Context-menu overlay transitions', () => {
  it('keeps the New Folder dialog open from the background context menu', async () => {
    render(<MediaManager capabilities={full} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    fireEvent.contextMenu(screen.getByRole('region', { name: 'Library items' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New folder' }));
    // The dialog must survive the barrier hand-off (previously it was
    // closed instantly by the guard reading the menu's barrier pop).
    const input = await screen.findByLabelText('Folder name');
    await settleOverlayHandoff();
    expect(input).toBeInTheDocument();
    // Cancel closes ONLY the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open folder products/ })).toBeInTheDocument();
    expect(pushes()).toHaveLength(0);
  });

  it('New Subfolder from a folder context menu keeps the folder as destination and survives Back', async () => {
    render(<MediaManager capabilities={full} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    fireEvent.contextMenu(screen.getByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New subfolder' }));
    expect(await screen.findByText(/Inside “products”\./)).toBeInTheDocument();
    await settleOverlayHandoff();
    // Browser Back closes the TOPMOST overlay (the dialog) — not the folder.
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Open folder products/ })).toBeInTheDocument();
    expect(routerStub.back).not.toHaveBeenCalled();
    // Re-open and create: the parent id is the right-clicked folder, and
    // the dialog closes only after the action succeeded.
    fireEvent.contextMenu(screen.getByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New subfolder' }));
    const input = await screen.findByLabelText('Folder name');
    fireEvent.change(input, { target: { value: 'spring' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
    await waitFor(() => expect(actions.createMediaFolderAction).toHaveBeenCalledWith({ name: 'spring', parentId: 'f1' }));
    await waitFor(() => expect(screen.queryByLabelText('Folder name')).not.toBeInTheDocument());
  });

  it('keeps the Extract archive dialog open from a file context menu', async () => {
    assetState = { ...assetState, mimeType: 'application/zip', filename: 'bundle.zip', extension: 'zip', url: '/media/products/bundle.zip' };
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Select bundle\.zip/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Extract archive…' }));
    // The dialog survives the menu hand-off and the inspect round-trip: the
    // archive structure (only rendered once the plan resolved) appears
    // INSIDE the same dialog, and the confirm button is enabled by the plan.
    const dialog = await screen.findByRole('dialog');
    const structure = await screen.findByLabelText('Archive structure');
    expect(within(structure).getAllByRole('listitem').length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole('button', { name: /Extract here/ })).toBeEnabled());
    expect(within(dialog).getByLabelText('Archive structure')).toBe(structure);
    await settleOverlayHandoff();
    expect(screen.getByRole('button', { name: /Extract here/ })).toBeEnabled();
    expect(screen.getByLabelText('Archive structure')).toBe(structure);
    // Back closes the dialog without navigating out of the folder.
    window.dispatchEvent(new PopStateEvent('popstate'));
    await waitFor(() => expect(screen.queryByLabelText('Archive structure')).not.toBeInTheDocument());
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('products');
  });

  it('the mobile action sheet hands over to a dialog without closing it', async () => {
    stubViewport(true);
    render(<MediaManager capabilities={full} />);
    fireEvent.click(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for shoe.png' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Move to recycle bin?')).toBeInTheDocument();
    await settleOverlayHandoff();
    expect(screen.getByText('Move to recycle bin?')).toBeInTheDocument();
  });
});

describe('Inline rename keeps the preview visible', () => {
  async function startGridRename() {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for shoe.png' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    return screen.findByLabelText('New name');
  }

  it('grid: the image thumbnail and card stay mounted while renaming', async () => {
    const input = await startGridRename();
    expect(input).toHaveValue('shoe.png');
    // The stable card (thumbnail + name slot) never unmounted, and no
    // preview dialog opened over it.
    expect(screen.getByRole('button', { name: 'Select shoe.png' })).toBeInTheDocument();
    expect(document.querySelector('img[alt="Red shoe"]')).not.toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Clicking the (inert) card does not open or select anything.
    fireEvent.click(screen.getByRole('button', { name: 'Select shoe.png' }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('New name')).toBeInTheDocument();
  });

  it('grid: a successful rename updates the displayed filename', async () => {
    const input = await startGridRename();
    actions.renameMediaAssetAction.mockImplementation(async ({ filename }: { filename: string }) => {
      assetState = { ...assetState, filename: filename.includes('.') ? filename : `${filename}.${assetState.extension}` };
      return { ok: true, data: {} };
    });
    fireEvent.change(input, { target: { value: 'sneaker' } });
    fireEvent.keyDown(screen.getByLabelText('New name'), { key: 'Enter' });
    await waitFor(() => expect(actions.renameMediaAssetAction).toHaveBeenCalledWith({ assetId: 'a1', filename: 'sneaker' }));
    // The listing reload shows the renamed asset (extension kept).
    expect(await screen.findByRole('button', { name: /Select sneaker\.png/ })).toBeInTheDocument();
    expect(screen.queryByLabelText('New name')).not.toBeInTheDocument();
  });

  it('grid: cancelling restores the original filename without a rename call', async () => {
    const input = await startGridRename();
    fireEvent.change(input, { target: { value: 'sneaker' } });
    fireEvent.keyDown(screen.getByLabelText('New name'), { key: 'Escape' });
    expect(screen.queryByLabelText('New name')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select shoe.png' })).toBeInTheDocument();
    expect(actions.renameMediaAssetAction).not.toHaveBeenCalled();
  });

  it('grid: the folder icon stays visible while renaming a folder', async () => {
    render(<MediaManager capabilities={full} />);
    await screen.findByRole('button', { name: /Open folder products/ });
    const browser = within(screen.getByRole('region', { name: 'Library items' }));
    fireEvent.click(browser.getByRole('button', { name: 'Folder actions for products' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await screen.findByLabelText('New name');
    expect(document.querySelector('.lucide-folder')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open folder products' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText('New name'), { key: 'Escape' });
    expect(screen.queryByLabelText('New name')).not.toBeInTheDocument();
  });

  it('list: the thumbnail, size and date stay visible while renaming', async () => {
    render(<MediaManager capabilities={full} />);
    dblClick(await screen.findByRole('button', { name: /Open folder products/ }));
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for shoe.png' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByLabelText('New name');
    expect(input).toHaveValue('shoe.png');
    // Thumbnail (preview) and the row's other columns never left.
    expect(screen.getByRole('button', { name: 'Select shoe.png' })).toBeInTheDocument();
    expect(document.querySelector('img[src="/media/products/shoe.png"]')).not.toBeNull();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    // No accidental open: clicking the row does nothing while editing.
    fireEvent.click(screen.getByRole('button', { name: 'Select shoe.png' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText('New name'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Select shoe.png' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Upload batch refresh follows the current folder
// ---------------------------------------------------------------------------

/**
 * The upload queue is created ONCE for the manager's lifetime, so its
 * batch-complete refresh must resolve `load` at CALL time. When it captured
 * the mount-time closure instead, uploading inside a folder refetched the
 * MOUNT view: the listing snapped back to "All files" (root folders and
 * breadcrumbs overwriting the folder view) although the asset was uploaded
 * into the folder, and the fresh card never appeared.
 */
describe('Upload batch refresh follows the current folder', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Minimal XHR: completes the queue's per-file POST asynchronously. */
  class FakeXHR {
    upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    status = 200;
    responseText = '';
    open() {}
    setRequestHeader() {}
    send() {
      setTimeout(() => {
        this.responseText = JSON.stringify({
          results: [{ filename: 'dropped.png', ok: true, asset: { ...assetState, filename: 'dropped.png', id: 'up1' } }],
        });
        this.onload?.();
      }, 0);
    }
  }

  it('uploading inside a folder refreshes the FOLDER listing, never the mount view', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR as unknown as typeof XMLHttpRequest);
    render(<MediaManager capabilities={full} />);
    // Mount at root — the queue is created HERE, so the buggy closure
    // captured THIS render's root `load`.
    await screen.findByRole('button', { name: /Open folder products/ });
    // Enter the folder, then upload through the hidden chooser input.
    dblClick(screen.getByRole('button', { name: /Open folder products/ }));
    await screen.findByRole('button', { name: /Select shoe\.png/ });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'dropped.png', { type: 'image/png' })],
      configurable: true,
    });
    fireEvent.change(input);
    // The batch-complete refresh must target the CURRENT folder…
    await waitFor(() => expect(actions.listMediaFolderAction.mock.calls.at(-1)?.[0]?.folderId).toBe('f1'));
    // …and the folder view must survive it: the folder asset card stays
    // visible and no root folder card leaks into the grid.
    expect(screen.getByRole('button', { name: /Select shoe\.png/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Open folder products/ })).not.toBeInTheDocument();
  });
});
