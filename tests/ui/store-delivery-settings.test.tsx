import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const {
  refresh,
  toastSuccess,
  toastError,
  saveDefault,
  createGroup,
  updateGroup,
  deleteGroup,
  moveGroup,
  previewRates,
} = vi.hoisted(() => ({
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  saveDefault: vi.fn(),
  createGroup: vi.fn(),
  updateGroup: vi.fn(),
  deleteGroup: vi.fn(),
  moveGroup: vi.fn(),
  previewRates: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn(), back: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: toastSuccess, error: toastError, warning: vi.fn() }) }));
vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
      ReactModule.createElement('a', { ...props, href }, children),
  };
});
vi.mock('@/features/store-delivery/server/actions', () => ({
  saveStoreDeliveryDefaultAction: (...args: unknown[]) => saveDefault(...args),
  createStoreDeliveryGroupAction: (...args: unknown[]) => createGroup(...args),
  updateStoreDeliveryGroupAction: (...args: unknown[]) => updateGroup(...args),
  deleteStoreDeliveryGroupAction: (...args: unknown[]) => deleteGroup(...args),
  moveStoreDeliveryGroupAction: (...args: unknown[]) => moveGroup(...args),
  previewStoreDeliveryRatesAction: (...args: unknown[]) => previewRates(...args),
}));

import { StoreDeliveryEditor, type StoreDeliveryEditorView } from '@/features/store-delivery/ui/components/store-delivery-editor';

const settings: StoreDeliveryEditorView = {
  storeId: 'store-1',
  storeName: 'Main Showroom',
  storeCode: 'MAIN',
  storeType: 'STORE',
  isActive: true,
  defaultDeliveryCharge: '60.00',
  groups: [
    { id: 'g-low', name: 'Outer districts', priority: 50, deliveryCharge: '90.00', districts: ['Narayanganj'], districtCount: 1 },
    { id: 'g-high', name: 'Dhaka metro', priority: 100, deliveryCharge: '40.00', districts: ['Dhaka', 'Gazipur'], districtCount: 2 },
  ],
  ecommerceSites: [{ id: 'site-1', name: 'Web shop', slug: 'web-shop' }],
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  refresh.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  saveDefault.mockReset().mockResolvedValue({ ok: true, data: { storeId: 'store-1', changed: true } });
  createGroup.mockReset().mockResolvedValue({ ok: true, data: { storeId: 'store-1', groupId: 'g-new' } });
  updateGroup.mockReset().mockResolvedValue({ ok: true, data: { storeId: 'store-1', groupId: 'g-high' } });
  deleteGroup.mockReset().mockResolvedValue({ ok: true, data: { storeId: 'store-1', deleted: 'Outer districts', districts: ['Narayanganj'] } });
  moveGroup.mockReset().mockResolvedValue({ ok: true, data: { storeId: 'store-1', moved: true } });
  previewRates.mockReset().mockResolvedValue({
    ok: true,
    data: {
      storeId: 'store-1',
      defaultDeliveryCharge: '60.00',
      rates: [
        { district: 'Dhaka', deliveryCharge: '40.00', source: 'GROUP', groupName: 'Dhaka metro', groupPriority: 100 },
        { district: 'Rangpur', deliveryCharge: '60.00', source: 'DEFAULT', groupName: null, groupPriority: null },
      ],
    },
  });
});

describe('store delivery settings', () => {
  it('lists groups by priority and reveals districts on demand', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText('Dhaka metro')).toBeInTheDocument();
    expect(within(items[1]!).getByText('Outer districts')).toBeInTheDocument();
    expect(screen.queryByText('Dhaka, Gazipur')).not.toBeInTheDocument();

    const [toggle] = screen.getAllByRole('button', { name: /show districts/i });
    await user.click(toggle!);
    expect(screen.getByText(/Dhaka, Gazipur/)).toBeInTheDocument();
  });

  it('saves the store default charge through the server action', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    const input = screen.getByLabelText(/default charge/i);
    await user.clear(input);
    await user.type(input, '75.50');
    await user.click(screen.getByRole('button', { name: /save default/i }));

    await waitFor(() => expect(saveDefault).toHaveBeenCalledWith({ storeId: 'store-1', defaultDeliveryCharge: '75.50' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(toastSuccess).toHaveBeenCalledWith('Default delivery charge saved.');
  });

  it('reports a field error from the server instead of a generic toast', async () => {
    saveDefault.mockResolvedValue({ ok: false, error: 'Please fix the highlighted fields.', fieldErrors: { defaultDeliveryCharge: ['Enter a delivery charge.'] } });
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    await user.click(screen.getByRole('button', { name: /save default/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Enter a delivery charge.'));
    expect(await screen.findByText('Enter a delivery charge.')).toBeInTheDocument();
  });

  it('creates a district group with the chosen districts', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    await user.click(screen.getByRole('button', { name: /add group/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/group name/i), 'Northern belt');
    await user.type(within(dialog).getByLabelText(/charge \(bdt\)/i), '85.00');
    await user.type(within(dialog).getByLabelText(/search districts/i), 'rangpur');
    await user.click(within(dialog).getByRole('checkbox', { name: /^rangpur$/i }));
    await user.click(within(dialog).getByRole('button', { name: /save group/i }));

    await waitFor(() => expect(createGroup).toHaveBeenCalledTimes(1));
    expect(createGroup.mock.calls[0]?.[0]).toMatchObject({
      storeId: 'store-1',
      name: 'Northern belt',
      deliveryCharge: '85.00',
      districts: ['Rangpur'],
    });
    // The action's schema coerces the priority; the form submits what was typed.
    expect(String(createGroup.mock.calls[0]?.[0].priority)).toBe('110');
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('reorders with labelled buttons, not drag gestures', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    const raise = screen.getByRole('button', { name: /raise priority of outer districts/i });
    const lower = screen.getByRole('button', { name: /lower priority of dhaka metro/i });
    // The top group cannot go higher, the bottom one cannot go lower.
    expect(screen.getByRole('button', { name: /raise priority of dhaka metro/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /lower priority of outer districts/i })).toBeDisabled();
    expect(raise).toBeEnabled();
    expect(lower).toBeEnabled();

    await user.click(raise);
    await waitFor(() => expect(moveGroup).toHaveBeenCalledWith({ groupId: 'g-low', direction: 'up' }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Priority updated.'));
  });

  it('edits an existing group and deletes one only after confirmation', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    await user.click(screen.getAllByRole('button', { name: /^edit$/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText(/group name/i);
    expect(name).toHaveValue('Dhaka metro');
    await user.clear(name);
    await user.type(name, 'Metro core');
    await user.click(within(dialog).getByRole('button', { name: /save group/i }));
    await waitFor(() => expect(updateGroup).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g-high', name: 'Metro core' })));

    await user.click(screen.getAllByRole('button', { name: /^delete$/i })[0]!);
    expect(deleteGroup).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: /delete group/i }));
    await waitFor(() => expect(deleteGroup).toHaveBeenCalledWith({ groupId: 'g-high' }));
  });

  it('previews every district rate from the saved configuration', async () => {
    const user = userEvent.setup();
    render(<StoreDeliveryEditor settings={settings} />);

    await user.click(screen.getByRole('button', { name: /preview rates/i }));
    await waitFor(() => expect(previewRates).toHaveBeenCalledWith({ storeId: 'store-1' }));
    expect(await screen.findByText('Rangpur')).toBeInTheDocument();
    expect(screen.getByText('Default charge')).toBeInTheDocument();
    expect(screen.getByText('Dhaka metro (priority 100)')).toBeInTheDocument();
  });
});
