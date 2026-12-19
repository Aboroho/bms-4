import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrderCardGrid } from '@/features/orders/ui/components//order-card-grid';
import type { OrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

const mocks = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/features/orders/server/actions', () => ({ changeOrderStatusAction: vi.fn() }));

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
    createdAtLabel: '13 Dec 2026, 06:00 PM',
    creatorName: 'Order creator',
    dispatchedAtLabel: null,
    labels: [],
    storeName: 'Dhanmondi store',
    status: 'PENDING',
    isExchange: false,
    customerName: 'A customer with a long readable name',
    customerPhone: '01700000000',
    customerPhoneLabel: '01700-000000',
    location: 'An exceptionally long delivery location that wraps rather than overflows',
    collectableLabel: '৳12,500',
    collectedLabel: '৳1,200',
    actionTotal: '12500',
    quantityOutcomes: [{ label: 'Ready', quantity: 2 }, { label: 'Delivered', quantity: 1 }],
    courierStatus: 'NOT_BOOKED',
    courierProvider: 'Steadfast',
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
  it('keeps the mobile summary compact, wrap-safe, and complete before the disclosure', async () => {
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
    const main = article.querySelector('[data-order-card-main]')!;
    const toggle = screen.getByRole('button', { name: 'Show details for ORD-001' });
    expect(article).toHaveClass('w-full', 'min-w-0');
    expect(article).not.toHaveClass('overflow-x-auto');
    expect(main).toHaveClass('grid-cols-2');
    expect(main.children).toHaveLength(4);
    expect(Array.from(main.children).map((child) => child.getAttribute('data-order-card-section')))
      .toEqual(['order', 'courier-payment', 'customer', 'actions']);

    const identity = main.querySelector('[data-order-card-order-identity]')!;
    const identityCopy = screen.getByRole('button', { name: 'Copy order code' });
    expect(identity).toHaveClass('flex-nowrap');
    expect(identity.children[1]).toBe(identityCopy);
    expect(identityCopy).toHaveClass('size-4', 'min-w-0', 'p-0');
    expect(screen.getByText('Regular')).toBeVisible();

    const phoneGroup = main.querySelector('[data-order-card-copy-group="customer-phone"]')!;
    expect(phoneGroup).toHaveClass('inline-flex', 'gap-0');
    expect(phoneGroup.children[1]).toHaveClass('size-4');

    const consignmentGroup = main.querySelector('[data-order-card-copy-group="consignment"]')!;
    const consignmentCopy = screen.getByRole('button', { name: 'Copy consignment id' });
    expect(consignmentGroup).toHaveClass('flex', 'gap-0');
    expect(consignmentGroup).toHaveTextContent('Steadfast - CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001');
    expect(screen.getByText('CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001').nextElementSibling).toBe(consignmentCopy);
    expect(consignmentCopy).toHaveClass('size-4', 'min-w-0', 'p-0');
    expect(screen.queryByText('TRACKING-CODE-THAT-IS-ALSO-VERY-LONG-001')).not.toBeInTheDocument();
    expect(screen.queryByText('Tracking')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Line-item quantity outcomes')).not.toBeInTheDocument();

    const paymentSummary = main.querySelector('[data-payment-summary]')!;
    expect(paymentSummary).toHaveClass('grid-cols-2');
    expect(paymentSummary.children).toHaveLength(2);
    expect(screen.getByText('COD')).toBeVisible();
    expect(screen.getByText('Collected')).toBeVisible();
    expect(screen.getByText('৳12,500')).toBeVisible();
    expect(screen.getByText('৳1,200')).toBeVisible();
    expect(screen.queryByText('Courier status')).not.toBeInTheDocument();
    expect(main.textContent).not.toMatch(/৳[\d,]+\.\d{2}/);

    expect(article.children[1]).toBe(toggle);
    expect(article.lastElementChild).toBe(toggle);
    expect(toggle).toHaveClass('w-full');
    expect(screen.getByText('13 Dec 2026, 06:00 PM')).toBeVisible();
    expect(screen.getByText('CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001')).toHaveClass('break-all');
    expect(screen.getByText('An exceptionally long delivery location that wraps rather than overflows')).toHaveClass('break-words');
    expect(screen.getByText(/Hold until/)).toBeVisible();
    expect(screen.getByText(/30 Dec 2099/)).toBeVisible();
    expect(screen.getByText('Handle with care: extra-long label that should wrap on narrow screens')).toHaveClass('whitespace-normal', 'break-words');
    expect(screen.queryByText(/Dispatched /)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'View' })).toHaveClass('max-w-full', 'whitespace-normal');

    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByRole('region', { name: 'Hide details for ORD-001' });
    expect(details).toHaveTextContent('Complete order line and delivery snapshot');
    expect(details).not.toHaveTextContent('Expanded order details');
    expect(details).toHaveClass('border-t-2', 'border-dashed');
    expect(article.children[1]).toBe(toggle);
    expect(article.children[2]).toBe(details);
    expect(article.lastElementChild).toBe(details);
  });

  it('uses four aligned desktop columns at wide widths', async () => {
    mockDesktopBreakpoint(true);
    render(
      <OrderCardGrid
        items={[{
          id: 'order-2',
          data: { ...cardData('order-2', 'ORD-002'), dispatchedAtLabel: '13 Dec 2026' },
          details: <p>Desktop expanded data</p>,
        }]}
      />,
    );

    const article = await waitFor(() => screen.getByRole('article'));
    const main = article.querySelector('[data-order-card-main]')!;
    expect(article).toHaveAttribute('data-order-list-card-ui', 'desktop');
    expect(article).toHaveClass('w-full', 'min-w-0');
    expect(main).toHaveClass('grid-cols-4');
    expect(main.children).toHaveLength(4);
    expect(Array.from(main.children).map((child) => child.getAttribute('data-order-card-section')))
      .toEqual(['order', 'customer', 'courier-payment', 'actions']);
    expect(article.children[1]).toBe(screen.getByRole('button', { name: 'Show details for ORD-002' }));
    expect(article).not.toHaveClass('overflow-x-auto');
    expect(screen.getByText('Regular')).toBeVisible();
    expect(screen.getByText(/Dispatched 13 Dec 2026/)).toBeVisible();
    expect(screen.queryByText(/Hold until/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Order labels')).not.toBeInTheDocument();
  });

  it('uses a dash for a missing consignment and shows no dispatch date before dispatch', () => {
    mockDesktopBreakpoint(false);
    const { container } = render(
      <OrderCardGrid
        items={[{
          id: 'order-3',
          data: {
            ...cardData('order-3', 'ORD-003'),
            consignmentId: null,
            trackingCode: null,
            dispatchedAtLabel: null,
          },
          details: <p>Missing courier reference</p>,
        }]}
      />,
    );

    expect(container.querySelector('[aria-label="Consignment ID for ORD-003"]')).toHaveTextContent('-');
    expect(screen.queryByText(/Dispatched /)).not.toBeInTheDocument();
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
