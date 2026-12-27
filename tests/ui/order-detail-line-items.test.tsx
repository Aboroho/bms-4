import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Tabs } from '@/components/ui/tabs';
import { OrderDetailLineItemsTab } from '@/features/orders/ui/components/order-detail-line-items-tab';
import type { OrderDetailTabProps } from '@/features/orders/ui/components/order-detail-tab-props';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({
  updateOrderAction: vi.fn(),
  changeOrderStatusAction: vi.fn(),
  updateOrderLinesAction: vi.fn(async () => ({ ok: true, data: { id: 'order-1' } })),
}));
vi.mock('@/features/orders/server/picker.actions', () => ({
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
  orderProductDetailAction: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock('@/features/orders/ui/components//order-product-picker', () => ({ OrderProductPicker: () => null }));

afterEach(() => cleanup());

/** The tab renders inside the detail page's tabs context. */
function renderTab(props: OrderDetailTabProps) {
  return render(
    <Tabs value="line-items">
      <OrderDetailLineItemsTab {...props} />
    </Tabs>,
  );
}

function tabProps() {
  return {
    order: {
      id: 'order-1',
      version: 3,
      storeId: 'store-1',
      channel: 'FACEBOOK',
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      collections: [],
      customerName: 'Rahima Begum',
      customerPhone: '01711223344',
      customerAltPhone: null,
      deliveryAddress: 'House 12',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [
        {
          id: 'line-1',
          sku: 'SHOE-RED-42',
          variantLabel: 'Red · 42',
          status: 'DELIVERED',
          imageUrl: 'https://example.test/shoe.jpg',
          quantity: 2,
          unitPrice: '1000.00',
          lineTotal: '1800.00',
          splitFromPosition: 3,
        },
        {
          id: 'line-2',
          sku: 'BAG-BLK-01',
          variantLabel: null,
          status: 'PENDING',
          imageUrl: null,
          quantity: 1,
          unitPrice: '500.00',
          lineTotal: '500.00',
          splitFromPosition: null,
        },
      ],
    },
    requiresEditReason: false,
    canEditLineItems: false,
    orderEditorLines: [],
    exchangeRelationshipBlocks: [
      {
        key: 'prev-1',
        left: {
          code: 'ORD-OLD',
          href: '/orders/old',
          status: 'EXCHANGED',
          isCurrent: false,
          roleLabel: 'Original order',
          itemLabel: 'Items selected for exchange',
          items: [
            {
              id: 'prev-link-1',
              imageUrl: 'https://example.test/shoe.jpg',
              productTitle: 'Canvas Shoe',
              variantLabel: 'Red · 42',
              sku: 'SHOE-RED-42',
              unitPrice: '900.00',
              quantity: 1,
              lineTotal: '900.00',
              status: 'DELIVERED',
              linkStatus: 'PROCESSING',
            },
            {
              id: 'prev-link-2',
              imageUrl: null,
              productTitle: 'Canvas Shoe',
              variantLabel: 'Red · 42',
              sku: 'SHOE-RED-42',
              unitPrice: '900.00',
              quantity: 2,
              lineTotal: '1800.00',
              status: 'DELIVERED',
              linkStatus: 'EXCHANGED',
            },
          ],
        },
        right: {
          code: 'ORD-NEW',
          href: '/orders/new',
          status: 'PENDING',
          isCurrent: true,
          roleLabel: 'Current order (replacement)',
          itemLabel: 'Exchange counterpart items',
          items: [
            {
              id: 'prev-line-1',
              imageUrl: null,
              productTitle: 'Leather Bag',
              variantLabel: null,
              sku: 'BAG-BLK-01',
              unitPrice: '500.00',
              quantity: 1,
              lineTotal: '500.00',
              status: 'PENDING',
              linkStatus: null,
            },
          ],
        },
      },
      {
        key: 'created-1',
        left: {
          code: 'ORD-BASE',
          href: '/orders/base',
          status: 'DELIVERED',
          isCurrent: true,
          roleLabel: 'Current order (original)',
          itemLabel: 'Items selected for exchange',
          items: [
            {
              id: 'created-link-1',
              imageUrl: 'https://example.test/shoe.jpg',
              productTitle: 'Canvas Shoe',
              variantLabel: 'Red · 42',
              sku: 'SHOE-RED-42',
              unitPrice: '900.00',
              quantity: 1,
              lineTotal: '900.00',
              status: 'DELIVERED',
              linkStatus: 'PROCESSING',
            },
          ],
        },
        right: {
          code: 'ORD-REPLACEMENT',
          href: '/orders/replacement',
          status: 'PENDING',
          isCurrent: false,
          roleLabel: 'Replacement order',
          itemLabel: 'Exchange counterpart items',
          items: [
            {
              id: 'created-line-1',
              imageUrl: null,
              productTitle: 'Leather Bag',
              variantLabel: null,
              sku: 'BAG-BLK-01',
              unitPrice: '500.00',
              quantity: 1,
              lineTotal: '500.00',
              status: 'PACKAGED',
              linkStatus: null,
            },
          ],
        },
      },
    ],
    activityTimeline: [],
  } as unknown as OrderDetailTabProps;
}

describe('order detail inline line items', () => {
  it('keeps the stacked phone layout and adds one horizontal desktop row per line', () => {
    renderTab(tabProps());

    // Line 1: product info keeps image, SKU, variant, line status, split info.
    const shoeSku = screen.getAllByText('SHOE-RED-42')[0]!;
    expect(shoeSku).toBeInTheDocument();
    const shoeLine = shoeSku.closest('.rounded-xl') as HTMLElement;
    // Variant renders in the phone block and the desktop variant column.
    expect(within(shoeLine).getAllByText('Red · 42').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Split from line 3').length).toBeGreaterThan(0);
    expect(shoeLine.querySelector('img')).toHaveAttribute('src', 'https://example.test/shoe.jpg');
    // The image fallback stays for the line without an image.
    const bagLine = screen.getAllByText('BAG-BLK-01')[0]!.closest('.rounded-xl') as HTMLElement;
    expect(bagLine.querySelector('img')).not.toBeInTheDocument();
    // Phone layout: one full-width row of three even columns per line…
    const values = shoeLine.querySelector('dl') as HTMLElement;
    expect(values.className).toContain('grid-cols-3');
    expect(values.parentElement).toBe(shoeLine);
    const columns = within(values).getAllByText(/^(Unit price|Quantity|Total)$/);
    expect(columns).toHaveLength(3);
    // …and desktop: the same line becomes one horizontal, aligned row.
    expect(shoeLine.className).toContain('lg:flex');
    expect(shoeLine.querySelector('[data-line-variant-column]')).not.toBeNull();
    expect(shoeLine.querySelector('[data-line-status-column]')).not.toBeNull();
    // Actual (discounted) figures: 1800 / 2 = 900 per unit.
    expect(values.textContent).toContain('৳900.00');
    expect(values.textContent).toContain('৳1,800.00');
    expect(values.textContent).toContain('2');

    // The old parenthetical label wording is gone; price values are unchanged.
    expect(screen.queryByText(/after line discount/)).not.toBeInTheDocument();
  });

  it('drops the redundant Exchange relationship helper but keeps the relationship data', () => {
    renderTab(tabProps());

    expect(screen.getByText('Exchange relationship')).toBeInTheDocument();
    expect(screen.queryByText(/Linked exchange transactions/)).not.toBeInTheDocument();
    expect(screen.getByText('ORD-OLD')).toBeInTheDocument();
    expect(screen.getByText('ORD-NEW')).toBeInTheDocument();
  });

  it('identifies relationship items by SKU only, keeping price, quantity and totals', () => {
    renderTab(tabProps());

    // The SKU is the primary identifier on both sides of both directions; no
    // product titles or variant descriptions are shown for relationship items.
    const section = screen.getByTestId('exchange-relationship');
    expect(within(section).getAllByText('SHOE-RED-42').length).toBe(3);
    expect(within(section).getAllByText('BAG-BLK-01').length).toBeGreaterThan(0);
    expect(within(section).queryByText('Canvas Shoe')).not.toBeInTheDocument();
    expect(within(section).queryByText('Leather Bag')).not.toBeInTheDocument();
    expect(within(section).queryByText('Red · 42')).not.toBeInTheDocument();
    // Sold price, quantity and total sell price on every row, and the actual
    // order-line status stays visible.
    expect(within(section).getAllByText('Sold price').length).toBeGreaterThanOrEqual(4);
    expect(within(section).getAllByText('৳900.00').length).toBeGreaterThan(0);
    expect(within(section).getAllByText('৳1,800.00').length).toBeGreaterThan(0);
    // The image renders from the historical snapshot where available.
    const images = document.querySelectorAll('img[src="https://example.test/shoe.jpg"]');
    expect(images.length).toBeGreaterThan(0);
  });

  it('shows each item its own OrderLine status, never the order or link status as a substitute', () => {
    renderTab(tabProps());

    // The item's own line status renders as its badge.
    const section = screen.getByTestId('exchange-relationship');
    expect(within(section).getAllByText('Delivered').length).toBeGreaterThan(0);
    expect(within(section).getByText('Packaged')).toBeInTheDocument();
    // The 'Link: …' lifecycle badge is gone from the presentation (the link
    // records themselves are untouched); the line's own status remains.
    expect(within(section).queryByText(/Link:/)).not.toBeInTheDocument();
    // The order headers keep their own order badges and navigation links.
    expect(screen.getByText('ORD-REPLACEMENT')).toBeInTheDocument();
    expect(within(section).getAllByRole('link', { name: /ORD-/ }).length).toBeGreaterThan(0);
  });

  it('keeps separate rows with their own quantities for multiple links to the same original line', () => {
    renderTab(tabProps());

    const section = screen.getByTestId('exchange-relationship');
    const shoeRows = within(section).getAllByText('SHOE-RED-42');
    // Two links to the same original line inside the previous-order block plus
    // the one in the created-order block — every row keeps its own quantity.
    expect(shoeRows.length).toBe(3);
    expect(section.textContent).toContain('৳1,800.00');
    expect(section.textContent).toContain('৳900.00');
  });

  it('lays the items out compactly without a horizontally scrolling table', () => {
    renderTab(tabProps());
    const section = screen.getByTestId('exchange-relationship');
    expect(section.querySelector('table')).not.toBeInTheDocument();
    expect(section.querySelector('.overflow-x-auto')).not.toBeInTheDocument();
    // Items wrap compactly on narrow screens.
    const lists = section.querySelectorAll('ul');
    expect(lists.length).toBeGreaterThan(0);
  });
});

describe('edit items modal and image previews', () => {
  function editableProps() {
    return {
      ...tabProps(),
      requiresEditReason: true,
      canEditLineItems: true,
      orderEditorLines: [
        {
          id: 'line-1',
          stockItemId: 'si-1',
          sku: 'SHOE-RED-42',
          productTitle: 'Canvas Shoe',
          variantLabel: 'Red · 42',
          imageUrl: 'https://example.test/shoe.jpg',
          quantity: 2,
          unitPrice: '900.00',
          listPrice: '1000.00',
          discountType: null,
          discountValue: null,
          productId: 'prod-shoe',
          attributeSelection: { colour: 'red', size: '42' },
          attributeValues: ['Red', '42'],
        },
      ],
    } as unknown as OrderDetailTabProps;
  }

  it('keeps the Edit items title, drops the description entirely, and puts Reason last', async () => {
    const user = userEvent.setup();
    renderTab(editableProps());
    await user.click(screen.getByRole('button', { name: 'Edit items' }));

    expect(await screen.findByRole('heading', { name: 'Edit items' })).toBeInTheDocument();
    // Neither description variant survives — there is no replacement text.
    expect(screen.queryByText(/re-prices the order/)).toBeNull();
    expect(screen.queryByText(/restricted edit after dispatch/)).toBeNull();

    // Reason renders after the pricing summary (Customer pays), i.e. as the
    // last form section before the footer.
    const reasonLabel = screen.getByText('Reason for this restricted edit (required)');
    const customerPays = screen.getByText('Customer pays');
    expect(customerPays.compareDocumentPosition(reasonLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const textarea = reasonLabel.closest('label')!.querySelector('textarea')!;
    expect(textarea).toHaveAttribute('maxlength', '500');
  });

  it('opens the shared viewer from a line image without navigating', async () => {
    const user = userEvent.setup();
    renderTab(tabProps());
    const shoeSku = screen.getAllByText('SHOE-RED-42')[0]!;
    const shoeLine = shoeSku.closest('.rounded-xl') as HTMLElement;
    const preview = within(shoeLine).getByRole('button', { name: 'Preview image of SHOE-RED-42 image' });
    expect(preview.closest('a')).toBeNull();

    await user.click(preview);
    const viewer = within(await screen.findByRole('dialog'));
    expect(viewer.getByRole('img')).toHaveAttribute('src', 'https://example.test/shoe.jpg');
  });

  it('opens the shared viewer from exchange relationship item images too', async () => {
    const user = userEvent.setup();
    renderTab(tabProps());
    const section = screen.getByTestId('exchange-relationship');
    const preview = within(section).getAllByRole('button', { name: 'Preview image of SHOE-RED-42 image' })[0]!;
    expect(preview.closest('a')).toBeNull();

    await user.click(preview);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(within(screen.getByRole('dialog')).getByRole('img')).toHaveAttribute('src', 'https://example.test/shoe.jpg');
  });

  it('renders the placeholder inert — no preview button where there is no photo', () => {
    renderTab(tabProps());
    const bagLine = screen.getAllByText('BAG-BLK-01')[0]!.closest('.rounded-xl') as HTMLElement;
    expect(bagLine.querySelector('img')).toBeNull();
    expect(within(bagLine).queryByRole('button', { name: /Preview image/ })).toBeNull();
  });
});
