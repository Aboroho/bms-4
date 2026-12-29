import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import { PriceTagSettingsWorkspace } from '@/features/pos/ui/components/printing/price-tag-settings-workspace';

const savePrintSettingsAction = vi.fn<(input: unknown) => Promise<{ ok: true; data: { settings: Record<string, never> } }>>(async () => ({ ok: true, data: { settings: {} } }));
vi.mock('@/features/pos/server/actions', () => ({
  savePrintSettingsAction: (input: unknown) => savePrintSettingsAction(input as never),
  resetPrintSettingsAction: vi.fn(async () => ({ ok: true, data: { settings: {} } })),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/catalogue/price-tags/setting' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/pos/ui/components/printing/print-document', () => ({ printDocument: vi.fn(async () => {}) }));

const settings = DEFAULT_PRINTING_SETTINGS.priceTag;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('price tag settings workspace', () => {
  it('reuses the shared price-tag configuration panel with a live preview', () => {
    render(<PriceTagSettingsWorkspace initialSettings={settings} canManage />);
    expect(screen.getByTestId('price-tag-settings-workspace')).toBeInTheDocument();
    // The same controls as the unified printing workspace's price-tag document.
    expect(screen.getByLabelText(/Label width/i)).toBeInTheDocument();
    expect(screen.getByTestId('preview-price-tag')).toBeInTheDocument();
  });

  it('saves through the shared print-settings action for the price-tag document only', async () => {
    const user = userEvent.setup();
    render(<PriceTagSettingsWorkspace initialSettings={settings} canManage />);
    const width = screen.getByLabelText(/Label width/i);
    await user.clear(width);
    await user.type(width, '60');
    const save = screen.getByTestId('save-price-tag-settings');
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(savePrintSettingsAction).toHaveBeenCalledTimes(1));
    expect(savePrintSettingsAction).toHaveBeenCalledWith(
      expect.objectContaining({ document: 'price-tag', settings: expect.objectContaining({ labelWidthMm: 60 }) }),
    );
  });

  it('hides every save/reset control and locks the panel without printing.settings.manage', () => {
    render(<PriceTagSettingsWorkspace initialSettings={settings} canManage={false} />);
    expect(screen.queryByTestId('save-price-tag-settings')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reset to defaults/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Discard changes/ })).not.toBeInTheDocument();
    expect(screen.getByText(/You can view this configuration/)).toBeInTheDocument();
    // The configuration itself is visible but disabled — a read-only view.
    const fieldset = screen.getByRole('group', { name: /read-only/i });
    expect(fieldset).toBeDisabled();
    // Test printing is not a settings mutation; it stays available.
    expect(screen.getByRole('button', { name: /Print test page/ })).toBeInTheDocument();
  });
});
