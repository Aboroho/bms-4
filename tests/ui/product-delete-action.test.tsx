import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The Delete control and its confirmation dialog, driven the way a person
 * drives them: open it, read what will be destroyed, type the SKU, confirm.
 *
 * The server action is mocked — this file tests the browser half, that the
 * control is only offered when it should be and that confirmation is required.
 * The real authorization and association checks are covered by
 * tests/integration/product-deletion.test.ts.
 */

const deleteProductAction = vi.fn();
const push = vi.fn();
const refresh = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }), usePathname: () => '/products/p1' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  deleteProductAction: (...args: unknown[]) => deleteProductAction(...args),
  archiveProductAction: vi.fn(),
  restoreProductAction: vi.fn(),
  getProductDuplicationSourceAction: vi.fn(),
  activateProductAction: vi.fn(),
  deactivateProductAction: vi.fn(),
  getProductCartOptionsAction: vi.fn(),
}));

import { ProductDeleteAction, ProductDeletionBlockedNote } from '@/features/catalogue/ui/components/product-delete-action';
import type { ProductDeletionBlocker } from '@/features/catalogue/domain/product-deletion';

const blockers: ProductDeletionBlocker[] = [
  { code: 'ORDER_HISTORY', label: '3 order lines (orders, exchanges and returns keep their history here)', count: 3 },
  { code: 'ECOMMERCE_REVIEWS', label: '2 customer product reviews', count: 2 },
];

beforeEach(() => {
  deleteProductAction.mockReset();
  push.mockReset();
  refresh.mockReset();
});

describe('Delete control visibility', () => {
  it('renders when the product has no blockers', () => {
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    expect(screen.getByRole('button', { name: /Delete/ })).toBeInTheDocument();
  });

  it('renders nothing at all when the product is blocked', () => {
    const { container } = render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={blockers} />);
    expect(container.innerHTML).toBe('');
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  });
});

describe('confirmation dialog', () => {
  it('explains what permanent deletion destroys and that archive is reversible', async () => {
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));

    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Permanently delete “Leather bag”?')).toBeInTheDocument();
    expect(dialog.getByText('This cannot be undone.')).toBeInTheDocument();
    expect(dialog.getByText(/images, specifications, tags, attributes, variants and stock item records are deleted/)).toBeInTheDocument();
    expect(dialog.getByText(/Archiving is the reversible alternative/)).toBeInTheDocument();
  });

  it('requires the SKU to be typed before the destructive action is enabled', async () => {
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
    const dialog = within(screen.getByRole('dialog'));

    const confirm = dialog.getByRole('button', { name: /Delete permanently/ });
    expect(confirm).toBeDisabled();

    // A wrong SKU keeps it disabled.
    fireEvent.change(dialog.getByLabelText(/Type the product SKU/), { target: { value: 'WRONG-SKU' } });
    expect(confirm).toBeDisabled();

    // The real SKU enables it.
    fireEvent.change(dialog.getByLabelText(/Type the product SKU/), { target: { value: 'BAG-001' } });
    expect(confirm).toBeEnabled();
  });

  it('sends the typed confirmation to the server and leaves the page on success', async () => {
    deleteProductAction.mockResolvedValue({ ok: true, data: { id: 'p1', title: 'Leather bag', baseSku: 'BAG-001' } });
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
    const dialog = within(screen.getByRole('dialog'));

    fireEvent.change(dialog.getByLabelText(/Type the product SKU/), { target: { value: 'BAG-001' } });
    fireEvent.change(dialog.getByLabelText(/Reason/), { target: { value: 'Created by mistake' } });
    await userEvent.click(dialog.getByRole('button', { name: /Delete permanently/ }));

    await waitFor(() =>
      expect(deleteProductAction).toHaveBeenCalledWith({ productId: 'p1', confirmation: 'BAG-001', reason: 'Created by mistake' }),
    );
    expect(push).toHaveBeenCalledWith('/products');
    expect(refresh).toHaveBeenCalled();
  });

  it('surfaces a server refusal instead of pretending the deletion happened', async () => {
    deleteProductAction.mockResolvedValue({ ok: false, error: 'This product cannot be permanently deleted because it is still referenced by 1 order line.' });
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/Type the product SKU/), { target: { value: 'BAG-001' } });
    await userEvent.click(dialog.getByRole('button', { name: /Delete permanently/ }));

    await waitFor(() => expect(deleteProductAction).toHaveBeenCalled());
    // No navigation away: the product is still there.
    expect(push).not.toHaveBeenCalled();
  });

  it('never calls the server until the confirmation matches', async () => {
    render(<ProductDeleteAction productId="p1" productTitle="Leather bag" baseSku="BAG-001" blockers={[]} />);
    await userEvent.click(screen.getByRole('button', { name: /Delete/ }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/Type the product SKU/), { target: { value: 'nope' } });
    fireEvent.click(dialog.getByRole('button', { name: /Delete permanently/ }));
    expect(deleteProductAction).not.toHaveBeenCalled();
  });
});

describe('blocked explanation', () => {
  it('names every blocker and points at Archive instead', () => {
    render(<ProductDeletionBlockedNote productTitle="Leather bag" blockers={blockers} />);
    expect(screen.getByText('“Leather bag” cannot be permanently deleted.')).toBeInTheDocument();
    expect(screen.getByText(/3 order lines/)).toBeInTheDocument();
    expect(screen.getByText(/2 customer product reviews/)).toBeInTheDocument();
    expect(screen.getByText(/Archive it instead/)).toBeInTheDocument();
  });

  it('renders nothing when there is nothing blocking', () => {
    const { container } = render(<ProductDeletionBlockedNote productTitle="Leather bag" blockers={[]} />);
    expect(container.innerHTML).toBe('');
  });
});
