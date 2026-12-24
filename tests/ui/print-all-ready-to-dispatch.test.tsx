import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PrintAllReadyToDispatch } from '@/features/pos/ui/components/print-all-ready-to-dispatch';
import { assembleOrderedRows, printAllVisible } from '@/features/pos/domain/courier-label-print-all';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';

const printDocumentMock = vi.fn<(job: unknown) => Promise<void>>(async () => {});

vi.mock('@/features/pos/ui/components/printing/print-document', () => ({
  printDocument: (job: unknown) => printDocumentMock(job as never),
  printDocumentChunked: (job: unknown) => printDocumentMock(job as never),
}));

type ChunkedJobPage = { props: { label: { id: string; pages: unknown[] } } };
/** Labels of a chunked courier-label print job, in print order. */
function labelsFromJob(job: unknown): { id: string; pages: unknown[] }[] {
  const labels: { id: string; pages: unknown[] }[] = [];
  for (const page of (job as { pages: ChunkedJobPage[] }).pages) {
    const label = page.props.label;
    if (labels.length === 0 || labels[labels.length - 1]!.id !== label.id) labels.push(label);
  }
  return labels;
}


const listIdsAction = vi.fn();
const loadBatchAction = vi.fn();

vi.mock('@/features/pos/server/actions', () => ({
  listPrintAllReadyToDispatchIdsAction: (input: unknown) => listIdsAction(input),
  loadCourierInvoicePrintBatchAction: (input: unknown) => loadBatchAction(input),
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));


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
    items: [{ sku: `SKU-${id}`, quantity: 1, unitPrice: '500.00', lineTotal: '500.00' }],
  };
}

function renderPrintAll(overrides: Partial<ComponentProps<typeof PrintAllReadyToDispatch>> = {}) {
  return render(
    <PrintAllReadyToDispatch
      storeId="store-1"
      settings={DEFAULT_PRINTING_SETTINGS.courierLabel}
      eligibleCount={3}
      excludedCount={1}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('Print all (Ready to dispatch)', () => {
  it('is a pure visibility rule: one exact status filter, one store, printing permission', () => {
    const base = { isAllStores: false, hasPrintPermission: true };
    expect(printAllVisible({ ...base, statusFilters: ['READY_TO_DISPATCH'] })).toBe(true);
    expect(printAllVisible({ ...base, statusFilters: ['READY_TO_DISPATCH', 'CONFIRMED'] })).toBe(false);
    expect(printAllVisible({ ...base, statusFilters: [] })).toBe(false);
    expect(printAllVisible({ ...base, statusFilters: ['CONFIRMED'] })).toBe(false);
    expect(printAllVisible({ ...base, statusFilters: ['READY_TO_DISPATCH'], isAllStores: true })).toBe(false);
    expect(printAllVisible({ ...base, statusFilters: ['READY_TO_DISPATCH'], hasPrintPermission: false })).toBe(false);
  });

  it('hides entirely when nothing is eligible', () => {
    renderPrintAll({ eligibleCount: 0 });
    expect(screen.queryByRole('button', { name: /Print all/ })).not.toBeInTheDocument();
  });

  it('walks the complete server-side set and prints only after every label is ready, in selection order', async () => {
    const user = userEvent.setup();
    const ids = Array.from({ length: 30 }, (_, index) => `order-${String(index + 1).padStart(2, '0')}`);
    // The server selection arrives as two deterministic pages.
    listIdsAction.mockImplementation(async (input: { cursor: { id: string } | null }) =>
      input.cursor === null
        ? { ok: true, data: { ids: ids.slice(0, 20), nextCursor: { createdAt: '2026-12-01T00:00:00.000Z', id: ids[19] } } }
        : { ok: true, data: { ids: ids.slice(20), nextCursor: null } },
    );
    // The first batch resolves last; printed order must still follow the ids.
    let resolveFirstBatch: (() => void) | null = null;
    loadBatchAction.mockImplementation((input: { orderIds: string[]; storeId: string }) => {
      expect(input.storeId).toBe('store-1');
      const rows = input.orderIds.map(printRow);
      if (input.orderIds[0] === 'order-01') {
        return new Promise((resolve) => {
          resolveFirstBatch = () => resolve({ ok: true, data: rows });
        });
      }
      return Promise.resolve({ ok: true, data: rows });
    });

    renderPrintAll({ eligibleCount: 30, excludedCount: 2 });
    await user.click(screen.getByRole('button', { name: 'Print all (30)' }));

    // Both id pages are walked before any label loading.
    await waitFor(() => expect(listIdsAction).toHaveBeenCalledTimes(2));
    expect(listIdsAction.mock.calls[0]![0]).toMatchObject({ storeId: 'store-1', cursor: null });
    expect(listIdsAction.mock.calls[1]![0]).toMatchObject({ storeId: 'store-1', cursor: { id: ids[19] } });

    // Two bounded batches of 25 and 5.
    await waitFor(() => expect(loadBatchAction).toHaveBeenCalledTimes(2));
    const requested = loadBatchAction.mock.calls.map((call) => (call[0] as { orderIds: string[] }).orderIds);
    expect(requested.map((batch) => batch.length)).toEqual([25, 5]);
    expect(requested.flat()).toEqual(ids);

    // Eligibility accounting is visible up front.
    const summary = screen.getByTestId('print-all-summary');
    expect(summary).toHaveTextContent('Eligible: 30');
    expect(summary).toHaveTextContent('Excluded (no active saved consignment ID): 2');

    // Nothing prints while a batch is missing.
    await waitFor(() => expect(resolveFirstBatch).not.toBeNull());
    const printButton = screen.getByTestId('print-all-labels');
    expect(printButton).toBeDisabled();
    expect(printDocumentMock).not.toHaveBeenCalled();

    resolveFirstBatch!();
    await waitFor(() => expect(printButton).toBeEnabled(), { timeout: 10_000 });
    expect(printButton).toHaveTextContent('Print 30 labels');
    // Enabling the button never prints by itself.
    expect(printDocumentMock).not.toHaveBeenCalled();

    await user.click(printButton);
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    const labels = labelsFromJob(printDocumentMock.mock.calls[0]![0]);
    // Deterministic selection order — never batch completion order.
    expect(labels.map((label) => label.id)).toEqual(ids);
  });

  it('blocks printing on load failures and recovers only by retry or explicit visible exclusion', async () => {
    const user = userEvent.setup();
    listIdsAction.mockResolvedValue({ ok: true, data: { ids: ['order-1', 'order-2', 'order-3'], nextCursor: null } });
    loadBatchAction.mockImplementation(async (input: { orderIds: string[] }) => {
      if (input.orderIds.includes('order-2')) {
        return input.orderIds.length > 1
          ? { ok: false, error: 'One or more selected orders are no longer eligible.' }
          : { ok: false, error: 'ORD-order-2 is no longer eligible for courier-label printing.' };
      }
      return { ok: true, data: input.orderIds.map(printRow) };
    });

    renderPrintAll();
    await user.click(screen.getByRole('button', { name: 'Print all (3)' }));

    const failures = await screen.findByTestId('print-all-load-failures');
    expect(failures).toHaveTextContent('1 of 3 orders could not be loaded');
    expect(failures).toHaveTextContent('order-2: ORD-order-2 is no longer eligible for courier-label printing.');
    expect(screen.getByTestId('print-all-labels')).toBeDisabled();
    expect(printDocumentMock).not.toHaveBeenCalled();

    // Recovery prints nothing incomplete: exclusion is explicit and counted.
    await user.click(screen.getByRole('button', { name: 'Exclude them and keep the rest' }));
    const summary = screen.getByTestId('print-all-summary');
    expect(summary).toHaveTextContent('Excluded from this job after load failures: 1');
    const printButton = screen.getByTestId('print-all-labels');
    await waitFor(() => expect(printButton).toBeEnabled());
    expect(printButton).toHaveTextContent('Print 2 labels');
    await user.click(printButton);
    await waitFor(() => expect(printDocumentMock).toHaveBeenCalledTimes(1));
    const labels = labelsFromJob(printDocumentMock.mock.calls[0]![0]);
    expect(labels.map((label) => label.id)).toEqual(['order-1', 'order-3']);
  });

  it('keeps the job blocked until a retry loads the failed order', async () => {
    const user = userEvent.setup();
    listIdsAction.mockResolvedValue({ ok: true, data: { ids: ['order-1', 'order-2'], nextCursor: null } });
    loadBatchAction.mockImplementation(async (input: { orderIds: string[] }) => {
      if (input.orderIds.includes('order-2')) {
        return { ok: false, error: 'One or more selected orders are no longer eligible.' };
      }
      return { ok: true, data: input.orderIds.map(printRow) };
    });

    renderPrintAll({ eligibleCount: 2, excludedCount: 0 });
    await user.click(screen.getByRole('button', { name: 'Print all (2)' }));

    await screen.findByTestId('print-all-load-failures');
    expect(screen.getByTestId('print-all-labels')).toBeDisabled();

    // After the transient fault clears, retry loads only the failed order.
    loadBatchAction.mockImplementation(async (input: { orderIds: string[] }) => ({
      ok: true,
      data: input.orderIds.map(printRow),
    }));
    await user.click(screen.getByRole('button', { name: 'Retry failed orders' }));
    const printButton = screen.getByTestId('print-all-labels');
    await waitFor(() => expect(printButton).toBeEnabled());
    expect(printButton).toHaveTextContent('Print 2 labels');
  });

  it('assembles rows strictly in id order regardless of map insertion order', () => {
    const rowsById = new Map([
      ['c', { id: 'c' }],
      ['a', { id: 'a' }],
      ['b', { id: 'b' }],
    ]);
    expect(assembleOrderedRows(['a', 'b', 'c'], rowsById).map((row) => row.id)).toEqual(['a', 'b', 'c']);
    // Missing ids are skipped for the caller's failure accounting — never invented.
    expect(assembleOrderedRows(['a', 'missing', 'c'], rowsById).map((row) => row.id)).toEqual(['a', 'c']);
  });
});

describe('Print all on a phone (mobile crash regression)', () => {
  const desktopMatchMedia = window.matchMedia;

  afterEach(() => {
    window.matchMedia = desktopMatchMedia;
  });

  it('renders with eligible orders at a phone viewport without crashing the page', async () => {
    /*
     * Root cause of the Orders page mobile crash: this component mounts its
     * ResponsiveDialog (and therefore the mobile DraggableBottomSheet) even
     * while closed. With a default height outside 0.4–0.8 the sheet threw a
     * RangeError during render and took the whole Orders page down whenever
     * the Ready-to-dispatch filter was active on a phone.
     */
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 767px'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    renderPrintAll({ eligibleCount: 3, excludedCount: 1 });

    // Let the mobile breakpoint effect land — the crash happened on this render.
    const button = await screen.findByRole('button', { name: 'Print all (3)' });
    expect(button).toBeInTheDocument();
  });
});
