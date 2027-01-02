import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { searchCourierInvoiceOrdersAction, loadCourierInvoicePrintBatchAction } from '@/features/pos/server';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/ui/components/courier-invoice-bulk-print-dialog';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';

vi.mock('@/features/pos/server/actions', () => ({
  searchCourierInvoiceOrdersAction: vi.fn(),
  loadCourierInvoicePrintBatchAction: vi.fn(),
  // Default: the server resolves the selection to the canonical sequence —
  // the identity order here keeps the existing tests focused on selection UX.
  orderCourierLabelPrintIdsAction: vi.fn(async (input: { orderIds: string[] }) => ({ ok: true, data: [...input.orderIds] })),
}));

const order = (id: string, code: string) => ({
  id,
  code,
  createdAt: '2026-12-13T12:00:00.000Z',
  customerName: 'Sample Customer',
  customerPhone: '01700000000',
  storeId: 'store-1',
  storeName: 'Main Store',
  courierName: 'Steadfast',
  consignmentId: `CN-${id}`,
  codAmount: '1000.00',
  itemCount: 2,
});

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  vi.mocked(searchCourierInvoiceOrdersAction).mockImplementation(async (rawInput) => {
    const input = rawInput as { page: number; query: string };
    const row = input.query ? order('order-search', 'ORD-SEARCH') : input.page === 1 ? order('order-1', 'ORD-1') : order('order-2', 'ORD-2');
    return {
      ok: true,
      data: { rows: [row], page: input.page, pageSize: 20, total: 40, totalPages: 2 },
    };
  });
  vi.mocked(loadCourierInvoicePrintBatchAction).mockResolvedValue({ ok: true, data: [] } as never);
});

afterEach(() => cleanup());

describe('courier bulk print selection', () => {
  it('keeps selected IDs while server-paginated results and search change', async () => {
    const user = userEvent.setup();
    render(
      <CourierInvoiceBulkPrintDialog
        stores={[{ id: 'store-1', name: 'Main Store' }]}
        settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
        defaultStoreId="store-1"
      />,
    );

    const openButton = screen.getByRole('button', { name: 'Bulk print' });
    await waitFor(() => expect(openButton).toBeEnabled());
    await user.click(openButton);

    expect(await screen.findByRole('heading', { name: 'Select ready-to-dispatch orders' })).toBeInTheDocument();
    expect(await screen.findAllByText('ORD-1')).toHaveLength(2);
    const continueButton = screen.getByRole('button', { name: 'Continue with 0 orders' });
    expect(continueButton).toBeDisabled();

    const firstOrderCheckboxes = screen.getAllByRole('checkbox', { name: 'Select order ORD-1' });
    await user.click(firstOrderCheckboxes[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue with 1 order' })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findAllByText('ORD-2')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Continue with 1 order' })).toBeEnabled();

    const search = screen.getByRole('textbox', { name: 'Search by order, customer, or consignment' });
    await user.type(search, 'Customer');
    expect(await screen.findAllByText('ORD-SEARCH')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Continue with 1 order' })).toBeEnabled();
    expect(searchCourierInvoiceOrdersAction).toHaveBeenLastCalledWith({ query: 'Customer', storeId: 'store-1', page: 1 });
  });

  it('offers no All Stores option and searches nothing until one store is selected', async () => {
    const user = userEvent.setup();
    render(
      <CourierInvoiceBulkPrintDialog
        stores={[
          { id: 'store-1', name: 'Main Store' },
          { id: 'store-2', name: 'Branch Store' },
        ]}
        settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Bulk print' }));
    expect(await screen.findByRole('heading', { name: 'Select ready-to-dispatch orders' })).toBeInTheDocument();

    // An All Stores view opens unselected: nothing is searched or printable.
    expect(searchCourierInvoiceOrdersAction).not.toHaveBeenCalled();
    expect(await screen.findAllByText('Select one store to search and print courier labels.')).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Continue with 0 orders' })).toBeDisabled();

    const storeFilter = screen.getByRole('combobox', { name: 'Filter by store' });
    await user.click(storeFilter);
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.queryByRole('option', { name: /All accessible/ })).not.toBeInTheDocument();
  });

  it('clears the selection and restarts the job when the store changes', async () => {
    const user = userEvent.setup();
    render(
      <CourierInvoiceBulkPrintDialog
        stores={[
          { id: 'store-1', name: 'Main Store' },
          { id: 'store-2', name: 'Branch Store' },
        ]}
        settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
        defaultStoreId="store-1"
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Bulk print' }));
    expect(await screen.findAllByText('ORD-1')).toHaveLength(2);
    await user.click(screen.getAllByRole('checkbox', { name: 'Select order ORD-1' })[0]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue with 1 order' })).toBeEnabled());

    await user.click(screen.getByRole('combobox', { name: 'Filter by store' }));
    await user.click(await screen.findByRole('option', { name: 'Branch Store' }));

    // The new store starts a fresh job: no carried-over selection, and the
    // search runs within the new store only.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue with 0 orders' })).toBeDisabled());
    await waitFor(() => expect(searchCourierInvoiceOrdersAction).toHaveBeenLastCalledWith({ query: '', storeId: 'store-2', page: 1 }));
  });

  it('passes the selected store into every batch load', async () => {
    const user = userEvent.setup();
    render(
      <CourierInvoiceBulkPrintDialog
        stores={[{ id: 'store-2', name: 'Branch Store' }]}
        settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
        defaultStoreId="store-2"
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Bulk print' }));
    expect(await screen.findAllByText('ORD-1')).toHaveLength(2);
    await user.click(screen.getAllByRole('checkbox', { name: 'Select order ORD-1' })[0]);
    await user.click(await screen.findByRole('button', { name: 'Continue with 1 order' }));

    await waitFor(() => expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalled());
    expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledWith({ orderIds: ['order-1'], storeId: 'store-2' });
  });
});
