import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), refresh: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
  addOrders: vi.fn(),
  removeOrder: vi.fn(),
  resync: vi.fn(),
  rename: vi.fn(),
  removeBatch: vi.fn(),
  listCandidates: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
      ReactModule.createElement('a', { ...props, href }, children),
  };
});
vi.mock('@/features/payment-batches/server/actions', () => ({
  addPaymentBatchOrdersAction: (...args: unknown[]) => mocks.addOrders(...args),
  removePaymentBatchOrderAction: (...args: unknown[]) => mocks.removeOrder(...args),
  resyncPaymentBatchAction: (...args: unknown[]) => mocks.resync(...args),
  renamePaymentBatchAction: (...args: unknown[]) => mocks.rename(...args),
  deletePaymentBatchAction: (...args: unknown[]) => mocks.removeBatch(...args),
  listPaymentBatchCandidatesAction: (...args: unknown[]) => mocks.listCandidates(...args),
}));

import {
  PaymentBatchDetailWorkspace,
  type PaymentBatchDetail,
} from '@/features/payment-batches/ui/components/payment-batch-detail-workspace';

const orderSnapshot = (index: number) => ({
  id: `snapshot-${index}`,
  orderId: `order-${index}`,
  orderCode: `ORD-100${index}`,
  totalCollected: '500.00',
  totalCharges: '40.00',
  netReceived: '460.00',
  totalRefunds: '0.00',
  productCost: '300.00',
  originalExchangedCost: '0.00',
  profitLoss: '160.00',
  resolved: true,
  snapshotAt: new Date('2026-12-01T10:00:00.000Z').toISOString(),
  isStale: false,
  staleReason: null,
  breakdown: {
    courier: { codDue: '560.00', collected: '500.00', deliveryCharge: '40.00', codCharge: '5.00', otherCharge: '0.00', returnCharge: '0.00', received: '455.00' },
    collections: [{ amount: '500.00', source: 'COURIER', paymentMethod: 'Cash' }],
    charges: [{ amount: '40.00', chargeType: 'COURIER_DELIVERY', source: 'COURIER' }],
    refunds: [],
    lines: [{ id: 'line-1', status: 'DELIVERED', quantity: 1, unitCost: '300.00', cost: '300.00' }],
    exchange: [],
    unresolvedReasons: [],
  },
});

const batch = (overrides: Partial<PaymentBatchDetail> = {}): PaymentBatchDetail => ({
  id: 'batch-1',
  reference: 'PBT-2026-0001',
  title: 'December courier run',
  storeId: 'store-1',
  storeName: 'Main Showroom',
  totalCollected: '500.00',
  totalCharges: '40.00',
  totalRefunds: '0.00',
  totalProductCost: '300.00',
  totalOriginalExchangedCost: '0.00',
  profitLossAmount: '160.00',
  isResolved: true,
  staleOrderCount: 0,
  lastSyncedAt: new Date('2026-12-01T10:00:00.000Z').toISOString(),
  lastSyncedByName: 'Admin',
  createdByName: 'Admin',
  createdAt: new Date('2026-12-01T09:00:00.000Z').toISOString(),
  accountingBatch: null,
  orderCount: 1,
  locked: false,
  blockers: [],
  orders: [orderSnapshot(1)],
  ...overrides,
});

const candidates = [
  {
    id: 'order-2',
    code: 'ORD-1002',
    orderDate: new Date('2026-12-02T10:00:00.000Z').toISOString(),
    customerName: 'Second buyer',
    channel: 'FACEBOOK',
    status: 'DELIVERED',
    eligible: true,
    reasons: [],
    totalCollected: '700.00',
    totalCharges: '50.00',
    netReceived: '650.00',
    totalRefunds: '0.00',
    productCost: '300.00',
    profitLoss: '350.00',
    resolved: true,
    courier: { courierCod: '760.00', courierCollected: '700.00', courierDeliveryCharge: '50.00', courierCodCharge: '7.00', receivedFromCourier: '643.00' },
  },
  {
    id: 'order-3',
    code: 'ORD-1003',
    orderDate: new Date('2026-12-03T10:00:00.000Z').toISOString(),
    customerName: 'Pending buyer',
    channel: 'FACEBOOK',
    status: 'PENDING',
    eligible: false,
    reasons: ['Order ORD-1003 still has PENDING lines; every line must be delivered, returned, cancelled or in return/exchange processing.'],
    totalCollected: '0.00',
    totalCharges: '0.00',
    netReceived: '0.00',
    totalRefunds: '0.00',
    productCost: '0.00',
    profitLoss: '0.00',
    resolved: false,
    courier: { courierCod: null, courierCollected: '0.00', courierDeliveryCharge: '0.00', courierCodCharge: '0.00', receivedFromCourier: '0.00' },
  },
  {
    id: 'order-4',
    code: 'ORD-1004',
    orderDate: new Date('2026-12-04T10:00:00.000Z').toISOString(),
    customerName: 'Batched buyer',
    channel: 'FACEBOOK',
    status: 'DELIVERED',
    eligible: false,
    reasons: ['Order ORD-1004 is already in a payment batch.'],
    totalCollected: '0.00',
    totalCharges: '0.00',
    netReceived: '0.00',
    totalRefunds: '0.00',
    productCost: '0.00',
    profitLoss: '0.00',
    resolved: false,
    courier: { courierCod: null, courierCollected: '0.00', courierDeliveryCharge: '0.00', courierCodCharge: '0.00', receivedFromCourier: '0.00' },
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listCandidates.mockResolvedValue({ ok: true, data: candidates });
  mocks.addOrders.mockResolvedValue({ ok: true, data: { id: 'batch-1', orderIds: ['order-2'], orderCodes: ['ORD-1002'] } });
  mocks.removeOrder.mockResolvedValue({ ok: true, data: { id: 'batch-1', orderId: 'order-1' } });
});

afterEach(() => {
  cleanup();
});

describe('payment batch detail: order membership', () => {
  it('lists only eligible same-store candidates and adds the selected order', async () => {
    const user = userEvent.setup();
    render(<PaymentBatchDetailWorkspace batch={batch()} canManage />);

    await user.click(screen.getByRole('button', { name: /add orders/i }));
    expect(mocks.listCandidates).toHaveBeenCalledWith({ storeId: 'store-1' });

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('ORD-1002');
    // Ineligible and already-batched orders are not offered for selection.
    expect(within(dialog).queryByText('ORD-1003')).toBeNull();
    expect(within(dialog).queryByText('ORD-1004')).toBeNull();
    expect(within(dialog).getByText(/1 eligible · 2 not eligible/i)).toBeTruthy();

    await user.click(within(dialog).getByLabelText('Select order ORD-1002'));
    await user.click(within(dialog).getByRole('button', { name: /add 1 order/i }));

    await waitFor(() => expect(mocks.addOrders).toHaveBeenCalledWith({ paymentBatchId: 'batch-1', orderIds: ['order-2'] }));
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
    expect(mocks.toast.success).toHaveBeenCalledWith('1 order(s) added to the batch.');
  });

  it('filters the candidate list with the search box', async () => {
    const user = userEvent.setup();
    render(<PaymentBatchDetailWorkspace batch={batch()} canManage />);
    await user.click(screen.getByRole('button', { name: /add orders/i }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('ORD-1002');

    await user.type(within(dialog).getByLabelText('Search eligible orders'), 'nothing matches');
    expect(within(dialog).queryByText('ORD-1002')).toBeNull();
    expect(within(dialog).getByText('No order matches that search.')).toBeTruthy();
  });

  it('surfaces a rejected addition and reloads the candidates', async () => {
    const user = userEvent.setup();
    mocks.addOrders.mockResolvedValue({ ok: false, error: 'Order ORD-1002 is already in another payment batch.' });
    render(<PaymentBatchDetailWorkspace batch={batch()} canManage />);
    await user.click(screen.getByRole('button', { name: /add orders/i }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('ORD-1002');

    await user.click(within(dialog).getByLabelText('Select order ORD-1002'));
    await user.click(within(dialog).getByRole('button', { name: /add 1 order/i }));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Order ORD-1002 is already in another payment batch.'));
    expect(mocks.listCandidates).toHaveBeenCalledTimes(2);
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('removes an included order after a reason is given', async () => {
    const user = userEvent.setup();
    render(<PaymentBatchDetailWorkspace batch={batch()} canManage />);

    await user.click(screen.getByRole('button', { name: /remove ord-1001/i }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(/removal reason/i), 'Wrong order selected');
    await user.click(within(dialog).getByRole('button', { name: /remove order/i }));

    await waitFor(() => expect(mocks.removeOrder).toHaveBeenCalledWith({
      paymentBatchId: 'batch-1',
      orderId: 'order-1',
      reason: 'Wrong order selected',
    }));
    await waitFor(() => expect(mocks.router.refresh).toHaveBeenCalled());
  });

  it('hides every membership action and explains the lock for an accounted batch', () => {
    render(
      <PaymentBatchDetailWorkspace
        batch={batch({
          locked: true,
          accountingBatch: { id: 'acct-1', reference: 'ACC-2026-12', accountingPeriod: '2026-12', accountingStatus: 'ACCOUNTED' },
        })}
        canManage
      />,
    );

    expect(screen.queryByRole('button', { name: /add orders/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /remove ord-1001/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /re-sync/i })).toBeNull();
    expect(screen.getByText(/locked by a closed accounting batch/i)).toBeTruthy();
    expect(screen.getByText(/no order can be added to or removed from this batch/i)).toBeTruthy();
  });

  it('does not offer membership actions to a user without the manage permission', () => {
    render(<PaymentBatchDetailWorkspace batch={batch()} canManage={false} />);
    expect(screen.queryByRole('button', { name: /add orders/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /remove ord-1001/i })).toBeNull();
  });

  it('prompts an editable empty batch to add its first orders', async () => {
    const user = userEvent.setup();
    render(<PaymentBatchDetailWorkspace batch={batch({ orders: [], orderCount: 0 })} canManage />);

    expect(screen.getByText('No orders in this batch')).toBeTruthy();
    // The header action and the empty-state prompt both open the same dialog.
    expect(screen.getAllByRole('button', { name: /add orders/i }).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: /add orders/i })[0]!);
    expect(mocks.listCandidates).toHaveBeenCalledWith({ storeId: 'store-1' });
  });
});
