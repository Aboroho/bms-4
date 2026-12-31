import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CourierLabelPanel } from '@/features/pos/ui/components/printing/courier-label-panel';
import { parsePrintDocumentSettings } from '@/features/pos/shared';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import type { MediaAssetDto } from '@/features/media/application/context';

/*
 * The courier-label brand image is picked through the shared ImagePicker,
 * which is backed by the central media library: browse/select an existing
 * file or upload a new one into the library, then save the canonical URL
 * into the existing `logoUrl` setting. There is no paste-a-URL bypass —
 * external images enter through the picker's import action.
 */
const settings = (patch: Record<string, unknown> = {}) =>
  parsePrintDocumentSettings('courier-label', patch) as CourierLabelSettings;

const mediaActions = vi.hoisted(() => ({
  getMediaCapabilitiesAction: vi.fn(),
  importMediaFromUrlAction: vi.fn(),
  listMediaFolderAction: vi.fn(),
}));
vi.mock('@/features/media/server/actions', () => mediaActions);
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const stamp = '2026-01-01T00:00:00.000Z';
const dto = (filename: string): MediaAssetDto => ({
  id: `id-${filename}`, folderId: null, filename, originalFilename: filename,
  storageKey: filename, extension: 'png', mimeType: 'image/png', sizeBytes: 1024,
  altText: null, url: `/media/${filename}`, referenceCount: 0,
  visibility: 'PRIVATE' as const,
  publicUrl: null, deletedAt: null,
  createdAt: stamp, updatedAt: stamp,
});

function Harness({ initial, onChange }: { initial: CourierLabelSettings; onChange: (patch: Partial<CourierLabelSettings>) => void }) {
  const [current, setCurrent] = React.useState(initial);
  return (
    <CourierLabelPanel
      settings={current}
      onChange={(patch) => {
        setCurrent((previous) => ({ ...previous, ...patch }));
        onChange(patch);
      }}
    />
  );
}

async function openBrandGroup(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Brand and order number/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }) as MediaQueryList);
  mediaActions.getMediaCapabilitiesAction.mockResolvedValue({
    ok: true,
    data: { canWrite: true, maxFilesPerUpload: 20, maxFileSizeBytes: 10_000_000, allowedExtensions: ['png', 'jpg'] },
  });
  mediaActions.listMediaFolderAction.mockResolvedValue({
    ok: true,
    data: {
      mode: 'folder', folder: null,
      breadcrumbs: [{ id: null, name: 'All files' }],
      folders: [], assets: [dto('brand.png'), dto('brand-uploaded.png')],
    },
  });
  // Picker uploads go through the shared upload queue (real XHR): stub the
  // transport so a queued file "completes" as brand-uploaded.png.
  class FakeUploadXHR {
    open = vi.fn();
    upload = { onprogress: null as ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    onloadend: (() => void) | null = null;
    status = 0;
    responseText = '';
    send = vi.fn(() => {
      this.status = 200;
      this.responseText = JSON.stringify({
        results: [{ filename: 'brand.jpg', ok: true, asset: dto('brand-uploaded.png') }],
      });
      this.onload?.();
      this.onloadend?.();
    });
    abort = vi.fn(() => this.onabort?.());
  }
  vi.stubGlobal('XMLHttpRequest', FakeUploadXHR);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('courier label brand image picker', () => {
  it('selects a library image, previews it and saves it into logoUrl', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings()} onChange={onChange} />);
    await openBrandGroup(user);

    await user.click(screen.getByRole('button', { name: /choose brand logo from media library/i }));
    await user.click(await screen.findByRole('option', { name: /brand\.png/ }));
    await user.click(screen.getByRole('button', { name: 'Use image' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: '/media/brand.png' }));
    // The picker now shows the saved image as its thumbnail preview.
    expect(await screen.findByAltText(/selected brand logo/i)).toBeInTheDocument();
  });

  it('uploads a file into the library through the picker and saves the canonical URL', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings()} onChange={onChange} />);
    await openBrandGroup(user);

    await user.click(screen.getByRole('button', { name: /choose brand logo from media library/i }));
    const fileInput = await screen.findByRole('option', { name: /brand\.png/ }).then(() =>
      document.querySelector<HTMLInputElement>('input[type="file"]')!);
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'brand.jpg', { type: 'image/jpeg' });
    await user.upload(fileInput, file);
    // The queued upload completes (stubbed XHR) and the gallery gains the
    // uploaded asset row, from which the canonical URL is selected.
    await user.click(await screen.findByRole('option', { name: /brand-uploaded\.png/ }));
    await user.click(screen.getByRole('button', { name: 'Use image' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: '/media/brand-uploaded.png' }));
  });

  it('removes the saved brand image back to an empty logoUrl', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={settings({ showLogo: true, logoUrl: 'https://example.test/brand.png' })} onChange={onChange} />);
    await openBrandGroup(user);

    expect(screen.getByAltText(/selected brand logo/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /remove brand logo image/i }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ logoUrl: '' }));
  });

  it('preserves the physical brand image controls beside the picker', async () => {
    const user = userEvent.setup();
    render(<Harness initial={settings({ logoWidthMm: 30, logoHeightMm: 12 })} onChange={vi.fn()} />);
    await openBrandGroup(user);
    expect(screen.getByLabelText('Brand image width', { exact: true })).toHaveValue(30);
    expect(screen.getByLabelText('Brand image height', { exact: true })).toHaveValue(12);
    expect(screen.getByLabelText('Brand image grayscale', { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('Brand image', { exact: true })).toBeInTheDocument();
  });
});
