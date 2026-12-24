import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  updateSite: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn() },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/ecommerce/server/actions', () => ({
  correctEcommerceOrderSiteAttributionAction: vi.fn(),
  createEcommerceSiteAction: vi.fn(),
  issueEcommerceCredentialAction: vi.fn(),
  issueEcommerceFeedTokenAction: vi.fn(),
  issueEcommercePublicTrackingTokenAction: vi.fn(),
  previewEcommerceDeliveryRatesAction: vi.fn(),
  previewEcommerceTrackingMappingAction: vi.fn(),
  retryEcommerceTrackingAction: vi.fn(),
  retryEcommerceTrackingEventAction: vi.fn(),
  revokeEcommerceCredentialAction: vi.fn(),
  testEcommerceBkashCredentialsAction: vi.fn(),
  testEcommerceTrackingProviderAction: vi.fn(),
  updateEcommercePaymentSettingsAction: vi.fn(),
  updateEcommerceTrackingSettingsAction: vi.fn(),
  updateEcommerceProductsAction: vi.fn(),
  updateEcommerceSiteAction: mocks.updateSite,
  updateEcommerceStoresAction: vi.fn(),
}));

import { EcommerceSiteList } from '@/features/ecommerce/ui/components//site-list';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.updateSite.mockReset();
  mocks.router.push.mockReset();
  mocks.router.refresh.mockReset();
});

const site = {
  id: 'site-1',
  name: 'Main shop',
  slug: 'main-shop',
  publicBaseUrl: 'https://shop.example.test',
  isActive: true,
  catalogMode: 'ALL_ACTIVE',
  codEnabled: true,
  storeCount: 2,
  credentialCount: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
};

function renderList(overrides: Partial<React.ComponentProps<typeof EcommerceSiteList>> = {}) {
  return render(<EcommerceSiteList
    sites={[site]}
    canManage
    query="shop"
    status="inactive"
    page={2}
    pageCount={3}
    total={45}
    {...overrides}
  />);
}

describe('Ecommerce site directory', () => {
  it('opens the consolidated site dashboard in a new tab through a proper link', () => {
    renderList();

    const manage = screen.getByRole('link', { name: /manage site/i });
    expect(manage).toHaveAttribute('href', '/ecommerce/site/site-1');
    expect(manage).toHaveAttribute('target', '_blank');
    expect(manage).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('links only to the consolidated dashboard, never to a legacy one', () => {
    renderList();

    for (const link of screen.getAllByRole('link')) {
      const href = link.getAttribute('href') ?? '';
      expect(href.startsWith('/cms/')).toBe(false);
      expect(/^\/ecommerce\/site-1(\/|$)/.test(href)).toBe(false);
    }
  });

  it('returns to the site directory after creating a site instead of opening a duplicate dashboard', async () => {
    const user = userEvent.setup();
    const actions = await import('@/features/ecommerce/server/actions');
    vi.mocked(actions.createEcommerceSiteAction).mockResolvedValue({ ok: true, data: { id: 'new-site', name: 'New shop' } } as never);
    renderList();

    await user.type(screen.getByRole('textbox', { name: 'Site name' }), 'New shop');
    await user.type(screen.getByRole('textbox', { name: 'Site slug' }), 'new-shop');
    await user.click(screen.getByRole('button', { name: /create site/i }));

    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/ecommerce'));
    expect(mocks.router.push).not.toHaveBeenCalledWith('/ecommerce/new-site');
    expect(mocks.router.push).not.toHaveBeenCalledWith('/cms/new-site');
  });

  it('shows server-provided search, status, totals and pagination state', () => {
    renderList();

    expect(screen.getByRole('textbox', { name: 'Search sites' })).toHaveValue('shop');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('inactive');
    expect(screen.getByText('45 site(s) · page 2 of 3')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Previous' })).toHaveAttribute('href', '/ecommerce?q=shop&status=inactive&page=1');
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute('href', '/ecommerce?q=shop&status=inactive&page=3');
  });

  it('requires confirmation before reversible deactivation and refreshes the listing', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.updateSite.mockResolvedValue({ ok: true, data: { id: site.id, isActive: false } });
    renderList({ status: 'active', page: 1 });

    await user.click(screen.getByRole('button', { name: 'Deactivate' }));

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('existing orders will be retained'));
    await waitFor(() => expect(mocks.updateSite).toHaveBeenCalledWith({ siteId: site.id, isActive: false }));
    expect(mocks.router.refresh).toHaveBeenCalledOnce();

    cleanup();
    mocks.updateSite.mockClear();
    mocks.router.refresh.mockClear();
    mocks.updateSite.mockResolvedValue({ ok: true, data: { id: site.id, isActive: true } });
    renderList({ sites: [{ ...site, isActive: false }], status: 'inactive', page: 1 });
    await user.click(screen.getByRole('button', { name: 'Reactivate' }));

    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('credentials will work again'));
    await waitFor(() => expect(mocks.updateSite).toHaveBeenCalledWith({ siteId: site.id, isActive: true }));
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });
});
