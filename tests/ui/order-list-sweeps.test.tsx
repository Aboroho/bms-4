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

import { MarkAllConfirmed } from '@/features/orders/ui/components//order-list-sweeps';

function summary(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    data: {
      id: 'op-1',
      type: 'CONFIRM_ALL',
      status: 'RUNNING',
      storeId: 'store-1',
      isAllStores: false,
      provider: null,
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('mark all as confirmed preview', () => {
  it('loads candidates, starts with all selected, and submits exactly the checked set', async () => {
    const user = userEvent.setup();
    mocks.actions.candidates.mockResolvedValue({
      ok: true,
      data: [
        { orderId: 'order-1', code: 'ORD-001', status: 'PENDING' },
        { orderId: 'order-2', code: 'ORD-002', status: 'PENDING' },
      ],
    });
    mocks.actions.create.mockResolvedValue(summary({ candidateCount: 1 }));
    mocks.actions.process.mockResolvedValue(summary({ candidateCount: 1, remainingCount: 0, status: 'COMPLETED' }));
    mocks.actions.get.mockResolvedValue({
      ok: true,
      data: {
        ...summary({ candidateCount: 1, remainingCount: 0 }).data,
        candidates: [{ orderId: 'order-1', code: 'ORD-001', state: 'SUCCEEDED', reason: null }],
        page: 1,
        pageCount: 1,
      },
    });

    render(<MarkAllConfirmed count={2} />);
    await user.click(screen.getByRole('button', { name: /Mark all as confirmed/ }));

    // Candidates load from the server; both start selected with their status.
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 of 2 selected'));
    expect(screen.getAllByText('Pending')).toHaveLength(2);

    // Uncheck one: the apply button follows the selection, not the raw count.
    await user.click(screen.getByLabelText('Include ORD-002'));
    expect(screen.getByRole('status')).toHaveTextContent('1 of 2 selected');

    await user.click(screen.getByRole('button', { name: 'Confirm 1 order' }));
    await waitFor(() =>
      expect(mocks.actions.create).toHaveBeenCalledWith({ type: 'CONFIRM_ALL', deselectedOrderIds: ['order-2'] }),
    );
    expect(await screen.findByText('1 updated')).toBeTruthy();
  });
});
