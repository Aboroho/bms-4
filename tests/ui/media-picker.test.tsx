import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { MediaPickerDialog } from '@/features/media/ui/components/media-picker-dialog';
import type { MediaAssetDto } from '@/features/media/application/context';

const actions = vi.hoisted(() => ({
  getMediaCapabilitiesAction: vi.fn(),
  importMediaFromUrlAction: vi.fn(),
  listMediaFolderAction: vi.fn(),
}));

vi.mock('@/features/media/server/actions', () => actions);

vi.mock('@/features/media/ui/components/media-upload', () => ({
  uploadMediaFiles: vi.fn(async () => []),
  uploadImagesToMedia: vi.fn(async () => []),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const stamp = '2026-01-01T00:00:00.000Z';
const asset = (id: string, filename: string): MediaAssetDto => ({
  id, folderId: null, filename, originalFilename: filename,
  storageKey: filename, extension: 'png', mimeType: 'image/png',
  sizeBytes: 1024, altText: null, url: `/media/${filename}`,
  referenceCount: 0,
  visibility: 'PRIVATE' as const,
  publicUrl: null, deletedAt: null, createdAt: stamp, updatedAt: stamp,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }) as MediaQueryList);
  actions.listMediaFolderAction.mockResolvedValue({
    ok: true,
    data: {
      mode: 'folder', folder: null,
      breadcrumbs: [{ id: null, name: 'All files' }],
      folders: [], assets: [asset('a1', 'one.png'), asset('a2', 'two.png')],
    },
  });
  actions.getMediaCapabilitiesAction.mockResolvedValue({
    ok: true,
    data: { canWrite: false, maxFilesPerUpload: 20, maxFileSizeBytes: 10_000_000, allowedExtensions: ['png'] },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MediaPickerDialog', () => {
  it('returns the canonical library URL for a single-select choice', async () => {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    render(<MediaPickerDialog open multiple={false} onOpenChange={onOpenChange} onSelect={onSelect} />);
    fireEvent.click(await screen.findByRole('option', { name: /one\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use image' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(['/media/one.png']));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('supports multi-select for galleries', async () => {
    const onSelect = vi.fn();
    render(<MediaPickerDialog open multiple onOpenChange={vi.fn()} onSelect={onSelect} />);
    fireEvent.click(await screen.findByRole('option', { name: /one\.png/ }));
    fireEvent.click(screen.getByRole('option', { name: /two\.png/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use 2 files' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(['/media/one.png', '/media/two.png']));
  });

  it('keeps the confirm action disabled until something is selected', async () => {
    render(<MediaPickerDialog open multiple={false} onOpenChange={vi.fn()} onSelect={vi.fn()} />);
    await screen.findByRole('option', { name: /one\.png/ });
    expect(screen.getByRole('button', { name: 'Use image' })).toBeDisabled();
  });

  it('navigates into folders and stays there (no snap-back to root)', async () => {
    const folder = {
      id: 'f1', name: 'Shoes', parentId: null, path: 'Shoes', deletedAt: null,
      createdAt: stamp, updatedAt: stamp,
    };
    actions.listMediaFolderAction.mockImplementation(async (input: { folderId?: string | null }) => {
      if (input.folderId === 'f1') {
        return {
          ok: true,
          data: {
            mode: 'folder', folder,
            breadcrumbs: [{ id: null, name: 'All files' }, { id: 'f1', name: 'Shoes' }],
            folders: [], assets: [asset('a9', 'inside.png')],
          },
        };
      }
      return {
        ok: true,
        data: {
          mode: 'folder', folder: null,
          breadcrumbs: [{ id: null, name: 'All files' }],
          folders: [folder], assets: [asset('a1', 'one.png')],
        },
      };
    });
    const onSelect = vi.fn();
    render(<MediaPickerDialog open multiple={false} onOpenChange={vi.fn()} onSelect={onSelect} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Shoes' }));
    fireEvent.click(await screen.findByRole('option', { name: /inside\.png/ }));
    // Still inside the folder after selecting (breadcrumb keeps it).
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent('Shoes');
    fireEvent.click(screen.getByRole('button', { name: 'Use image' }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(['/media/inside.png']));
    expect(actions.listMediaFolderAction).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'f1' }));
  });

  it('hides upload controls when the user cannot write to the library', async () => {
    render(<MediaPickerDialog open multiple={false} onOpenChange={vi.fn()} onSelect={vi.fn()} />);
    await screen.findByRole('option', { name: /one\.png/ });
    await waitFor(() => expect(actions.getMediaCapabilitiesAction).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Upload/ })).not.toBeInTheDocument();
  });
});
