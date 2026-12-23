import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Tabs } from '@/components/ui/tabs';
import { OrderDetailFinancialTab } from '@/features/orders/ui/components/order-detail-financial-tab';
import type { OrderDetailTabProps } from '@/features/orders/ui/components/order-detail-tab-props';
import { computeOrderFinancials } from '@/features/financials/shared';
import { dec } from '@/lib/money';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => cleanup());

function financialProps(overrides: Record<string, unknown> = {}) {
  const order = {
    id: 'order-1',
    code: 'ORD-001',
    version: 1,
    status: 'DELIVERED',
    settlementStatus: 'UNSETTLED',
    channel: 'FACEBOOK',
    isExchange: false,
    originalOrderId: null,
    grossAmount: '1000.00',
    lineDiscountTotal: '100.00',
    orderDiscountType: null,
    orderDiscountAmount: '0.00',
    orderDiscountValue: null,
    deliveryCharge: '60.00',
    collectable: { amount: '960.00' },
    collections: [],
    charges: [],
    refunds: [],
    lines: [],
    exchangeLinksAsNew: [],
    paymentAssociations: [],
    store: { id: 'store-1', name: 'Main' },
    ...((overrides.order as Record<string, unknown>) ?? {}),
  };
  const financials = computeOrderFinancials({
    id: 'order-1',
    channel: 'FACEBOOK',
    isExchange: false,
    originalOrderId: null,
    collectable: '960.00',
    collections: [],
    charges: [],
    refunds: [],
    lines: [],
    exchangeLinks: [],
  });
  return {
    order,
    isCancelledExchange: false,
    showCosts: true,
    can: () => false,
    returns: { paid: dec('0'), refundable: dec('0'), canRefund: false },
    refundPanelEntries: [],
    codDue: '960.00',
    financials,
    dispatchedCost: dec('0'),
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'order')),
  } as unknown as OrderDetailTabProps;
}

function renderTab(props: OrderDetailTabProps) {
  return render(
    <Tabs value="financial-summary">
      <OrderDetailFinancialTab {...props} />
    </Tabs>,
  );
}

describe('financial summary — settlement status', () => {
  it('shows a clearly labelled Settlement status value inside the Financial summary', () => {
    renderTab(financialProps());
    expect(screen.getByText('Settlement status')).toBeInTheDocument();
    expect(screen.getByText('Unsettled')).toBeInTheDocument();
    // The financial calculations are untouched.
    expect(screen.getByText('Order economics')).toBeInTheDocument();
    expect(screen.getByText('Collections, charges & refunds')).toBeInTheDocument();
    expect(screen.getByText('Profit / loss')).toBeInTheDocument();
  });

  it('shows the settled value when the order is settled', () => {
    renderTab(financialProps({ order: { settlementStatus: 'SETTLED' } }));
    expect(screen.getByText('Settlement status')).toBeInTheDocument();
    expect(screen.getByText('Settled')).toBeInTheDocument();
  });

  it('shows the not-applicable value for a counter sale', () => {
    renderTab(financialProps({ order: { settlementStatus: 'NOT_APPLICABLE', channel: 'IN_STORE' } }));
    expect(screen.getByText('Settlement status')).toBeInTheDocument();
    expect(screen.getByText('NOT Applicable')).toBeInTheDocument();
    // A counter sale has no courier payment note.
    expect(screen.queryByText(/Not yet matched to a courier payment/)).not.toBeInTheDocument();
  });

  it('keeps the settlement note for an unsettled order with no courier payment match', () => {
    renderTab(financialProps());
    expect(screen.getByText('Settlement status')).toBeInTheDocument();
    expect(screen.getByText(/Not yet matched to a courier payment/)).toBeInTheDocument();
  });
});
