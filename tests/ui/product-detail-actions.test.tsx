import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  activate: vi.fn(),
  deactivate: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh, push: mocks.push, back: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { children?: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  activateProductAction: (...a: unknown[]) => mocks.activate(...a),
  deactivateProductAction: (...a: unknown[]) => mocks.deactivate(...a),
  archiveProductAction: (...a: unknown[]) => mocks.archive(...a),
  restoreProductAction: (...a: unknown[]) => mocks.restore(...a),
  deleteProductAction: (...a: unknown[]) => mocks.remove(...a),
  updateProductClassificationAction: vi.fn(),
  updateProductPricingAction: vi.fn(),
  updateProductStockPolicyAction: vi.fn(),
}));

import { ProductDetailActions } from '@/features/catalogue/ui/components/product-detail-actions';
import { ProductDetailTabs } from '@/features/catalogue/ui/components/product-detail-tabs';

const baseProps = {
  productId: 'p1',
  productTitle: 'Leather tote',
  status: 'ACTIVE' as const,
  canEdit: true,
  canEditPricing: true,
  canEditStockPolicy: true,
  canArchive: true,
  canRestore: true,
  canDelete: false,
  deleteBlockers: [] as string[],
  // Plain data, exactly as the server page sends it — never elements or
  // functions, which cannot cross the server/client boundary.
  classification: { categoryId: 'cat-1', brandId: null, isFeatured: false, categories: [{ id: 'cat-1', name: 'Bags' }], brands: [] },
  pricing: { sellingPrice: '1500.00', discountPrice: null, variantCount: 2 },
  stockPolicy: { lowStockThreshold: '' },
};

const openMenu = async (props = {}) => {
  const user = userEvent.setup();
  render(<ProductDetailActions {...baseProps} {...props} />);
  await user.click(screen.getByRole('button', { name: /Actions for Leather tote/ }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  return user;
};
const menuItems = () => screen.queryAllByRole('menuitem').map((node) => node.textContent?.trim());

beforeEach(() => {
  for (const fn of [mocks.refresh, mocks.push, mocks.activate, mocks.deactivate, mocks.archive, mocks.restore, mocks.remove]) fn.mockReset();
  for (const fn of [mocks.activate, mocks.deactivate, mocks.archive, mocks.restore, mocks.remove]) fn.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe('product detail action menu', () => {
  it('holds exactly one Edit entry, plus the quick actions and the lifecycle actions', async () => {
    await openMenu();
    const items = menuItems();
    expect(items.filter((item) => item?.includes('Edit product'))).toHaveLength(1);
    expect(items).toEqual(expect.arrayContaining(['Edit product', 'Classification', 'Pricing', 'Stock policy', 'Deactivate', 'Archive']));
    // Exactly one Edit control on the page, and it is inside this menu.
    expect(screen.getAllByRole('menuitem', { name: /Edit product/ })).toHaveLength(1);
  });

  it('offers Activate for an inactive product and Deactivate for an active one', async () => {
    await openMenu({ status: 'INACTIVE' });
    expect(menuItems()).toContain('Activate');
    expect(menuItems()).not.toContain('Deactivate');
  });

  it('offers Restore — and only Restore — for an archived product', async () => {
    await openMenu({ status: 'ARCHIVED' });
    expect(menuItems()).toContain('Restore');
    expect(menuItems()).not.toContain('Archive');
    expect(menuItems()).not.toContain('Deactivate');
  });

  it('renders nothing at all when the viewer may do none of it', () => {
    render(
      <ProductDetailActions
        {...baseProps}
        canEdit={false}
        canEditPricing={false}
        canEditStockPolicy={false}
        canArchive={false}
        canRestore={false}
      />,
    );
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument();
  });

  it('keeps each quick action behind its own permission', async () => {
    await openMenu({ canEditPricing: false, canEditStockPolicy: false });
    const items = menuItems();
    expect(items).toContain('Classification');
    expect(items).not.toContain('Pricing');
    expect(items).not.toContain('Stock policy');
  });

  it('keeps destructive actions separate and permission-gated', async () => {
    await openMenu({ canDelete: true, deleteBlockers: ['Referenced by 2 orders'] });
    expect(menuItems()).toContain('Delete permanently');
    // The destructive entries are marked as such rather than sitting unmarked
    // among the reversible ones.
    const destructive = screen.getAllByRole('menuitem').filter((node) => node.className.includes('text-destructive'));
    expect(destructive.length).toBeGreaterThanOrEqual(2);
  });

  it('runs the existing lifecycle action, reports the result and refreshes the page', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Deactivate/ }));
    expect(mocks.deactivate).toHaveBeenCalledWith({ productId: 'p1' });
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  });

  it('reports a rejected action instead of appearing to do nothing', async () => {
    const { toast } = await import('sonner');
    mocks.deactivate.mockResolvedValue({ ok: false, error: 'Not allowed.' });
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /Deactivate/ }));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not allowed.'));
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('asks for confirmation and a reason before archiving', async () => {
    const user = await openMenu();
    await user.click(screen.getByRole('menuitem', { name: /^Archive$/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Archive “Leather tote”\?/)).toBeInTheDocument();
    expect(mocks.archive).not.toHaveBeenCalled();
  });
});

describe('the server/client boundary', () => {
  /*
   * Regression guard for a bug that TypeScript, ESLint, the jsdom UI tests and
   * `next build` all let through: the Product Detail page is a Server Component
   * and it passed each quick-edit dialog a `trigger` FUNCTION. React cannot
   * serialise a function across that boundary, so every render of the product
   * page threw "Functions cannot be passed directly to Client Components" and
   * the Classification / Pricing / Stock policy rows never appeared in the menu
   * in the running app. These assertions read the page itself.
   */
  it('passes plain values to the action menu, never a trigger function or an element', () => {
    const page = readFileSync(path.resolve(__dirname, '../../src/app/(dashboard)/products/[id]/page.tsx'), 'utf8');
    const menuCall = page.slice(page.indexOf('<ProductDetailActions'), page.indexOf('<ProductDetailActions') + 1600);
    // No `trigger=` is handed across the boundary any more…
    expect(menuCall).not.toContain('trigger=');
    // …and the three quick-edit dialogs are no longer rendered by the server page.
    expect(page).not.toContain('<ClassificationDialog');
    expect(page).not.toContain('<ProductPricingDialog');
    expect(page).not.toContain('<StockPolicyDialog');
    // Only serialisable objects are passed.
    expect(menuCall).toContain('classification={{');
    expect(menuCall).toContain('pricing={{');
    expect(menuCall).toContain('stockPolicy={{');
  });

  it('builds the dialog triggers inside the client component instead', () => {
    const menu = readFileSync(path.resolve(__dirname, '../../src/features/catalogue/ui/components/product-detail-actions.tsx'), 'utf8');
    expect(menu).toContain("'use client';");
    expect(menu).toContain('<ClassificationDialog');
    expect(menu).toContain('<ProductPricingDialog');
    expect(menu).toContain('<StockPolicyDialog');
    expect(menu).toContain('trigger={(openDialog) =>');
  });

  it('shows all three quick actions in the menu when permitted', async () => {
    await openMenu();
    // The rows that were missing in the running app are present now.
    expect(menuItems()).toEqual(expect.arrayContaining(['Classification', 'Pricing', 'Stock policy']));
  });
});

describe('product detail tabs', () => {
  const tabs = [
    { id: 'overview', label: 'Overview', content: <p>Overview panel</p> },
    { id: 'variants', label: 'Variants & pricing (3)', content: <p>Variants panel</p> },
    { id: 'inventory', label: 'Inventory', content: <p>Inventory panel</p> },
    { id: 'ecommerce', label: 'Ecommerce', content: <p>Ecommerce panel</p> },
    { id: 'reviews', label: 'Reviews (2 sites)', content: <p>Reviews panel</p> },
    { id: 'activity', label: 'Activity', content: <p>Activity panel</p> },
  ];

  it('renders real tabs rather than a select, at every width', () => {
    render(<ProductDetailTabs tabs={tabs} />);
    // No Select anywhere: a phone now gets the same tab strip as the desktop.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    for (const label of ['Overview', 'Inventory', 'Ecommerce', 'Activity']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
  });

  it('scrolls sideways inside the strip instead of overflowing the page', () => {
    render(<ProductDetailTabs tabs={tabs} />);
    const list = screen.getByTestId('product-detail-tab-list');
    expect(list).toHaveClass('overflow-x-auto', 'flex-nowrap');
    // The labels never wrap onto a second line.
    for (const trigger of screen.getAllByRole('tab')) {
      expect(trigger).toHaveClass('whitespace-nowrap', 'shrink-0');
    }
  });

  it('keeps the default tab and the Inventory deep link', async () => {
    const { unmount } = render(<ProductDetailTabs tabs={tabs} />);
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Overview panel')).toBeInTheDocument();
    unmount();

    render(<ProductDetailTabs tabs={tabs} defaultTab="inventory" />);
    expect(screen.getByRole('tab', { name: 'Inventory' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Inventory panel')).toBeInTheDocument();
    expect(screen.queryByText('Overview panel')).not.toBeInTheDocument();
  });

  it('switches panel when a tab is chosen', async () => {
    const user = userEvent.setup();
    render(<ProductDetailTabs tabs={tabs} />);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(await screen.findByText('Activity panel')).toBeInTheDocument();
    expect(screen.queryByText('Overview panel')).not.toBeInTheDocument();
  });
});
