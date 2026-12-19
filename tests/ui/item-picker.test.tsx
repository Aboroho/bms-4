import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ItemPicker } from '@/features/purchases/ui/components//item-picker';

/*
 * The adjustment line's product selector used to flicker: the parent passed a
 * fresh `excludeIds={[]}` array on every render, the picker's search effect
 * depended on it by identity, and every parent re-render cancelled the pending
 * timeout and reset the dropdown through a skeleton. These tests pin the
 * behaviour: parent re-renders must not refire the search, and once rows are on
 * screen they stay there while the next search is in flight.
 */

const { searchStockItemsAction } = vi.hoisted(() => ({ searchStockItemsAction: vi.fn() }));
vi.mock('@/features/catalogue/server/picker.actions', () => ({
  searchStockItemsAction: (...args: unknown[]) => searchStockItemsAction(...args),
}));

const ITEMS = [
  { id: 'i1', sku: 'SKU-1', title: 'Cotton Panjabi', variantLabel: 'L · Navy', price: '1200.00', listPrice: '1200.00', available: 4 },
  { id: 'i2', sku: 'SKU-2', title: 'Cotton Panjabi', variantLabel: 'XL · Navy', price: '1200.00', listPrice: '1200.00', available: 0 },
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  searchStockItemsAction.mockReset();
  searchStockItemsAction.mockResolvedValue({ ok: true, data: ITEMS });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({ excludeIds, tick }: { excludeIds: string[]; tick: number }) {
  return (
    <div data-tick={tick}>
      <ItemPicker storeId="s1" onPick={() => {}} excludeIds={excludeIds} />
    </div>
  );
}

describe('ItemPicker', () => {
  it('does not refetch or blank the dropdown when the parent re-renders with a new exclude array', async () => {
    // Deliberately inline: a new array identity on every render, exactly like
    // the adjustment form's `excludeIds={[]}`.
    const { rerender } = render(<Harness excludeIds={[]} tick={0} />);

    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'panjabi' } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    await waitFor(() => expect(screen.getAllByText(/Cotton Panjabi/)[0]).toBeInTheDocument());
    expect(searchStockItemsAction).toHaveBeenCalledTimes(1);

    // Unrelated parent state churn (typing in another field of the form).
    rerender(<Harness excludeIds={[]} tick={1} />);
    rerender(<Harness excludeIds={[]} tick={2} />);

    expect(screen.getAllByText(/Cotton Panjabi/)[0]).toBeInTheDocument();
    
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(searchStockItemsAction).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous rows visible while the next search is loading', async () => {
    let resolveSecond: ((value: unknown) => void) | null = null;
    searchStockItemsAction.mockResolvedValueOnce({ ok: true, data: ITEMS });
    searchStockItemsAction.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveSecond = resolve;
      }),
    );

    render(<Harness excludeIds={[]} tick={0} />);
    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'cotton' } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await waitFor(() => expect(screen.getAllByText(/Cotton Panjabi/)[0]).toBeInTheDocument());

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'cotton p' } });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    // Second request in flight: old rows remain mounted (dimmed), no skeleton.
    await waitFor(() => expect(searchStockItemsAction).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText(/Cotton Panjabi/)[0]).toBeInTheDocument();
    expect(document.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0); // top progress bar only

    await act(async () => {
      resolveSecond?.({ ok: true, data: [ITEMS[0]] });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getAllByText(/Cotton Panjabi/)[0]).toBeInTheDocument());
  });

  it('hides an already-shown row as soon as it is excluded, without refetching', async () => {
    const { rerender } = render(<Harness excludeIds={[]} tick={0} />);
    fireEvent.focus(screen.getByRole('combobox'));
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await waitFor(() => expect(screen.getAllByText(/Cotton Panjabi/).length).toBe(2));
    expect(searchStockItemsAction).toHaveBeenCalledTimes(1);

    // Pick i1 and the parent lifts it into excludeIds.
    rerender(<Harness excludeIds={['i1']} tick={1} />);
    expect(screen.queryByText('SKU-1')).toBeNull();
    expect(screen.getByText('SKU-2')).toBeInTheDocument();
  });
});
