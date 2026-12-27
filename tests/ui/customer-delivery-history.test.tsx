import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomerPanel } from '@/features/orders/ui/components/customer-panel';
import type { PhoneDeliveryHistory } from '@/features/orders/application/queries/phone-delivery-history';

/*
 * The delivery-history check in order entry: automatic for a number the user
 * ENTERS on a new order, never for a number merely displayed (editing), never
 * duplicated for the same canonical number, never stale, and always separate
 * Steadfast-vs-our-system signals with nulls shown as unknown — not zero.
 */
const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  search: vi.fn(),
  history: vi.fn(),
}));

vi.mock('@/features/customers/server/actions', () => ({
  lookupCustomersAction: mocks.lookup,
  searchCustomersAction: mocks.search,
}));

vi.mock('@/features/orders/server/actions', () => ({
  checkOrderPhoneDeliveryHistoryAction: mocks.history,
}));

const okResult = (overrides: Partial<PhoneDeliveryHistory> = {}): PhoneDeliveryHistory => ({
  phone: '01712345678',
  steadfast: {
    state: 'ok',
    deliveryRatio: 92,
    cancellationRatio: 7,
    volumeBand: 'high',
    volumeRange: '50+',
    deliveredCount: 58,
    cancelledCount: 5,
    totalReports: 4,
    fraudCategories: [
      { code: 'no_response', count: 3 },
      { code: 'refused', count: 1 },
    ],
    doubtfulReports: true,
  },
  bms: { totalOrders: 12, delivered: 9, cancelled: 2, inProgress: 1, otherTerminal: 0, deliveryRatioPct: 82 },
  ...overrides,
});

function Harness({ initialPhone = '', check = true, storeId = 'store-1' }: { initialPhone?: string; check?: boolean; storeId?: string | null }) {
  const [phone, setPhone] = React.useState(initialPhone);
  return (
    <CustomerPanel
      name=""
      phone={phone}
      altPhone=""
      address=""
      district=""
      upazila=""
      note=""
      errors={{}}
      onChange={(field, value) => {
        if (field === 'customerPhone') setPhone(value);
      }}
      onPick={() => undefined}
      customerId={null}
      selectedCustomer={null}
      onClearCustomer={() => undefined}
      saveCustomer
      onSaveCustomerChange={() => undefined}
      storeId={storeId}
      checkDeliveryHistory={check}
    />
  );
}

const phoneInput = () => document.querySelector<HTMLInputElement>('#customerPhone')!;
const sleep = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

beforeEach(() => {
  mocks.lookup.mockResolvedValue({ ok: true, data: [] });
  mocks.search.mockResolvedValue({ ok: true, data: [] });
  mocks.history.mockResolvedValue({ ok: true, data: okResult() });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('delivery history in the customer panel', () => {
  it('checks automatically once a valid number is entered and shows both histories separately', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(phoneInput(), '01712345678');

    await waitFor(() => expect(mocks.history).toHaveBeenCalledTimes(1));
    expect(mocks.history).toHaveBeenCalledWith({ storeId: 'store-1', phone: '01712345678' });

    expect(await screen.findByText(/Delivered:/)).toBeInTheDocument();
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(screen.getByText('7%')).toBeInTheDocument();
    // The bar uses the real values without forcing a 100% total.
    const bar = screen.getByRole('img', { name: /Delivered 92 percent, cancelled 7 percent/ });
    expect(bar.children[0]).toHaveStyle({ width: '92%' });
    expect(bar.children[1]).toHaveStyle({ width: '7%' });
    expect(screen.getByText(/Volume:/)).toBeInTheDocument();
    expect(screen.getByText(/High/)).toBeInTheDocument();
    expect(screen.getByText(/50\+ parcels/)).toBeInTheDocument();
    expect(screen.getByText(/No response: 3/)).toBeInTheDocument();
    expect(screen.getByText(/Refused: 1/)).toBeInTheDocument();
    expect(screen.getByText(/not confirmed fraud findings/)).toBeInTheDocument();
    // Our own record is a clearly separate section with its own ratio.
    expect(screen.getByText('Our system')).toBeInTheDocument();
    expect(screen.getByText(/82%/)).toBeInTheDocument();
    expect(screen.getByText(/12 orders/)).toBeInTheDocument();
  });

  it('does not call for a number that is merely displayed (prefilled/editing)', async () => {
    render(<Harness initialPhone="01712345678" />);
    await sleep(600);
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('does not call when the check is disabled, even after typing', async () => {
    const user = userEvent.setup();
    render(<Harness check={false} />);
    await user.type(phoneInput(), '01712345678');
    await sleep(600);
    expect(mocks.history).not.toHaveBeenCalled();
  });

  it('does not call for incomplete numbers, then calls when completed', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(phoneInput(), '01712');
    await sleep(500);
    expect(mocks.history).not.toHaveBeenCalled();
    await user.type(phoneInput(), '345678');
    await waitFor(() => expect(mocks.history).toHaveBeenCalledTimes(1));
  });

  it('calls once per canonical number: reformatting does not re-check', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(phoneInput(), '01712345678');
    await waitFor(() => expect(mocks.history).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Delivered:/)).toBeInTheDocument();

    await user.clear(phoneInput());
    await user.type(phoneInput(), '+8801712345678');
    await sleep(600);
    expect(mocks.history).toHaveBeenCalledTimes(1);
  });

  it('never shows a stale result for an older number', async () => {
    const user = userEvent.setup();
    const deferreds: Array<{ resolve: (value: unknown) => void }> = [];
    mocks.history.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferreds.push({ resolve });
        }),
    );
    render(<Harness />);
    await user.type(phoneInput(), '01712345678');
    await waitFor(() => expect(deferreds).toHaveLength(1));

    await user.clear(phoneInput());
    await user.type(phoneInput(), '01812345678');
    await waitFor(() => expect(deferreds).toHaveLength(2));

    // The newer number resolves first...
    await act(async () => {
      deferreds[1]!.resolve({ ok: true, data: okResult({ phone: '01812345678', steadfast: { state: 'ok', deliveryRatio: 55, cancellationRatio: 45, volumeBand: 'low', volumeRange: '3', deliveredCount: null, cancelledCount: null, totalReports: 0, fraudCategories: [], doubtfulReports: false } }) });
    });
    expect(await screen.findByText('55%')).toBeInTheDocument();

    // ...then the stale older response arrives and must be ignored.
    await act(async () => {
      deferreds[0]!.resolve({ ok: true, data: okResult() });
    });
    await sleep(100);
    expect(screen.getByText('55%')).toBeInTheDocument();
    expect(screen.queryByText('92%')).not.toBeInTheDocument();
  });

  it('shows delivery history even when no local customer profile exists', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(phoneInput(), '01912345678');
    expect(await screen.findByText(/No saved customer/)).toBeInTheDocument();
    expect(await screen.findByText('Steadfast delivery history')).toBeInTheDocument();
    expect(screen.getByText(/Delivered:/)).toBeInTheDocument();
  });

  it('renders null ratios as no completed history — never 0%', async () => {
    const user = userEvent.setup();
    mocks.history.mockResolvedValue({
      ok: true,
      data: okResult({
        steadfast: { state: 'ok', deliveryRatio: null, cancellationRatio: null, volumeBand: 'none', volumeRange: null, deliveredCount: null, cancelledCount: null, totalReports: 0, fraudCategories: [], doubtfulReports: false },
        bms: { totalOrders: 0, delivered: 0, cancelled: 0, inProgress: 0, otherTerminal: 0, deliveryRatioPct: null },
      }),
    });
    render(<Harness />);
    await user.type(phoneInput(), '01712345678');
    expect(await screen.findByText(/No completed parcel history on Steadfast/)).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
    expect(screen.getByText(/No orders recorded for this number in our system/)).toBeInTheDocument();
  });

  it('explains rate limiting without a retry, and offers retry after a temporary failure', async () => {
    const user = userEvent.setup();
    mocks.history.mockResolvedValue({
      ok: true,
      data: okResult({ steadfast: { state: 'rate-limited', message: 'Steadfast checking limit reached for now. Try again later.' } }),
    });
    const { unmount } = render(<Harness />);
    await user.type(phoneInput(), '01712345678');
    expect(await screen.findByText(/checking limit reached/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    unmount();

    mocks.history.mockReset();
    mocks.history
      .mockResolvedValueOnce({ ok: false, error: 'Network down' })
      .mockResolvedValue({ ok: true, data: okResult() });
    render(<Harness />);
    await user.type(phoneInput(), '01712345678');
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/Delivered:/)).toBeInTheDocument();
    expect(mocks.history).toHaveBeenCalledTimes(2);
  });
});
