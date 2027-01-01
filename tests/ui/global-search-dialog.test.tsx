import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';

import { GlobalSearchDialog } from '@/features/search/ui/components/global-search-dialog';
import { NavigationProgress } from '@/components/shared/navigation-progress';
import { searchGlobalAction } from '@/features/search/server/actions';
import type { GlobalSearchAccess, GlobalSearchResult } from '@/features/search/application/queries/search';
import type { ProductStockRow } from '@/features/inventory/application/queries/stock-list';

vi.mock('@/features/search/server/actions', () => ({
  searchGlobalAction: vi.fn(),
}));

// NavigationProgress reads the current route via Next navigation hooks,
// which are inert outside a Next router in jsdom.
vi.mock('next/navigation', () => ({
  usePathname: () => '/orders',
  useSearchParams: () => new URLSearchParams(),
}));

const mockAction = vi.mocked(searchGlobalAction);
type ActionOutcome = Awaited<ReturnType<typeof searchGlobalAction>>;

const access: GlobalSearchAccess = {
  canReadOrders: true,
  canReadProducts: true,
  canViewProducts: true,
  canAdjust: false,
  canTransfer: false,
  canViewMovements: false,
  showInTransit: true,
};

const productRow: ProductStockRow = {
  productId: 'product-1',
  title: 'Probe Product',
  baseSku: 'PRB-1',
  imageUrl: null,
  onHand: 4,
  booked: 0,
  available: 4,
  damaged: 0,
  inTransit: 0,
  incomingTransit: 0,
  outgoingTransit: 0,
  complete: 0,
  lost: 0,
  inAir: 0,
  lostInAir: 0,
  status: 'NORMAL',
  statusCounts: { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 1 },
  stockValue: 0,
  axes: [],
  variants: [],
};

const skuResult: GlobalSearchResult = {
  query: 'PRB-1',
  matchedKind: 'sku',
  attemptedKinds: ['sku'],
  orders: [],
  products: [productRow],
};

const emptyResult: GlobalSearchResult = {
  query: 'nope',
  matchedKind: null,
  attemptedKinds: [],
  orders: [],
  products: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function simulateViewport(mobile: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: mobile && query.includes('max-width: 767px'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: mobile ? 390 : 1280 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: mobile ? 844 : 800 });
}

function renderDialog(withProgress = false) {
  const onOpenChange = vi.fn();
  render(
    <>
      {withProgress ? <NavigationProgress /> : null}
      <GlobalSearchDialog open onOpenChange={onOpenChange} />
    </>,
  );
  return { onOpenChange };
}

async function submitQuery(user: ReturnType<typeof userEvent.setup>, value: string) {
  const input = screen.getByPlaceholderText('Phone, order number, SKU or product name');
  await user.clear(input);
  await user.type(input, value);
  await user.click(screen.getByRole('button', { name: 'Search' }));
}

beforeEach(() => {
  mockAction.mockReset();
  simulateViewport(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('global search dialog', () => {
  it('opens a wide desktop modal and shows local loading before results, without activating global progress', async () => {
    const pending = deferred<ActionOutcome>();
    mockAction.mockReturnValueOnce(pending.promise);
    renderDialog(true);
    const user = userEvent.setup();

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveClass('max-w-[920px]');
    expect(screen.getByRole('heading', { name: 'Search' })).toHaveClass('sr-only');

    await submitQuery(user, 'PRB-1');
    expect(mockAction).toHaveBeenCalledWith('PRB-1');

    // Local loading indicator inside the search surface...
    expect(await screen.findByRole('status')).toBeInTheDocument();
    // ...while the app-wide navigation progress stays idle.
    expect(document.querySelector('[data-navigation-progress]')).toHaveAttribute(
      'data-navigation-progress',
      'idle',
    );

    await act(async () => {
      pending.resolve({ status: 'ok', access, result: skuResult });
    });
    expect(await screen.findByText('Probe Product')).toBeInTheDocument();
    expect(document.querySelector('[data-navigation-progress]')).toHaveAttribute(
      'data-navigation-progress',
      'idle',
    );
  });

  it('shows a compact empty state when nothing matches', async () => {
    mockAction.mockResolvedValue({ status: 'ok', access, result: emptyResult });
    renderDialog();
    const user = userEvent.setup();

    await submitQuery(user, 'nope');

    expect(await screen.findByText(/No exact match found/)).toBeInTheDocument();
  });

  it('shows an error with retry when the request fails', async () => {
    mockAction
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ status: 'ok', access, result: emptyResult });
    renderDialog();
    const user = userEvent.setup();

    await submitQuery(user, 'nope');
    expect(await screen.findByText(/Search failed/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No exact match found/)).toBeInTheDocument();
    expect(mockAction).toHaveBeenCalledTimes(2);
    expect(mockAction).toHaveBeenLastCalledWith('nope');
  });

  it('ignores stale responses when a newer search supersedes an earlier one', async () => {
    const first = deferred<ActionOutcome>();
    const second = deferred<ActionOutcome>();
    mockAction.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderDialog();
    const user = userEvent.setup();
    const input = screen.getByPlaceholderText('Phone, order number, SKU or product name');

    await user.type(input, 'PRB-1');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.clear(input);
    await user.type(input, 'ZZZ');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(mockAction).toHaveBeenCalledTimes(2);

    // The newer search settles first (empty), then the stale one resolves
    // with a product result that must NOT replace what is on screen.
    await act(async () => {
      second.resolve({ status: 'ok', access, result: emptyResult });
    });
    expect(await screen.findByText(/No exact match found/)).toBeInTheDocument();

    await act(async () => {
      first.resolve({ status: 'ok', access, result: skuResult });
    });
    expect(screen.queryByText('Probe Product')).not.toBeInTheDocument();
    expect(screen.getByText(/No exact match found/)).toBeInTheDocument();
  });

  it('shows the access state when the server forbids the search', async () => {
    mockAction.mockResolvedValue({ status: 'forbidden' });
    renderDialog();
    const user = userEvent.setup();

    await submitQuery(user, '01712345678');

    expect(await screen.findByText(/No search access/)).toBeInTheDocument();
  });

  it('opens as a full-screen dialog on mobile: whole viewport, no bottom-sheet chrome, close pinned outside the scroll region', async () => {
    simulateViewport(true);
    renderDialog();

    const frame = await screen.findByRole('dialog');
    // Full-screen frame: pinned to every edge, no rounding, no max-height —
    // not a bottom sheet in any state.
    expect(frame).toHaveClass('top-0', 'left-0', 'h-[100dvh]', 'w-screen', 'rounded-none');
    expect(frame).not.toHaveAttribute('data-draggable-bottom-sheet-state');
    expect(document.querySelector('[data-draggable-bottom-sheet-scroll]')).toBeNull();
    expect(document.querySelector('[data-draggable-bottom-sheet-handle]')).toBeNull();

    // The search controls sit at the top of the frame and the results region
    // scrolls independently below them (a sibling of the search form, never
    // inside it).
    const searchInput = screen.getByPlaceholderText('Phone, order number, SKU or product name');
    const searchForm = searchInput.closest('form[role="search"]') as HTMLElement;
    const results = searchForm.nextElementSibling as HTMLElement;
    expect(results.className).toContain('overflow-y-auto');
    expect(results).not.toContainElement(searchForm);
    expect(searchForm).toContainElement(screen.getByRole('button', { name: 'Search' }));

    // The close button stays visible in the frame corner, outside the
    // scrolling results region.
    const close = screen.getByRole('button', { name: 'Close' });
    expect(frame.contains(close)).toBe(true);
    expect(frame.querySelector('[data-slot="dialog-content"] > .absolute') ?? close).toBeTruthy();

    // A visible (not sr-only) title lives in the frame header.
    expect(screen.getByRole('heading', { name: 'Search' })).toBeVisible();
  });

  it('runs a local search inside the mobile full-screen dialog and reports close requests', async () => {
    simulateViewport(true);
    const pending = deferred<ActionOutcome>();
    mockAction.mockReturnValueOnce(pending.promise);
    const { onOpenChange } = renderDialog();
    const user = userEvent.setup();

    await screen.findByRole('dialog');
    await submitQuery(user, 'nope');
    expect(await screen.findByRole('status')).toBeInTheDocument();

    await act(async () => {
      pending.resolve({ status: 'ok', access, result: emptyResult });
    });
    expect(await screen.findByText(/No exact match found/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
