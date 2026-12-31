import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { MediaManager, type MediaCapabilities } from '@/features/media/ui/components/media-manager';
import type { MediaAssetDto, MediaFolderDto } from '@/features/media/application/context';

const actions = vi.hoisted(() => ({
  copyMediaAssetsAction: vi.fn(),
  copyMediaFolderAction: vi.fn(),
  createMediaFolderAction: vi.fn(),
  emptyRecycleBinAction: vi.fn(),
  getMediaAssetAction: vi.fn(),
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
  actions.listMediaFolderAction.mockImplementation(async (input: { folderId: string | null }) => {
    if (input.folderId === 'f1') {
      return {
        ok: true,
        data: {
          mode: 'folder',
          folder,
          breadcrumbs: [{ id: null, name: 'All files' }, { id: 'f1', name: 'products' }],
          folders: [],
          assets: [asset],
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
      asset,
      folderPath: 'products',
      references: [
        { label: 'Product: Media shoe', detail: 'Primary image · MED-1' },
        { label: 'Product: Media shoe', detail: 'Gallery image' },
      ],
    },
  });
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
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    // A DIRECT deep link has no in-app history: closing REPLACES the URL
    // (no back()) instead of popping past the media root.
    await waitFor(() => expect(routerStub.replace).toHaveBeenCalled());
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
