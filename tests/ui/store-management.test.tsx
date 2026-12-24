import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/*
 * Store management UI: the lifecycle-driven row actions and the typed-confirm
 * permanent deletion dialog. Action visibility mirrors the lifecycle state;
 * the server actions themselves are mocked — they re-check everything.
 */

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), refresh: vi.fn() },
  setActive: vi.fn(),
  softDelete: vi.fn(),
  restore: vi.fn(),
  preview: vi.fn(),
  permanentDelete: vi.fn(),
  createStore: vi.fn(),
  updateStore: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/features/admin/server/actions', () => ({
  createStoreAction: mocks.createStore,
  updateStoreAction: mocks.updateStore,
  setStoreActiveAction: mocks.setActive,
  softDeleteStoreAction: mocks.softDelete,
  restoreStoreAction: mocks.restore,
  getStorePurgePreviewAction: mocks.preview,
  permanentlyDeleteStoreAction: mocks.permanentDelete,
}));

import { StoreRowActions, type ManagedStoreRowView } from '@/features/admin/ui/components/store-row-actions';
import { StorePermanentDeleteDialog } from '@/features/admin/ui/components/store-permanent-delete-dialog';

const base: ManagedStoreRowView = {
  id: 'store-1',
  name: 'Branch 2',
  code: 'BR-02',
  type: 'STORE',
  address: '1 Test Road',
  phone: '01712345678',
  defaultDeliveryCharge: '60.00',
  isActive: true,
  state: 'ACTIVE',
  deletedByName: null,
  userAssignmentCount: 2,
};

const activeStore: ManagedStoreRowView = { ...base };
const inactiveStore: ManagedStoreRowView = { ...base, id: 'store-2', name: 'Old outlet', code: 'OLD-1', isActive: false, state: 'INACTIVE' };
const deletedStore: ManagedStoreRowView = { ...base, id: 'store-3', name: 'Closed outlet', code: 'CLS-9', isActive: false, state: 'DELETED', deletedByName: 'Admin' };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: `More actions for ${name}` }));
}

describe('StoreRowActions lifecycle visibility', () => {
  it('shows Edit and Deactivate for an active store — never deletion', async () => {
    const user = userEvent.setup();
    render(<StoreRowActions store={activeStore} />);
    expect(screen.getByRole('button', { name: /edit/i })).toBeTruthy();
    await openMenu(user, 'Branch 2');
    expect(await screen.findByRole('menuitem', { name: /deactivate/i })).toBeTruthy();
    screen.queryByRole('menuitem', { name: /move to deleted/i }) === null || (() => { throw new Error('soft delete must not be offered for an active store'); })();
    expect(screen.queryByRole('menuitem', { name: /delete permanently/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /restore/i })).toBeNull();
  });

  it('shows Edit, Activate and Move to Deleted for an inactive store', async () => {
    const user = userEvent.setup();
    render(<StoreRowActions store={inactiveStore} />);
    expect(screen.getByRole('button', { name: /edit/i })).toBeTruthy();
    await openMenu(user, 'Old outlet');
    expect(await screen.findByRole('menuitem', { name: /activate/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /move to deleted/i })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /deactivate/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /delete permanently/i })).toBeNull();
  });

  it('shows only Restore and Delete permanently for a deleted store — no edit, no activate', async () => {
    const user = userEvent.setup();
    render(<StoreRowActions store={deletedStore} />);
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
    await openMenu(user, 'Closed outlet');
    expect(await screen.findByRole('menuitem', { name: /restore to inactive/i })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /delete permanently/i })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /activate/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /deactivate/i })).toBeNull();
  });

  it('runs the soft deletion through a confirmation that explains the preservation', async () => {
    mocks.softDelete.mockResolvedValue({ ok: true, data: { id: 'store-2' } });
    const user = userEvent.setup();
    render(<StoreRowActions store={inactiveStore} />);
    await openMenu(user, 'Old outlet');
    await user.click(await screen.findByRole('menuitem', { name: /move to deleted/i }));
    expect(await screen.findByText(/soft deletion/i)).toBeTruthy();
    expect(screen.getByText(/2 user assignment\(s\) are kept/i)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^move to deleted$/i }));
    await waitFor(() => expect(mocks.softDelete).toHaveBeenCalledWith({ storeId: 'store-2' }));
    expect(mocks.toast.success).toHaveBeenCalled();
    expect(mocks.router.refresh).toHaveBeenCalled();
  });

  it('surfaces the server error when a transition is refused', async () => {
    mocks.setActive.mockResolvedValue({ ok: false, error: 'A deleted store cannot be activated. Restore it first.' });
    const user = userEvent.setup();
    render(<StoreRowActions store={inactiveStore} />);
    await openMenu(user, 'Old outlet');
    await user.click(await screen.findByRole('menuitem', { name: /activate/i }));
    await user.click(screen.getByRole('button', { name: /^activate$/i }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('A deleted store cannot be activated. Restore it first.'));
  });
});

describe('StorePermanentDeleteDialog', () => {
  const preview = {
    store: { id: 'store-3', name: 'Closed outlet', code: 'CLS-9', deletedAt: new Date().toISOString(), deletedByName: 'Admin' },
    counts: {
      orders: 4, purchases: 1, transfers: 0, adjustments: 0, expenses: 0, paymentBatches: 0, accountingBatches: 0,
      stockBalances: 2, stockMovements: 9, racks: 0, notifications: 1, courierRecords: 0,
      communicationAccounts: 0, userAssignments: 2, activityEntries: 5,
    },
    blockers: [] as Array<{ kind: string; count: number; message: string }>,
    canPurge: true,
  };

  it('shows the store identity and the purge preview, and gates the button on the typed name or code', async () => {
    mocks.preview.mockResolvedValue({ ok: true, data: preview });
    mocks.permanentDelete.mockResolvedValue({ ok: true, data: { id: 'store-3', purged: preview.counts } });
    const user = userEvent.setup();
    render(<StorePermanentDeleteDialog store={deletedStore} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/permanently delete Closed outlet\?/i)).toBeTruthy();
    expect(await screen.findByText('4')).toBeTruthy();
    expect(screen.getByText(/orders \(with lines, payments and history\)/i)).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();
    expect(screen.getByText(/inventory ledger entries/i)).toBeTruthy();
    expect(screen.getByText(/products, stock items, customers, suppliers, users, roles and storefronts/i)).toBeTruthy();

    const confirmButton = screen.getByRole('button', { name: /delete forever/i });
    expect((confirmButton as HTMLButtonElement).disabled).toBe(true);

    const input = screen.getByLabelText(/to confirm/i);
    await user.type(input, 'wrong name');
    expect((confirmButton as HTMLButtonElement).disabled).toBe(true);

    await user.clear(input);
    await user.type(input, 'CLS-9');
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false);
    await user.click(confirmButton);
    await waitFor(() => expect(mocks.permanentDelete).toHaveBeenCalledWith({ storeId: 'store-3', confirmText: 'CLS-9' }));
  });

  it('accepts the store name as the confirmation too', async () => {
    mocks.preview.mockResolvedValue({ ok: true, data: preview });
    const user = userEvent.setup();
    render(<StorePermanentDeleteDialog store={deletedStore} open onOpenChange={vi.fn()} />);
    await screen.findByText(/orders \(with lines, payments and history\)/i);
    const input = screen.getByLabelText(/to confirm/i);
    await user.type(input, 'closed outlet');
    expect((screen.getByRole('button', { name: /delete forever/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('blocks deletion and explains the blockers when cross-store data would be corrupted', async () => {
    mocks.preview.mockResolvedValue({
      ok: true,
      data: {
        ...preview,
        canPurge: false,
        blockers: [{ kind: 'POSTED_CROSS_STORE_TRANSFERS', count: 1, message: '1 posted stock transfer(s) connect this store to another store (TRF-000001). Reverse them first.' }],
      },
    });
    const user = userEvent.setup();
    render(<StorePermanentDeleteDialog store={deletedStore} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/deletion is blocked/i)).toBeTruthy();
    expect(screen.getByText(/TRF-000001/)).toBeTruthy();
    const input = screen.getByLabelText(/to confirm/i);
    expect((input as HTMLInputElement).disabled).toBe(true);
    await user.type(input, 'CLS-9');
    expect((screen.getByRole('button', { name: /delete forever/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.permanentDelete).not.toHaveBeenCalled();
  });
});
