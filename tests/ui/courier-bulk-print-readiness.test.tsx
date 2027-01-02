import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/ui/components/courier-invoice-bulk-print-dialog';
import { COURIER_INVOICE_SELECTION_KEY } from '@/features/pos/domain/courier-invoice-selection';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

const printDocumentMock = vi.fn<(job: unknown) => Promise<void>>(async () => {});

/**
 * Simulates a transient barcode failure for one preparation pass: the failure
 * is injected, then cleared, and the dialog's "Retry preparation" must recover.
 */
const barcodeState = vi.hoisted(() => ({ fail: false }));
vi.mock('@/features/pos/ui/components/print-documents/barcodes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/pos/ui/components/print-documents/barcodes')>();
  return {
    ...actual,
    renderCode128Svg: (value: string) =>
      barcodeState.fail
        ? { svg: null, modules: 0, moduleWidthMm: 0, warning: null, error: 'Temporary barcode failure.' }
        : actual.renderCode128Svg(value),
  };
});

vi.mock('@/features/pos/ui/components/printing/print-document', () => ({
  printDocument: (job: unknown) => printDocumentMock(job as never),
  printDocumentChunked: (job: unknown) => printDocumentMock(job as never),
}));

type ChunkedJobPage = { props: { label: { id: string; pages: unknown[] } } };
type ChunkedJob = { title: string; pageCss: string; pages: ChunkedJobPage[] };
/** Labels of a chunked courier-label print job, in print order. */
function labelsFromJob(job: unknown): { id: string; pages: unknown[] }[] {
  const labels: { id: string; pages: unknown[] }[] = [];
  for (const page of (job as ChunkedJob).pages) {
    const label = page.props.label;
    if (labels.length === 0 || labels[labels.length - 1]!.id !== label.id) labels.push(label);
  }
  return labels;
}


const searchCourierInvoiceOrdersAction = vi.fn();
const loadCourierInvoicePrintBatchAction = vi.fn();

vi.mock('@/features/pos/server/actions', () => ({
  searchCourierInvoiceOrdersAction: (input: unknown) => searchCourierInvoiceOrdersAction(input),
  loadCourierInvoicePrintBatchAction: (input: unknown) => loadCourierInvoicePrintBatchAction(input),
  // The server resolves the selection into the canonical sequence; these
  // tests pin the readiness UX, so the identity order keeps them stable.
  orderCourierLabelPrintIdsAction: async (input: { orderIds: string[] }) => ({ ok: true, data: [...input.orderIds] }),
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
    bookedAt: '2026-12-18T04:30:00.000Z',
    items: [
      { sku: 'SHOE-RED-42', quantity: 2, unitPrice: '900.00', lineTotal: '1800.00' },
      { sku: 'BAG-BLK-01', quantity: 1, unitPrice: '500.00', lineTotal: '500.00' },
    ],
  };
}

function renderDialog() {
  return render(
    <CourierInvoiceBulkPrintDialog
      stores={[{ id: 'store-1', name: 'Main Store' }]}
      settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
      defaultStoreId="store-1"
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
  barcodeState.fail = false;
  window.sessionStorage.clear();
  searchCourierInvoiceOrdersAction.mockResolvedValue({ ok: false, error: 'not used' });
});

afterEach(() => cleanup());

describe('bulk courier printing', () => {
  it('loads every selected order once, keeps the selection order, and prints all labels', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids: ['order-1', 'order-2'] }));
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
    expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledWith({ orderIds: ['order-1', 'order-2'], storeId: 'store-1' });

    const printButton = screen.getByRole('button', { name: /Print 2 labels/ });
    await waitFor(() => expect(printButton).toBeEnabled());
    await user.click(printButton);

    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const job = printDocumentMock.mock.calls[0]![0] as unknown as { title: string; pageCss: string };
    const labels = labelsFromJob(job);
    expect(labels.map((label) => label.id)).toEqual(['order-1', 'order-2']);
    expect(job.pageCss).toContain('@page');
    expect(job.pageCss).toContain('100mm 50mm');
  });

  it('splits a large job into ordered batches and only prints when every label is ready', async () => {
    const user = userEvent.setup();
    const ids = Array.from({ length: 60 }, (_, index) => `order-${index + 1}`);
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids }));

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

  it('names the failed order, keeps the selection and prints after a successful retry', async () => {
    const user = userEvent.setup();
    const ids = ['order-1', 'order-2', 'order-3'];
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids }));
    loadCourierInvoicePrintBatchAction.mockImplementation(async (input: { orderIds: string[] }) => {
      if (input.orderIds.includes('order-2')) {
        // The batch fails, and so does the per-order isolation request that
        // identifies *which* document is affected.
        return input.orderIds.length > 1
          ? { ok: false, error: 'One or more selected orders are no longer eligible.' }
          : { ok: false, error: 'ORD-2 is no longer eligible for courier-label printing.' };
      }
      return { ok: true, data: input.orderIds.map(printRow) };
    });

    renderDialog();
    await openDialog(user);
    const start = await screen.findByRole('button', { name: 'Continue with 3 orders' });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    // The job stays in the preview: identified, blocked, nothing printed.
    expect(await screen.findByRole('heading', { name: 'Courier label preview' })).toBeInTheDocument();
    const failures = await screen.findByTestId('bulk-load-failures');
    expect(failures).toHaveTextContent('1 of 3 orders could not be loaded');
    expect(failures).toHaveTextContent('order-2: ORD-2 is no longer eligible for courier-label printing.');
    expect(screen.getByTestId('print-bulk-labels')).toBeDisabled();
    expect(printDocumentMock).not.toHaveBeenCalled();

    // The selection is intact and the two healthy orders stay loaded.
    await waitFor(() => expect(screen.getByText(/3 orders selected/)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/2\/3 loaded/)).toBeInTheDocument());

    // Retry only the failed document; already loaded rows are kept.
    loadCourierInvoicePrintBatchAction.mockImplementation(async (input: { orderIds: string[] }) => ({
      ok: true,
      data: input.orderIds.map(printRow),
    }));
    await user.click(screen.getByRole('button', { name: /Retry failed orders/ }));
    await waitFor(() => expect(screen.getByTestId('print-bulk-labels')).toBeEnabled());
    await user.click(screen.getByTestId('print-bulk-labels'));

    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const labels = labelsFromJob(printDocumentMock.mock.calls[0]![0]);
    expect(labels.map((label) => label.id)).toEqual(ids);
  });

  it('blocks printing while a barcode cannot be prepared and recovers on retry', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids: ['order-1'] }));
    loadCourierInvoicePrintBatchAction.mockResolvedValue({ ok: true, data: [printRow('order-1')] });

    barcodeState.fail = true;
    renderDialog();
    await openDialog(user);
    const start = await screen.findByRole('button', { name: 'Continue with 1 order' });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    // Preparation failed for exactly one document: it is named, printing is
    // blocked, and the selection is not lost.
    const errors = await screen.findByTestId('bulk-preparation-errors');
    expect(errors).toHaveTextContent('ORD-order-1: Temporary barcode failure.');
    expect(screen.getByTestId('print-bulk-labels')).toBeDisabled();
    expect(screen.getByText(/1 order selected/)).toBeInTheDocument();
    expect(printDocumentMock).not.toHaveBeenCalled();

    // The failure clears (a transient fault), retry re-runs the pass.
    barcodeState.fail = false;
    await user.click(screen.getByRole('button', { name: 'Retry preparation' }));
    await waitFor(() => expect(screen.getByTestId('print-bulk-labels')).toBeEnabled(), { timeout: 5000 });
    await user.click(screen.getByTestId('print-bulk-labels'));
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const labels = labelsFromJob(printDocumentMock.mock.calls[0]![0]);
    expect(labels.map((label) => label.id)).toEqual(['order-1']);
  });

  it('bulk prints 105 orders in selection order with no truncation', async () => {
    const user = userEvent.setup();
    const ids = Array.from({ length: 105 }, (_, index) => `order-${String(index + 1).padStart(3, '0')}`);
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids }));

    // Realistic variety: long addresses, many line items (continuation pages),
    // barcodes on every label.
    loadCourierInvoicePrintBatchAction.mockImplementation(async (input: { orderIds: string[] }) => ({
      ok: true,
      data: input.orderIds.map((id, index) => ({
        ...printRow(id),
        customerAddress:
          index % 7 === 0
            ? 'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division, Bangladesh'
            : printRow(id).customerAddress,
        items:
          index % 13 === 0
            ? Array.from({ length: 30 }, (_, item) => ({ sku: `SKU-${item + 1}-ABCDEFGHIJ`, quantity: item + 1, unitPrice: '600.00', lineTotal: `${(item + 1) * 600}.00` }))
            : printRow(id).items,
      })),
    }));

    renderDialog();
    await openDialog(user);
    const start = await screen.findByRole('button', { name: 'Continue with 105 orders' });
    await waitFor(() => expect(start).toBeEnabled());
    await user.click(start);

    expect(await screen.findByRole('heading', { name: 'Courier label preview' })).toBeInTheDocument();

    // Five internal batches of 25/25/25/25/5 — a transport detail, not a limit.
    await waitFor(() => expect(loadCourierInvoicePrintBatchAction).toHaveBeenCalledTimes(5));
    const requested = loadCourierInvoicePrintBatchAction.mock.calls.map(
      (call) => (call[0] as { orderIds: string[] }).orderIds,
    );
    expect(requested.map((batch) => batch.length)).toEqual([25, 25, 25, 25, 5]);
    expect(requested.flat()).toEqual(ids);

    // Total selected count and preparation progress are visible.
    const progress = screen.getByTestId('bulk-progress');
    expect(progress).toHaveAttribute('aria-valuemax', '105');
    await waitFor(() => expect(screen.getByText(/105 orders selected/)).toBeInTheDocument());

    // Nothing prints until every label is prepared.
    const printButton = screen.getByTestId('print-bulk-labels');
    expect(printButton).toBeDisabled();
    expect(printDocumentMock).not.toHaveBeenCalled();
    await waitFor(() => expect(printButton).toBeEnabled(), { timeout: 10_000 });
    expect(printButton).toHaveTextContent('Print 105 labels');
    expect(progress).toHaveAttribute('aria-valuenow', '105');

    await user.click(printButton);
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1), { timeout: 10_000 });

    const labels = labelsFromJob(printDocumentMock.mock.calls[0]![0]);
    // Every document, in the order the user selected them — no skips, no dupes.
    expect(labels).toHaveLength(105);
    expect(labels.map((label) => label.id)).toEqual(ids);
    // Continuation pages are produced instead of dropping overflow items.
    expect(labels.filter((label) => label.pages.length > 1).length).toBeGreaterThan(0);
  });

  it('shows long recipient data without blocking the print once preparation completes', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify({ storeId: 'store-1', ids: ['order-9'] }));
    const longRow = {
      ...printRow('order-9'),
      customerName: 'Mohammad Abdur Rahman Chowdhury Talukder Ahmed Siddique',
      customerAddress:
        'Flat 9-B, Rahman Tower, Holding 147/2, Ward 12, Sutrapur Bazar Road, Near Govt. High School, Bogura Sadar, Rajshahi Division, Bangladesh',
      items: Array.from({ length: 18 }, (_, index) => ({ sku: `LONG-SKU-${index + 1}-ABCDEFGHIJ`, quantity: index + 1, unitPrice: '600.00', lineTotal: `${(index + 1) * 600}.00` })),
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
    const job = printDocumentMock.mock.calls[0]![0];
    const labels = labelsFromJob(job);
    expect(labels).toHaveLength(1);
    // Overflow items continue on extra pages instead of being dropped.
    expect(labels[0]!.pages.length).toBeGreaterThan(1);
  });
});
