import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    create: vi.fn(),
    process: vi.fn(),
    get: vi.fn(),
    candidates: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({
  createBulkOperationAction: mocks.actions.create,
  processBulkOperationAction: mocks.actions.process,
  getBulkOperationAction: mocks.actions.get,
  getStatusWideCandidatesAction: mocks.actions.candidates,
}));

import { SendAllToCourier } from '@/features/orders/ui/components//send-all-to-courier';

/*
 * The sweep is a durable server-side operation (§7): the browser only asks
 * for an operation of a given type — scope and candidates are resolved and
 * frozen on the server — then drives bounded chunks and reads the persisted
 * per-candidate outcomes back. These mocks reproduce that contract.
 */
function summary(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    data: {
      id: 'op-1',
      type: 'COURIER_ALL',
      status: 'RUNNING',
      storeId: 'store-1',
      isAllStores: false,
      provider: 'steadfast',
      candidateCount: 2,
      successCount: 0,
      failureCount: 0,
      skippedCount: 0,
      unknownCount: 0,
      remainingCount: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      completedAt: null,
      ...overrides,
    },
  };
}

function stageOperation(candidates: Array<{ orderId: string; code: string; state: string; reason: string | null }>) {
  // The preview dialog first loads the server-authorized candidates; every
  // one of them starts selected.
  mocks.actions.candidates.mockResolvedValue({
    ok: true,
    data: candidates.map((candidate) => ({ orderId: candidate.orderId, code: candidate.code, status: 'CONFIRMED' })),
  });
  mocks.actions.create.mockResolvedValue(summary());
  mocks.actions.process.mockResolvedValue(summary({ remainingCount: 0, status: 'COMPLETED' }));
  mocks.actions.get.mockResolvedValue({
    ok: true,
    data: { ...summary({ remainingCount: 0 }).data, candidates, page: 1, pageCount: 1 },
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('send all to courier', () => {
  it('renders nothing when there is nothing to send', () => {
    const { container } = render(<SendAllToCourier count={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('creates a durable operation with no browser-supplied scope and reports the booked parcels', async () => {
    const user = userEvent.setup();
    stageOperation([
      { orderId: 'order-1', code: 'ORD-001', state: 'SUCCEEDED', reason: null },
      { orderId: 'order-2', code: 'ORD-002', state: 'SUCCEEDED', reason: null },
    ]);

    render(<SendAllToCourier count={2} />);
    await user.click(screen.getByRole('button', { name: 'Send all to courier (2)' }));
    await user.click(await screen.findByRole('button', { name: 'Book 2 orders' }));

    // The server resolves scope and eligibility itself: the browser sends the
    // operation type plus the preview selection (nothing deselected here) —
    // no store, no filters.
    await waitFor(() => expect(mocks.actions.create).toHaveBeenCalledWith({ type: 'COURIER_ALL', deselectedOrderIds: [] }));
    expect(mocks.actions.process).toHaveBeenCalledWith({ operationId: 'op-1' });
    expect(await screen.findByText('2 booked')).toBeVisible();
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });

  it('lists per-order failures without hiding the successes', async () => {
    const user = userEvent.setup();
    stageOperation([
      { orderId: 'order-1', code: 'ORD-001', state: 'SUCCEEDED', reason: null },
      { orderId: 'order-2', code: 'ORD-002', state: 'FAILED', reason: 'Address rejected by courier' },
    ]);

    render(<SendAllToCourier count={2} />);
    await user.click(screen.getByRole('button', { name: 'Send all to courier (2)' }));
    await user.click(await screen.findByRole('button', { name: 'Book 2 orders' }));

    expect(await screen.findByText('1 booked')).toBeVisible();
    expect(screen.getByText('1 failed')).toBeVisible();
    expect(screen.getByText('ORD-002')).toBeVisible();
    expect(screen.getByText('Address rejected by courier')).toBeVisible();
  });
});
