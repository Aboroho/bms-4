import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrderCardGrid } from '@/features/orders/components/order-card-grid';
import type { OrderListCardData } from '@/features/orders/components/order-list-card-data';

const mocks = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/features/orders/actions', () => ({ changeOrderStatusAction: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function cardData(id: string, code: string): OrderListCardData {
  return {
    id,
    code,
    orderHref: `/orders/${id}`,
    orderDate: '13 Dec 2026',
    labels: [],
    storeName: 'Dhanmondi store',
    status: 'PENDING',
    isExchange: false,
    customerName: 'A customer with a long readable name',
    customerPhone: '01700000000',
    customerPhoneLabel: '01700-000000',
    location: 'An exceptionally long delivery location that wraps rather than overflows',
    collectableLabel: '৳12,500.00',
    actionTotal: '12500',
    quantityOutcomes: [{ label: 'Ready', quantity: 2 }, { label: 'Delivered', quantity: 1 }],
    courierStatus: 'NOT_BOOKED',
    courierProvider: 'Courier partner',
    consignmentId: 'CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001',
    trackingCode: 'TRACKING-CODE-THAT-IS-ALSO-VERY-LONG-001',
    warnings: ['Courier conflict needs attention'],
    canSelect: false,
    targets: [],
  };
}

function mockDesktopBreakpoint(matches: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: matches && query === '(min-width: 1280px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }) as unknown as MediaQueryList);
}

describe('order card grid', () => {
  it('renders a full-width mobile card without horizontal scrolling and keeps the arrow at the bottom', async () => {
    mockDesktopBreakpoint(false);
    const user = userEvent.setup();
    render(
      <OrderCardGrid
        items={[{
          id: 'order-1',
          data: {
            ...cardData('order-1', 'ORD-001'),
            holdUntil: '30 Dec 2099',
            labels: [{ id: 'label-1', text: 'Handle with care: extra-long label that should wrap on narrow screens', type: 'attention', source: 'MANUAL' }],
          },
          details: <p>Complete order line and delivery snapshot</p>,
        }]}
      />,
    );

    const article = screen.getByRole('article');
    const toggle = screen.getByRole('button', { name: 'Show details for ORD-001' });
    expect(article).toHaveClass('w-full', 'min-w-0');
    expect(article).not.toHaveClass('overflow-x-auto');
    expect(article.lastElementChild).toBe(toggle);
    expect(toggle).toHaveClass('w-full');
    expect(screen.getByText('CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001')).toHaveClass('break-all');
    expect(screen.getByText('An exceptionally long delivery location that wraps rather than overflows')).toHaveClass('break-words');
    expect(screen.getByText('Hold until')).toBeVisible();
    expect(screen.getByText('30 Dec 2099')).toBeVisible();
    expect(screen.getByText('Handle with care: extra-long label that should wrap on narrow screens')).toHaveClass('whitespace-normal', 'break-words');
    expect(screen.getByRole('link', { name: 'View' })).toBeVisible();

    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByRole('region', { name: 'Hide details for ORD-001' });
    expect(details).toHaveTextContent('Expanded order details');
    expect(details).toHaveTextContent('Complete order line and delivery snapshot');
    expect(details).toHaveClass('border-t-2', 'border-dashed');
    expect(article.lastElementChild).toBe(toggle);
  });

  it('uses the two-column desktop card at wide widths', async () => {
    mockDesktopBreakpoint(true);
    render(
      <OrderCardGrid
        items={[{
          id: 'order-2',
          data: cardData('order-2', 'ORD-002'),
          details: <p>Desktop expanded data</p>,
        }]}
      />,
    );

    const article = await waitFor(() => screen.getByRole('article'));
    expect(article).toHaveAttribute('data-order-list-card-ui', 'desktop');
    expect(article).toHaveClass('w-full', 'min-w-0');
    expect(article.firstElementChild).toHaveClass('grid-cols-2');
    expect(article).not.toHaveClass('overflow-x-auto');
    expect(screen.getByRole('button', { name: 'Show details for ORD-002' })).toBeInTheDocument();
    expect(screen.queryByText('Hold until')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Order labels')).not.toBeInTheDocument();
  });

  it('keeps one card expanded at a time and keeps summary controls separate', async () => {
    mockDesktopBreakpoint(false);
    const user = userEvent.setup();
    render(
      <OrderCardGrid
        items={[
          { id: 'order-1', data: cardData('order-1', 'ORD-001'), details: <p>First order details</p> },
          { id: 'order-2', data: cardData('order-2', 'ORD-002'), details: <p>Second order details</p> },
        ]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Show details for ORD-001' }));
    expect(screen.getByText('First order details')).toBeVisible();
    expect(screen.queryByText('Second order details')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show details for ORD-002' }));
    expect(screen.queryByText('First order details')).not.toBeInTheDocument();
    expect(screen.getByText('Second order details')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show details for ORD-001' })).toHaveAttribute('aria-expanded', 'false');
  });
});
