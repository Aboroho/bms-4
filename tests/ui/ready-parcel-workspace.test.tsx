import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  actions: {
    confirm: vi.fn(),
    discard: vi.fn(),
    navigate: vi.fn(),
    pause: vi.fn(),
    refreshSuggestion: vi.fn(),
    resetAllocation: vi.fn(),
    resume: vi.fn(),
    setDecision: vi.fn(),
    skip: vi.fn(),
    start: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/inventory/ready-parcel-actions', () => ({
  confirmReadyParcelBatchAction: mocks.actions.confirm,
  discardReadyParcelBatchAction: mocks.actions.discard,
  navigateReadyParcelBatchAction: mocks.actions.navigate,
  pauseReadyParcelBatchAction: mocks.actions.pause,
  refreshReadyParcelSuggestionAction: mocks.actions.refreshSuggestion,
  resetReadyParcelAllocationAction: mocks.actions.resetAllocation,
  resumeReadyParcelBatchAction: mocks.actions.resume,
  setReadyParcelDecisionAction: mocks.actions.setDecision,
  skipReadyParcelOrderAction: mocks.actions.skip,
  startReadyParcelBatchAction: mocks.actions.start,
}));

import { ReadyParcelWorkspace } from '@/features/inventory/components/ready-parcel-workspace';
import { lineStatusSummary, rowTargets } from '@/features/orders/components/order-list-card';
import type { OrderListRow } from '@/features/orders/service';
import type { ReadyParcelEntryView, ReadyParcelPageData } from '@/features/inventory/ready-parcel-types';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const allocation = {
  policyVersion: 'lowest-quantity-v1' as const,
  variants: [{
    stockItemId: 'stock-1',
    requested: 1,
    planned: 1,
    shortfall: 0,
    pendingIn: 0,
    pendingOut: 0,
    blockedByPending: false,
    allocations: [{ rackId: 'rack-1', rackNumber: 1, quantity: 1, expectedRackQuantity: 3, expectedStockVersion: 0 }],
  }],
  lines: [{
    lineId: 'line-1',
    stockItemId: 'stock-1',
    requiredQuantity: 1,
    shortfall: 0,
    allocations: [{ rackId: 'rack-1', rackNumber: 1, quantity: 1, expectedRackQuantity: 3, expectedStockVersion: 0 }],
  }],
};

function entry(sequence: number, decision: ReadyParcelEntryView['decision'], code: string): ReadyParcelEntryView {
  return {
    id: `entry-${sequence}`,
    sequence,
    decision,
    version: 0,
    order: {
      id: `order-${sequence}`,
      code,
      storeId: 'store-1',
      status: 'READY_TO_DISPATCH',
      version: 0,
      orderDate: '2026-12-13T10:00:00.000Z',
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:00:00.000Z',
      channel: 'FACEBOOK',
      customerName: `Customer ${sequence}`,
      customerPhone: '01712345678',
      deliveryAddress: '1 Test Road',
      deliveryDistrict: 'Dhaka',
      deliveryUpazila: 'Dhanmondi',
      deliveryNote: null,
      deliveryCharge: '60.00',
      lines: [{
        id: `line-${sequence}`,
        stockItemId: 'stock-1',
        position: 0,
        productTitle: 'Canvas bag',
        variantLabel: null,
        sku: 'BAG-001',
        imageUrl: null,
        productType: 'REGULAR',
        quantity: 1,
        status: 'READY_TO_DISPATCH',
        unitPrice: '1000.00',
        lineTotal: '1000.00',
      }],
    },
    savedAllocation: decision === 'PACKAGED' ? allocation : null,
    suggestion: allocation,
    conflicts: [],
  };
}

function pageData(): ReadyParcelPageData {
  const entries = [
    entry(1, 'PACKAGED', 'ORD-PACKAGED'),
    entry(2, 'SKIPPED', 'ORD-SKIPPED'),
    entry(3, 'UNPROCESSED', 'ORD-UNPROCESSED'),
  ];
  const batch = {
    id: 'batch-ready-12345678',
    storeId: 'store-1',
    storeName: 'Central store',
    status: 'IN_PROGRESS' as const,
    creatorName: 'Test user',
    discardedByName: null,
    createdAt: '2026-12-13T10:00:00.000Z',
    completedAt: null,
    currentSequence: 3,
    totalOrders: 3,
    packagedCount: 1,
    skippedCount: 1,
    unprocessedCount: 1,
    version: 1,
  };
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 0,
    canStart: false,
    activeBatch: batch,
    history: [],
    workspace: {
      batch: { ...batch, createdById: 'user-1', snapshot: null },
      entries,
      eligibleOrderCount: 0,
      canStart: false,
    },
  };
}

describe('Ready Parcel workspace', () => {
  it('uses the full-screen mobile/modal shell, fixed bottom action bar, exact packaging checkbox, and all three decision lists', () => {
    render(
      <ReadyParcelWorkspace
        storeId="store-1"
        data={pageData()}
        canStart
        canUpdate
        canConfirm
        canDiscard
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('h-[100dvh]', 'w-screen', 'sm:h-[min(92dvh,900px)]');
    expect(screen.getByRole('checkbox', { name: 'I have completed packaging this parcel.' })).toBeInTheDocument();
    expect(screen.getByText('Packaged orders')).toBeInTheDocument();
    expect(screen.getByText('Skipped orders')).toBeInTheDocument();
    expect(screen.getByText('Unprocessed orders')).toBeInTheDocument();

    const confirm = screen.getByRole('button', { name: 'Confirm physical rack-out' });
    expect(confirm).toBeDisabled();
    expect(confirm.parentElement).toHaveClass('grid', 'sm:flex');
    expect(confirm.closest('.shrink-0.border-t')).toBeInTheDocument();
  });

  it('recognizes Packaged lines as dispatchable and distinguishes direct rack-out warnings in order rows', () => {
    const packagedRow = {
      status: 'PACKAGED',
      courierStatus: 'BOOKED',
      consignment: { cancelledAt: null },
      lines: [{ status: 'PACKAGED', quantity: 4 }],
      exchangeLinks: [],
      exchangeLinksAsNew: [],
    } as unknown as OrderListRow;
    const packagedDispatch = rowTargets(packagedRow).find((target) => target.status === 'DISPATCHED');
    expect(packagedDispatch?.warnings).toBeUndefined();
    expect(packagedDispatch?.effect).toContain('Booked stock to Outgoing transit');
    expect(lineStatusSummary(packagedRow)).toEqual([{ status: 'PACKAGED', label: 'Packaged', quantity: 4 }]);

    const readyRow = {
      ...packagedRow,
      status: 'READY_TO_DISPATCH',
      lines: [{ status: 'READY_TO_DISPATCH', quantity: 2 }],
    } as unknown as OrderListRow;
    const readyDispatch = rowTargets(readyRow).find((target) => target.status === 'DISPATCHED');
    expect(readyDispatch?.warnings?.join(' ')).toContain('pending rack-out work');
    expect(readyDispatch?.effect).toContain('does not deduct rack quantities');
  });
});
