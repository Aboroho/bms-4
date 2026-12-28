import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { GeneralSettingsForm } from '@/features/settings/ui/components/general-settings-form';
import type { SettingsMap } from '@/lib/settings';

const actions = vi.hoisted(() => ({ saveGeneralSettingsAction: vi.fn() }));

vi.mock('@/features/settings/server/actions', () => ({
  saveGeneralSettingsAction: actions.saveGeneralSettingsAction,
}));

const mediaActions = vi.hoisted(() => ({
  getMediaCapabilitiesAction: vi.fn(),
  importMediaFromUrlAction: vi.fn(),
  listMediaFolderAction: vi.fn(),
}));

vi.mock('@/features/media/server/actions', () => mediaActions);

vi.mock('@/features/media/ui/components/media-upload', () => ({
  uploadMediaFiles: vi.fn(async () => []),
  uploadImagesToMedia: vi.fn(async () => []),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/settings/general',
}));

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
      ReactModule.createElement('a', { ...props, href }, children),
  };
});

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const settings = (): SettingsMap => ({
  general: {
    businessName: 'Tasnim Traders',
    address: 'Bogura',
    phone: '',
    email: '',
    logoUrl: '',
    dashboardIconUrl: '',
    dashboardSubtitle: '',
    dateFormat: 'DD MMM YYYY',
    timeFormat: '12h',
    numberFormat: 'en-IN',
  },
  inventory: { lowStockThreshold: 5, adjustmentReasons: [] },
  finance: { orderAttentionHours: 24, refundMethods: [], refundReasons: [], defaultDeliveryCharge: '0.00' },
  media: {
    provider: 'LOCAL', baseMediaUrl: '', localRoot: '', s3Endpoint: '', s3Region: 'auto', s3Bucket: '', s3PathStyle: false,
    maxFileSizeBytes: 10485760, maxFilesPerUpload: 20, allowedMimeTypes: [], allowedExtensions: [],
    recycleBinRetentionDays: 30, autoPurgeRecycleBin: false,
  },
});

beforeEach(() => {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }) as MediaQueryList);
  mediaActions.getMediaCapabilitiesAction.mockResolvedValue({
    ok: true,
    data: { canWrite: false, maxFilesPerUpload: 20, maxFileSizeBytes: 10_000_000, allowedExtensions: ['png'] },
  });
  mediaActions.listMediaFolderAction.mockResolvedValue({
    ok: true,
    data: {
      mode: 'folder', folder: null,
      breadcrumbs: [{ id: null, name: 'All files' }],
      folders: [],
      assets: [{
        id: 'a1', folderId: null, filename: 'new-logo.png', originalFilename: 'new-logo.png',
        storageKey: 'new-logo.png', extension: 'png', mimeType: 'image/png', sizeBytes: 1024,
        altText: null, url: '/media/new-logo.png', referenceCount: 0, deletedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    },
  });
  actions.saveGeneralSettingsAction.mockReset();
  actions.saveGeneralSettingsAction.mockResolvedValue({ ok: true });
});
afterEach(() => cleanup());

describe('General settings branding', () => {
  it('explains the business name purpose and renders the live dashboard preview', () => {
    render(<GeneralSettingsForm settings={settings()} canManage />);
    // Purpose is explicit next to the field.
    expect(screen.getByText(/used in browser page titles/)).toBeTruthy();
    // Preview surfaces show the configured identity.
    expect(screen.getAllByText('Tasnim Traders').length).toBeGreaterThan(1);
    expect(screen.getByText(/Browser title:/)).toBeTruthy();
    expect(screen.getByText(/Overview · Tasnim Traders/)).toBeTruthy();
    expect(screen.getByText('Expanded sidebar')).toBeTruthy();
    expect(screen.getByText('Collapsed sidebar')).toBeTruthy();
    expect(screen.getByText('Mobile header')).toBeTruthy();
  });

  it('offers logo, compact icon and subtitle controls', () => {
    render(<GeneralSettingsForm settings={settings()} canManage />);
    expect(screen.getByRole('button', { name: 'Choose business logo from media library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose compact icon from media library' })).toBeTruthy();
    expect(screen.getByLabelText('Dashboard subtitle (optional)')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Shoes & Bags');
  });

  it('updates the preview live while the business name changes', async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm settings={settings()} canManage />);
    const input = screen.getByLabelText('Business name');
    await user.clear(input);
    await user.type(input, 'Rahima Store');
    await waitFor(() => expect(screen.getByText(/Overview · Rahima Store/)).toBeTruthy());
  });

  it('saves logo, icon and subtitle values through the settings action', async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm settings={settings()} canManage />);

    await user.type(screen.getByLabelText('Dashboard subtitle (optional)'), 'Wholesale');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(actions.saveGeneralSettingsAction).toHaveBeenCalled());
    expect(actions.saveGeneralSettingsAction.mock.calls[0][0]).toMatchObject({
      businessName: 'Tasnim Traders',
      logoUrl: '',
      dashboardIconUrl: '',
      dashboardSubtitle: 'Wholesale',
    });
  });

  it('applies a library image chosen through the shared media picker', async () => {
    const user = userEvent.setup();
    render(<GeneralSettingsForm settings={settings()} canManage />);

    await user.click(screen.getByRole('button', { name: 'Choose business logo from media library' }));
    await user.click(await screen.findByRole('option', { name: /new-logo\.png/ }));
    await user.click(screen.getByRole('button', { name: 'Use image' }));

    expect(await screen.findByAltText('Selected business logo')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(actions.saveGeneralSettingsAction).toHaveBeenCalled());
    expect(actions.saveGeneralSettingsAction.mock.calls[0][0]).toMatchObject({
      logoUrl: '/media/new-logo.png',
    });
  });
});

describe('General settings view-only mode', () => {
  it('keeps settings visible but disables every branding edit and hides save', () => {
    render(<GeneralSettingsForm settings={settings()} canManage={false} />);
    expect((screen.getByLabelText('Business name') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Dashboard subtitle (optional)') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Choose business logo from media library' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Choose compact icon from media library' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
    expect(screen.getByText(/can view these settings but not change them/)).toBeTruthy();
    // The preview still renders for viewers.
    expect(screen.getByText('Expanded sidebar')).toBeTruthy();
  });
});
