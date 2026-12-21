import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/ui/components/courier-invoice-bulk-print-dialog';
import { COURIER_INVOICE_SELECTION_KEY } from '@/features/pos/domain/courier-invoice-selection';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

const printDocumentMock = vi.fn<(job: unknown) => Promise<void>>(async () => {});

vi.mock('@/features/pos/ui/components/printing/print-document', () => ({
  printDocument: (job: unknown) => printDocumentMock(job as never),
}));

type TypedLabelSheetProps = { labels: { id: string; pages: unknown[] }[] };

const searchCourierInvoiceOrdersAction = vi.fn();
const loadCourierInvoicePrintBatchAction = vi.fn();

vi.mock('@/features/pos/server/actions', () => ({
  searchCourierInvoiceOrdersAction: (input: unknown) => searchCourierInvoiceOrdersAction(input),
  loadCourierInvoicePrintBatchAction: (input: unknown) => loadCourierInvoicePrintBatchAction(input),
}));

function printRow(id: string): CourierInvoicePrintRow {
  return {
    id,
    code: `ORD-${id}`,
    status: 'READY_TO_DISPATCH',
    storeName: 'Main Store',
    brandName: 'BMS',
    customerName: 'Rahima Begum',
    customerPhone: '01711223344',
    customerAddress: 'House 12, Road 4, Bogura Sadar, Rajshahi',
    courierName: 'Steadfast',
    consignmentId: `CN-${id}`,
    codAmount: '1000.00',
    items: [
      { sku: 'SHOE-RED-42', quantity: 2 },
      { sku: 'BAG-BLK-01', quantity: 1 },
    ],
  };
}

function renderDialog() {
  return render(
    <CourierInvoiceBulkPrintDialog
      stores={[{ id: 'store-1', name: 'Main Store' }]}
      settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
    />,
  );
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  const open = screen.getByRole('button', { name: 'Bulk print' });
  await waitFor(() => expect(open).toBeEnabled());
  await user.click(open);
  await screen.findByRole('heading', { name: 'Select ready-to-dispatch orders' });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  searchCourierInvoiceOrdersAction.mockResolvedValue({ ok: false, error: 'not used' });
});

afterEach(() => cleanup());

describe('bulk courier printing', () => {
  it('loads every selected order once, keeps the selection order, and prints all labels', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify(['order-1', 'order-2']));
    loadCourierInvoicePrintBatchAction.mockResolvedValue({
      ok: true,
      data: [printRow('order-1'), printRow('order-2')],
    });

    renderDialog();
    await openDialog(user);
    const start = await screen.findByRole('button', { name: 'Continue with 2 orders' });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    expect(await screen.findByRole('heading', { name: 'Courier label preview' })).toBeInTheDocument();

    // One batch request for both orders, in the order they were selected.
    await waitFor(() => expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledTimes(1));
    expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledWith({ orderIds: ['order-1', 'order-2'] });

    const printButton = screen.getByRole('button', { name: /Print 2 labels/ });
    await waitFor(() => expect(printButton).toBeEnabled());
    await user.click(printButton);

    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const job = printDocumentMock.mock.calls[0]![0] as unknown as {
      node: { props: TypedLabelSheetProps };
      title: string;
      pageCss: string;
    };
    const labels = job.node.props.labels;
    expect(labels.map((label) => label.id)).toEqual(['order-1', 'order-2']);
    expect(job.pageCss).toContain('@page');
    expect(job.pageCss).toContain('100mm 50mm');
  });

  it('splits a large job into ordered batches and only prints when every label is ready', async () => {
    const user = userEvent.setup();
    const ids = Array.from({ length: 60 }, (_, index) => `order-${index + 1}`);
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify(ids));

    // The second and third batches resolve before the first one, which must not
    // reorder the printed labels.
    let resolveFirstBatch: (() => void) | null = null;
    loadCourierInvoicePrintBatchAction.mockImplementation((input: { orderIds: string[] }) => {
      const rows = input.orderIds.map(printRow);
      if (input.orderIds[0] === 'order-1') {
        return new Promise((resolve) => {
          resolveFirstBatch = () => resolve({ ok: true, data: rows });
        });
      }
      return Promise.resolve({ ok: true, data: rows });
    });

    renderDialog();
    await openDialog(user);
    const startLarge = await screen.findByRole('button', { name: 'Continue with 60 orders' });
    await waitFor(() => expect(startLarge).toBeEnabled());
    await user.click(startLarge);

    // Three batches of 25, 25 and 10; all are requested without waiting in turn.
    await waitFor(() => expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledTimes(3));
    const requested = loadCourierInvoicePrintBatchAction.mock.calls.map(
      (call) => (call[0] as { orderIds: string[] }).orderIds,
    );
    expect(requested.map((batch) => batch.length)).toEqual([25, 25, 10]);
    expect(requested.flat()).toEqual(ids);

    // Nothing is printable while the first batch is still missing.
    await waitFor(() => expect(resolveFirstBatch).not.toBeNull());
    const printButton = screen.getByTestId('print-bulk-labels');
    expect(printButton).toBeDisabled();
    expect(printDocumentMock).not.toHaveBeenCalled();

    resolveFirstBatch!();
    await waitFor(() => expect(printButton).toBeEnabled());
    expect(printButton).toHaveTextContent('Print 60 labels');
    // Enabling the button never prints by itself.
    expect(printDocumentMock).not.toHaveBeenCalled();
  });

  it('never prints a partial batch when one order fails to load', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify(['order-1', 'order-2']));
    loadCourierInvoicePrintBatchAction.mockResolvedValue({
      ok: false,
      error: 'ORD-2 is no longer ready to dispatch.',
    });

    renderDialog();
    await openDialog(user);
    const continueButton = await screen.findByRole('button', { name: 'Continue with 2 orders' });
    await waitFor(() => expect(continueButton).toBeEnabled());
    await user.click(continueButton);

    // Back to the selection step with a message, not a half-filled preview.
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Select ready-to-dispatch orders' })).toBeInTheDocument(),
    );
    expect(await screen.findByText('ORD-2 is no longer ready to dispatch.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Courier label preview' })).not.toBeInTheDocument();
    expect(printDocumentMock).not.toHaveBeenCalled();
  });

  it('shows long recipient data without blocking the print once preparation completes', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify(['order-9']));
    const longRow = {
      ...printRow('order-9'),
      customerName: 'Mohammad Abdur Rahman Chowdhury Talukder Ahmed Siddique',
      customerAddress:
        'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division, Bangladesh',
      items: Array.from({ length: 18 }, (_, index) => ({ sku: `LONG-SKU-${index + 1}-ABCDEFGHIJ`, quantity: index + 1 })),
    };
    loadCourierInvoicePrintBatchAction.mockResolvedValue({ ok: true, data: [longRow] });

    renderDialog();
    await openDialog(user);
    const start = await screen.findByRole('button', { name: 'Continue with 1 order' });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    const printButton = await screen.findByRole('button', { name: /Print 1 label/ });
    await waitFor(() => expect(printButton).toBeEnabled());
    await user.click(printButton);

    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const job = printDocumentMock.mock.calls[0]![0] as unknown as { node: { props: TypedLabelSheetProps } };
    expect(job.node.props.labels).toHaveLength(1);
    // Overflow items continue on extra pages instead of being dropped.
    expect(job.node.props.labels[0]!.pages.length).toBeGreaterThan(1);
  });
});
