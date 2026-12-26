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
    matches: matches && query === '(min-width: 768px)',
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
  it('keeps the phone summary readable, wrap-safe, and complete before the disclosure', async () => {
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
    // One readable column: order facts, customer, the two-column money/courier
    // facts grid with full-width warnings, then the compact actions.
    expect(main).toHaveClass('divide-y');
    expect(main.children).toHaveLength(4);
    expect(Array.from(main.children).map((child) => child.getAttribute('data-order-card-section')))
      .toEqual(['order', 'customer', 'facts', 'actions']);
    expect(main.querySelector('[data-payment-summary]')).toHaveClass('grid', 'grid-cols-2');

    const identity = main.querySelector('[data-order-card-order-identity]')!;
    const identityCopy = screen.getByRole('button', { name: 'Copy order code' });
    expect(identity).toHaveClass('flex-nowrap');
    expect(identity.children[1]).toBe(identityCopy);

    // A phone can be dialled straight from the card, and copied beside it.
    const phoneGroup = main.querySelector('[data-order-card-copy-group="customer-phone"]')!;
    expect(phoneGroup.querySelector('a')).toHaveAttribute('href', 'tel:01700000000');
    expect(phoneGroup.children[1]).toHaveAttribute('aria-label', 'Copy phone number');

    const consignmentGroup = main.querySelector('[data-order-card-copy-group="consignment"]')!;
    expect(consignmentGroup).toHaveTextContent('CONSIGNMENT-IDENTIFIER-THAT-IS-VERY-LONG-001');
    expect(screen.queryByText('TRACKING-CODE-THAT-IS-ALSO-VERY-LONG-001')).not.toBeInTheDocument();

    const payment = main.querySelector('[data-payment-summary]')!;
    expect(screen.getByText('Collect (COD)')).toBeVisible();
    expect(screen.getByText('Collected')).toBeVisible();
    expect(screen.getByText('৳12,500')).toBeVisible();
    expect(screen.getByText('৳1,200')).toBeVisible();
    expect(payment).toHaveTextContent('৳12,500');
    expect(screen.getByText('NOT Booked')).toBeVisible();

    // Secondary data is disclosed, never dropped.
    expect(screen.queryByText('Order creator')).not.toBeInTheDocument();
    expect(article.children[1]).toBe(toggle);
    expect(article.lastElementChild).toBe(toggle);
    expect(screen.getByText('13 Dec 2026, 06:00 PM')).toBeVisible();
    expect(screen.getByText(/Hold until/)).toBeVisible();
    expect(screen.getByText(/30 Dec 2099/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'View' })).toBeVisible();
    expect(screen.getByText('Courier conflict needs attention')).toBeVisible();

    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByRole('region', { name: 'Hide details for ORD-001' });
    expect(details).toHaveTextContent('Complete order line and delivery snapshot');
    expect(details).toHaveTextContent('Order creator');
    expect(details).toHaveTextContent('Handle with care: extra-long label that should wrap on narrow screens');
    expect(article.lastElementChild).toBe(details);
  });

  it('uses one full-width row per order with sections side by side when wide', async () => {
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
    // One order per row at EVERY viewport: the outer grid never multi-columns,
    // so neighbouring orders never share a line.
    const list = article.parentElement!;
    expect(list).toHaveClass('grid-cols-1');
    expect(list).not.toHaveClass('sm:grid-cols-2', 'xl:grid-cols-3');
    // Inside the row, the section grid follows the CARD's width (container
    // queries): stacked when narrow, paired from 28rem, and one horizontal
    // four-section line only on a genuinely wide card.
    expect(article).toHaveClass('@container');
    const grid = article.querySelector('[data-order-card-section="order"]')!.parentElement!;
    expect(grid).toHaveClass('grid-cols-1', '@md:grid-cols-2');
    expect(grid.className).toContain('@5xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.95fr)]');
    expect(grid).not.toHaveClass('lg:grid-cols-4');
    expect(grid.children).toHaveLength(4);
    // Column 4 carries the payment summary together with the row actions.
    expect(Array.from(grid.children).map((child) => child.getAttribute('data-order-card-section')))
      .toEqual(['order', 'customer', 'courier', 'actions']);
    expect(main.querySelector('[data-order-card-section="actions"] [data-payment-summary]')).not.toBeNull();
    expect(article.children[1]).toBe(screen.getByRole('button', { name: 'Show details for ORD-002' }));
    expect(article).not.toHaveClass('overflow-x-auto');
    // A regular order carries no type badge; only exchanges are marked.
    expect(screen.queryByText('Regular')).not.toBeInTheDocument();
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

    // No courier reference on the card means no empty placeholder line.
    expect(container.querySelector('[data-order-card-copy-group="consignment"]')).toBeNull();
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

  it('places the selection checkbox inline at the start of the desktop row', async () => {
    mockDesktopBreakpoint(true);
    const onToggleSelect = vi.fn();
    render(
      <OrderCardGrid
        items={[{ id: 'order-9', data: { ...cardData('order-9', 'ORD-009'), canSelect: true }, details: <p>Details</p> }]}
        selectedIds={[]}
        onToggleSelect={onToggleSelect}
      />,
    );

    const checkbox = await screen.findByLabelText('Select ORD-009');
    const label = checkbox.closest('label')!;
    // In the one-row layout the checkbox is a normal flex item at the row's
    // start — never absolutely positioned over the order information.
    expect(label).not.toHaveClass('absolute');
    const main = label.closest('[data-order-card-main]')!;
    expect(main.firstElementChild).toBe(label);
    // The shared controlled state drives it, exactly like the mobile card.
    expect(checkbox).not.toBeChecked();
    await userEvent.setup().click(label);
    expect(onToggleSelect).toHaveBeenCalledWith('order-9', true);
  });

  it('places the selection checkbox beside the View button on the mobile card', async () => {
    mockDesktopBreakpoint(false);
    const onToggleSelect = vi.fn();
    render(
      <OrderCardGrid
        items={[{ id: 'order-8', data: { ...cardData('order-8', 'ORD-008'), canSelect: true }, details: <p>Details</p> }]}
        selectedIds={['order-8']}
        onToggleSelect={onToggleSelect}
      />,
    );

    const checkbox = await screen.findByLabelText('Select ORD-008');
    expect(checkbox).toBeChecked();
    // The checkbox and the View link live in the same action row, checkbox first.
    const viewLink = screen.getByRole('link', { name: /view/i });
    const row = checkbox.closest('label')!.parentElement!;
    expect(row.contains(viewLink)).toBe(true);
    expect(Array.from(row.children)[0]).toBe(checkbox.closest('label'));
    // And it is no longer on its own row above the actions.
    const actionsSection = checkbox.closest('[data-order-card-section="actions"]')!;
    expect(actionsSection.querySelector(':scope > div')).toBe(row);
  });
});
