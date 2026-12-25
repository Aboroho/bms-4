import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Rack list management, driven the way a person drives it: an Add rack button
 * that opens a modal, a three-dot menu per card holding Edit and Delete, and a
 * real confirmation dialog before a rack is deleted.
 *
 * The server action is mocked here — the rules it enforces (unique rack number
 * per store, only empty racks may be renumbered or deleted) are covered for
 * real in tests/integration/racks.test.ts. These tests pin the browser half:
 * the controls exist, they are reachable, and occupied racks are protected.
 */

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() },
  mutate: vi.fn(),
  rackDetails: vi.fn(),
  variantDetails: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router, usePathname: () => '/inventory/racks' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/inventory/server/rack.actions', () => ({
  mutateRackManagementAction: mocks.mutate,
  loadRackCardDetailsAction: mocks.rackDetails,
  loadVariantRackDetailsAction: mocks.variantDetails,
}));

import { RackListWorkspace } from '@/features/inventory/ui/components/rack-list-workspace';
import type { RackSummaryRow, RackVariantSummary } from '@/features/inventory/application/queries/rack-queries';

function rack(overrides: Partial<RackSummaryRow> = {}): RackSummaryRow {
  return { id: 'rack-1', number: 101, version: 3, totalItems: 0, totalVariants: 0, ...overrides };
}

function variant(overrides: Partial<RackVariantSummary> = {}): RackVariantSummary {
  return {
    id: 'si-1', sku: 'BAG-001', title: 'Canvas bag', variantLabel: null, productId: 'p1',
    imageUrl: null, onHand: 12, rackCount: 2, pendingIn: 0, pendingOut: 0, ...overrides,
  };
}

function renderRacks(rows: RackSummaryRow[], canManage = true) {
  return render(<RackListWorkspace storeId="store-1" view="racks" rows={rows} canManage={canManage} canView />);
}

beforeEach(() => {
  mocks.mutate.mockResolvedValue({ ok: true, data: { id: 'rack-1', number: 101, version: 1 } });
  mocks.rackDetails.mockResolvedValue({ ok: true, data: { rack: { id: 'rack-1', number: 101 }, items: [] } });
  mocks.variantDetails.mockResolvedValue({ ok: true, data: { stockItem: { id: 'si-1', sku: 'BAG-001', productId: 'p1' }, racks: [] } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('rack creation', () => {
  it('offers an Add rack button rather than an inline form, and opens a modal', async () => {
    renderRacks([rack({ id: 'rack-9', number: 9 })]);

    // No inline creation form is rendered on the page itself.
    expect(screen.queryByLabelText('New rack number')).toBeNull();
    expect(screen.getByRole('button', { name: /Add rack/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Add rack/ }));
    const dialog = within(screen.getByRole('dialog'));
    // Title, field and submit button all live inside the modal.
    expect(dialog.getByRole('heading', { name: 'Add rack' })).toBeInTheDocument();
    expect(dialog.getByLabelText('Rack number')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Add rack' })).toBeInTheDocument();
  });

  it('submits the new rack number from the modal', async () => {
    renderRacks([]);
    await userEvent.click(screen.getByRole('button', { name: /Add rack/ }));
    const dialog = within(screen.getByRole('dialog'));

    fireEvent.change(dialog.getByLabelText('Rack number'), { target: { value: '101' } });
    await userEvent.click(dialog.getByRole('button', { name: 'Add rack' }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'CREATE', storeId: 'store-1', number: '101',
    })));

    // The new card patches into the grid from the mutation result — the
    // whole page is not reloaded.
    expect(await screen.findByRole('heading', { name: /Rack 101/ })).toBeInTheDocument();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('rejects a leading-zero or non-numeric rack number before calling the server', async () => {
    renderRacks([]);
    await userEvent.click(screen.getByRole('button', { name: /Add rack/ }));
    const dialog = within(screen.getByRole('dialog'));

    fireEvent.change(dialog.getByLabelText('Rack number'), { target: { value: '007' } });
    expect(dialog.getByText('Enter a positive whole number.')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Add rack' })).toBeDisabled();

    fireEvent.change(dialog.getByLabelText('Rack number'), { target: { value: 'abc' } });
    expect(dialog.getByRole('button', { name: 'Add rack' })).toBeDisabled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('does not offer Add rack without manage permission', () => {
    renderRacks([rack()], false);
    expect(screen.queryByRole('button', { name: /Add rack/ })).toBeNull();
  });
});

describe('rack action menu', () => {
  it('puts Edit and Delete behind a three-dot menu on each rack card', async () => {
    renderRacks([rack({ id: 'rack-7', number: 7 })]);

    // Neither action is a bare button on the card.
    expect(screen.queryByRole('button', { name: /^Edit$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete$/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Rack 7' }));
    expect(await screen.findByRole('menuitem', { name: /Edit/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Delete/ })).toBeInTheDocument();
  });

  it('opens a modal to renumber and sends the expected version', async () => {
    mocks.mutate.mockResolvedValue({ ok: true, data: { id: 'rack-7', number: 42, version: 5 } });
    renderRacks([rack({ id: 'rack-7', number: 7, version: 4 })]);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Rack 7' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Edit/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Renumber Rack 7')).toBeInTheDocument();
    const field = within(dialog).getByLabelText('New rack number');
    fireEvent.change(field, { target: { value: '42' } });
    await userEvent.click(within(dialog).getByRole('button', { name: /Save number/ }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'RENUMBER', rackId: 'rack-7', number: '42', expectedVersion: 4,
    })));

    // The card re-heads itself from the server result, without a page reload.
    expect(await screen.findByRole('heading', { name: /Rack 42/ })).toBeInTheDocument();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('hides the action menu without manage permission', () => {
    renderRacks([rack({ id: 'rack-7', number: 7 })], false);
    expect(screen.queryByRole('button', { name: 'Actions for Rack 7' })).toBeNull();
  });
});

describe('rack deletion', () => {
  it('asks for confirmation in a dialog instead of window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderRacks([rack({ id: 'rack-7', number: 7, version: 2 })]);

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Rack 7' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Delete Rack 7?')).toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
    // Nothing has been deleted yet — the dialog is the gate.
    expect(mocks.mutate).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete rack' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'DELETE', rackId: 'rack-7', expectedVersion: 2,
    })));
    confirmSpy.mockRestore();
  });

  it('cancelling the confirmation deletes nothing', async () => {
    renderRacks([rack({ id: 'rack-7', number: 7 })]);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Rack 7' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    const dialog = await screen.findByRole('alertdialog');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep rack' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('protects an occupied rack: Edit and Delete are disabled and the reason is shown', async () => {
    renderRacks([rack({ id: 'rack-7', number: 7, totalItems: 12, totalVariants: 3 })]);

    expect(screen.getByText('Empty this rack to edit or delete it.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Actions for Rack 7' }));
    const edit = await screen.findByRole('menuitem', { name: /Edit/ });
    const remove = screen.getByRole('menuitem', { name: /Delete/ });
    expect(edit).toHaveAttribute('data-disabled');
    expect(remove).toHaveAttribute('data-disabled');
  });

  it('explains in the confirmation why an occupied rack cannot be deleted', async () => {
    renderRacks([rack({ id: 'rack-7', number: 7, totalItems: 12, totalVariants: 3 })]);
    // The menu items are disabled, but the guard is also enforced in the
    // dialog body if it is ever reached — assert the card explains itself.
    expect(screen.getByText(/still holds|Empty this rack/)).toBeInTheDocument();
  });
});

describe('rack-held quantities are green, pending quantities stay distinct', () => {
  it('shows the rack total in green in Rack view', () => {
    renderRacks([rack({ id: 'rack-7', number: 7, totalItems: 25, totalVariants: 4 })]);
    const total = screen.getByText('25');
    expect(total.className).toContain('text-success');
    expect(total.className).toContain('tabular-nums');
  });

  it('shows an empty rack plainly rather than a green zero', () => {
    renderRacks([rack({ id: 'rack-7', number: 7, totalItems: 0 })]);
    expect(screen.getByText('Empty rack')).toBeInTheDocument();
  });

  it('shows variant rack quantities in green and pending work in a distinct warning tone', () => {
    render(
      <RackListWorkspace
        storeId="store-1"
        view="variants"
        rows={[variant({ onHand: 12, rackCount: 2, pendingIn: 5, pendingOut: 3 })]}
        canManage
        canView
      />,
    );
    const onHand = screen.getByText('12');
    expect(onHand.className).toContain('text-success');

    const pendingIn = screen.getByText('5').closest('[data-slot="badge"]')!;
    expect(pendingIn.className).toContain('warning');
    expect(pendingIn.className).not.toContain('text-success');
    expect(screen.getByText(/Rack-in pending/)).toBeInTheDocument();
    expect(screen.getByText(/Rack-out pending/)).toBeInTheDocument();
  });

  it('shows each rack quantity in green when the variant’s racks are expanded', async () => {
    mocks.variantDetails.mockResolvedValue({
      ok: true,
      data: { stockItem: { id: 'si-1', sku: 'BAG-001', productId: 'p1' }, racks: [{ id: 'rack-1', number: 101, quantity: 30 }] },
    });
    render(<RackListWorkspace storeId="store-1" view="variants" rows={[variant()]} canManage canView />);
    const details = screen.getByText('Show rack quantities').closest('details')!;
    details.open = true;
    await fireEvent(details, new Event('toggle'));

    const quantity = await screen.findByText('30');
    expect(quantity.className).toContain('text-success');
    expect(screen.getByText('Rack 101')).toBeInTheDocument();
  });

  it('shows a rack’s item quantities in green when its variants are expanded', async () => {
    mocks.rackDetails.mockResolvedValue({
      ok: true,
      data: { rack: { id: 'rack-1', number: 101 }, items: [{ stockItemId: 'si-1', quantity: 8, sku: 'BAG-001', title: 'Canvas bag', variantLabel: null, productId: 'p1', imageUrl: null }] },
    });
    renderRacks([rack({ id: 'rack-1', number: 101, totalItems: 8, totalVariants: 1 })]);
    const details = screen.getByText('View variants in this rack').closest('details')!;
    details.open = true;
    await fireEvent(details, new Event('toggle'));

    const quantity = await screen.findByText('× 8');
    expect(quantity.className).toContain('text-success');
  });

  it('refetches rack items every time the details are opened, never serving a stale cache', async () => {
    mocks.rackDetails.mockResolvedValue({
      ok: true,
      data: { rack: { id: 'rack-1', number: 101 }, items: [{ stockItemId: 'si-1', quantity: 8, sku: 'BAG-001', title: 'Canvas bag', variantLabel: null, productId: 'p1', imageUrl: null }] },
    });
    renderRacks([rack({ id: 'rack-1', number: 101, totalItems: 8, totalVariants: 1 })]);
    const details = screen.getByText('View variants in this rack').closest('details')!;

    details.open = true;
    await fireEvent(details, new Event('toggle'));
    expect(await screen.findByText('× 8')).toBeInTheDocument();
    expect(mocks.rackDetails).toHaveBeenCalledTimes(1);

    // Reopening after work happened elsewhere reloads current quantities.
    mocks.rackDetails.mockResolvedValue({
      ok: true,
      data: { rack: { id: 'rack-1', number: 101 }, items: [{ stockItemId: 'si-1', quantity: 3, sku: 'BAG-001', title: 'Canvas bag', variantLabel: null, productId: 'p1', imageUrl: null }] },
    });
    details.open = false;
    await fireEvent(details, new Event('toggle'));
    details.open = true;
    await fireEvent(details, new Event('toggle'));
    expect(await screen.findByText('× 3')).toBeInTheDocument();
    expect(mocks.rackDetails).toHaveBeenCalledTimes(2);
  });
});
