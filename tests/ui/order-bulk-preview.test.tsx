import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrderStatus } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  changeCode: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/features/orders/server/actions', () => ({
  changeOrderCodeAction: mocks.changeCode,
  bulkCourierBookingAction: vi.fn(),
  bulkOrderStatusAction: vi.fn(),
  previewBulkStatusAction: vi.fn(),
}));

import { BulkCandidatePreview, type BulkCandidatePreviewItem } from '@/features/orders/ui/components//bulk-candidate-preview';
import { StatusChips } from '@/features/orders/ui/components//status-chips';
import { OrderBulkBar } from '@/features/orders/ui/components//order-bulk-bar';
import { OrderLineTable, type OrderDraftLine } from '@/features/orders/ui/components//order-line-table';
import { PickerSelectedLine } from '@/features/orders/ui/components//order-picker-shared';
import { ChangeOrderCodeButton } from '@/features/orders/ui/components//change-order-code-button';
import type { BulkSelection } from '@/features/orders/ui/hooks/use-bulk-operation';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const candidates = (count: number): BulkCandidatePreviewItem[] =>
  Array.from({ length: count }, (_, index) => ({
    orderId: `order-${index + 1}`,
    code: `ORD-00000${index + 1}`,
    statusLabel: 'Pending',
  }));

describe('BulkCandidatePreview', () => {
  it('starts with every candidate selected and reports the all-minus-deselected representation', async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn<(selection: BulkSelection, count: number) => void>();
    render(<BulkCandidatePreview candidates={candidates(3)} onSelectionChange={onSelectionChange} />);

    expect(onSelectionChange).toHaveBeenCalledWith({ mode: 'all', deselectedOrderIds: [] }, 3);
    expect(screen.getByRole('status')).toHaveTextContent('3 of 3 selected');

    await user.click(screen.getByLabelText('Include ORD-000002'));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ mode: 'all', deselectedOrderIds: ['order-2'] }, 2);
    expect(screen.getByRole('status')).toHaveTextContent('2 of 3 selected');
  });

  it('keeps selections across pages and supports select-all / clear', async () => {
    const user = userEvent.setup();
    const onSelectionChange = vi.fn<(selection: BulkSelection, count: number) => void>();
    render(<BulkCandidatePreview candidates={candidates(30)} onSelectionChange={onSelectionChange} />);

    // Page 2: uncheck the first row there.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByLabelText('Include ORD-0000026'));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ mode: 'all', deselectedOrderIds: ['order-26'] }, 29);

    // Back on page 1 the summary still reflects the page-2 uncheck.
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByRole('status')).toHaveTextContent('29 of 30 selected');

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ mode: 'explicit', orderIds: [] }, 0);
    expect(screen.getByRole('status')).toHaveTextContent('0 of 30 selected');

    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ mode: 'all', deselectedOrderIds: [] }, 30);
  });
});

describe('StatusChips', () => {
  it('separates every label from its count with an explicit flex gap (no "confirmed3")', () => {
    const labels = { PENDING: 'Pending', CONFIRMED: 'Confirmed' } as Record<OrderStatus, string>;
    render(
      <StatusChips
        statuses={[]}
        counts={{ PENDING: 4, CONFIRMED: 3 }}
        total={12}
        hrefFor={() => '#'}
        labels={labels}
      />,
    );
    const links = screen.getAllByRole('link');
    for (const link of links) {
      expect(link.className).toContain('gap-1.5');
    }
    expect(screen.getByText('Confirmed')).toBeTruthy();
    expect(screen.getByText('All orders')).toBeTruthy();
  });
});

describe('OrderBulkBar print visibility', () => {
  it('hides only the print triggers on mobile while other bulk actions stay available', () => {
    render(
      <OrderBulkBar
        selected={[]}
        orderIds={[]}
        currentStatuses={{}}
        orderCodes={{}}
        demoCourierActive={false}
        canBookCourier={false}
        canChangeStatus={false}
        canOverride={false}
        allowedTargets={[]}
        activeStatusLabel="All orders"
        onSelectedChange={vi.fn()}
        bulkPrint={<button type="button">Bulk print</button>}
        printAll={<button type="button">Print all</button>}
        sendAll={<button type="button">Send all to courier</button>}
      />,
    );
    const bulkPrint = screen.getByRole('button', { name: 'Bulk print' });
    const printAll = screen.getByRole('button', { name: 'Print all' });
    expect(bulkPrint.parentElement).toHaveClass('hidden', 'md:contents');
    expect(printAll.parentElement).toBe(bulkPrint.parentElement);
    // The courier sweep is not print: untouched by the responsive hiding.
    expect(screen.getByRole('button', { name: 'Send all to courier' }).parentElement).not.toHaveClass('hidden');
  });
});

describe('order creation line presentation', () => {
  const draftLine: OrderDraftLine = {
    key: 'variant-1',
    stockItemId: 'stock-1',
    sku: 'SHOE-RED-42',
    title: 'Fancy Running Shoe',
    variantLabel: 'Red / 42',
    imageUrl: 'https://example.test/shoe.png',
    chips: [],
    available: 7,
    listPrice: '1000.00',
    quantity: '2',
    unitPrice: '900.00',
    discountType: 'FIXED',
    discountValue: '',
  };

  it('scanned line: SKU prominent, no product title, stepper+input together, price and total retained', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<OrderLineTable lines={[draftLine]} onChange={onChange} inStore storeName="Main" hideLineDiscounts />);

    // The product title is not repeated on this surface…
    expect(screen.queryByText('Fancy Running Shoe')).toBeNull();
    // …the SKU is the prominent identifier, in both layouts.
    expect(screen.getAllByText('SHOE-RED-42').length).toBeGreaterThan(0);
    const sku = document.querySelector('[data-line-sku]');
    expect(sku?.textContent).toBe('SHOE-RED-42');
    expect(sku?.className).toContain('font-semibold');

    // Quantity input sits between its steppers (dec / input / inc together).
    const input = screen.getAllByLabelText('Quantity for SHOE-RED-42')[0]!;
    expect(input.previousElementSibling?.getAttribute('aria-label')).toBe('Decrease SHOE-RED-42');
    expect(input.nextElementSibling?.getAttribute('aria-label')).toBe('Increase SHOE-RED-42');

    // Unit price and line total stay visible.
    expect(screen.getAllByText(/900/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1,800/).length).toBeGreaterThan(0);

    // Stepper and remove write back through the shared draft state.
    await user.click(screen.getAllByRole('button', { name: 'Increase SHOE-RED-42' })[0]!);
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ quantity: '3' })]);
    await user.click(screen.getAllByRole('button', { name: 'Remove SHOE-RED-42' })[0]!);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('picker selected line: ~48–56px image, SKU only, quantity controls on the same row', () => {
    render(
      <PickerSelectedLine
        line={{ variantId: 'variant-1', sku: 'SHOE-RED-42', imageUrl: 'https://example.test/shoe.png', quantity: 2 }}
        onDecrease={vi.fn()}
        onIncrease={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    const image = document.querySelector('img');
    expect(image?.className).toContain('size-12');
    expect(image?.className).toContain('sm:size-14');
    expect(screen.getByTestId('order-picker-selected-sku')).toHaveTextContent('SHOE-RED-42');
    expect(screen.getByRole('button', { name: 'Decrease SHOE-RED-42' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Increase SHOE-RED-42' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove SHOE-RED-42' })).toBeTruthy();
  });
});

describe('ChangeOrderCodeButton', () => {
  it('submits the new code with the optimistic version and refreshes on success', async () => {
    const user = userEvent.setup();
    mocks.changeCode.mockResolvedValue({ ok: true, data: { orderId: 'order-1', previousCode: 'ORD-000008', code: 'ORD-000120', version: 4 } });
    render(<ChangeOrderCodeButton orderId="order-1" code="ORD-000008" version={3} />);

    await user.click(screen.getByRole('button', { name: /change code/i }));
    const input = screen.getByLabelText('New code');
    await user.type(input, 'ORD-000120');
    await user.click(screen.getByRole('button', { name: 'Change code' }));

    expect(mocks.changeCode).toHaveBeenCalledWith({ orderId: 'order-1', newCode: 'ORD-000120', expectedVersion: 3 });
    expect(mocks.toast.success).toHaveBeenCalled();
    expect(mocks.router.refresh).toHaveBeenCalled();
  });

  it('shows the server validation error (e.g. duplicate code) inline', async () => {
    const user = userEvent.setup();
    mocks.changeCode.mockResolvedValue({ ok: false, error: 'Order code ORD-000009 is already in use by another order.' });
    render(<ChangeOrderCodeButton orderId="order-1" code="ORD-000008" version={3} />);

    await user.click(screen.getByRole('button', { name: /change code/i }));
    await user.type(screen.getByLabelText('New code'), 'ORD-000009');
    await user.click(screen.getByRole('button', { name: 'Change code' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already in use');
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });
});
