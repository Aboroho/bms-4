import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppShell } from '@/components/layout/app-shell';
import type { NavGroup } from '@/features/auth/ui/navigation';

const navigationState = vi.hoisted(() => ({ pathname: '/overview' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationState.pathname,
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
      ReactModule.createElement('a', { ...props, href }, children),
  };
});

vi.mock('@/components/layout/topbar', async () => {
  const ReactModule = await import('react');
  return {
    Topbar: (props: { leading?: React.ReactNode }) => ReactModule.createElement('header', null, props.leading),
    StoreSelect: () => null,
  };
});

vi.mock('@/components/layout/sidebar', async () => {
  const ReactModule = await import('react');
  return {
    SidebarNav: (props: { onNavigate?: () => void }) =>
      ReactModule.createElement(
        'div',
        { 'data-testid': 'sidebar-nav' },
        props.onNavigate
          ? ReactModule.createElement('button', { type: 'button', onClick: props.onNavigate }, 'Go to Overview')
          : null,
      ),
  };
});

vi.mock('@/components/shared/navigation-progress', () => ({ NavigationProgress: () => null }));
vi.mock('@/features/auth/server/store.actions', () => ({ setActiveStoreAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const groups: NavGroup[] = [
  {
    label: 'Main',
    items: [
      { label: 'Overview', href: '/overview', icon: 'LayoutDashboard', permission: 'orders.view' },
      { label: 'Orders', href: '/orders', icon: 'ShoppingBag', permission: 'orders.view' },
      { label: 'Stock', href: '/stock', icon: 'PackageSearch', permission: 'inventory.stock.view' },
      { label: 'Inventory', href: '/inventory', icon: 'Boxes', permission: 'inventory.view' },
      { label: 'Products', href: '/products', icon: 'Package', permission: 'products.view' },
    ],
  },
];

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}

const branding = { name: 'Dukuria Traders', subtitle: '', logoUrl: '', iconUrl: '' };

function shell(brandingOverride = branding) {
  return (
    <AppShell
      groups={groups}
      user={{ id: 'user-1', name: 'Amina Rahman', email: 'amina@example.test', roleName: 'Manager', image: null, isSuperAdmin: false }}
      stores={[{ id: 'store-1', name: 'Dukuria Main', code: 'DKM' }]}
      activeStoreId="store-1"
      branding={brandingOverride}
      notificationsUnread={2}
    >
      <p>Page content</p>
    </AppShell>
  );
}

function renderShell() {
  return render(shell());
}

beforeEach(() => {
  navigationState.pathname = '/overview';
  setViewport(390, 844);
});
afterEach(() => cleanup());

describe('mobile app navigation', () => {
  it.each([
    [320, 568],
    [390, 844],
    [430, 932],
  ])('keeps quick navigation fixed, safe-area padded, and coordinated at %ipx by %ipx', async (width, height) => {
    setViewport(width, height);
    renderShell();

    const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
    const main = screen.getByRole('main');
    // Permanently fixed to the LAYOUT viewport's bottom edge (bottom-0):
    // the nav never follows the visual viewport, so the keyboard opening
    // or closing cannot move or flicker it; while the keyboard is actually
    // open the shell's visual-viewport hook hides it entirely via
    // html[data-keyboard-open] (CSS in globals.css). Safe-area padding comes
    // from the .mobile-bottom-nav rule in globals.css.
    expect(quickNav).toHaveClass('mobile-bottom-nav', 'fixed', 'inset-x-0', 'bottom-0');
    expect(quickNav.className).not.toContain('--vv-');
    // No keyboard in this rendering, so the hide attribute must be absent.
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    expect(main).toHaveClass('pb-[calc(var(--mobile-bottom-nav-height)_+_var(--mobile-fab-clearance))]');
    expect(within(quickNav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');

    const bottomMenu = within(quickNav).getByRole('button', { name: 'Open menu' });
    const topMenu = within(screen.getByRole('banner')).getByRole('button', { name: 'Open menu' });
    await userEvent.setup().click(bottomMenu);

    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    expect(bottomMenu).toHaveAttribute('aria-expanded', 'true');
    expect(topMenu).toHaveAttribute('aria-expanded', 'true');
    expect(drawer).toHaveAttribute('data-mobile-navigation-drawer', '');
    expect(drawer).toHaveClass(
      'data-[state=open]:animate-in',
      'data-[state=closed]:animate-out',
      'data-[state=open]:duration-300',
      'data-[state=closed]:duration-200',
      'motion-reduce:transition-none',
    );
    const overlay = Array.from(document.querySelectorAll<HTMLElement>('[data-state="open"]')).find((element) =>
      element.classList.contains('bg-black/60'),
    );
    expect(overlay).toHaveClass('mobile-navigation-overlay', 'data-[state=open]:duration-300', 'data-[state=closed]:duration-200', 'ease-in-out');

    const closeButton = within(drawer).getByRole('button', { name: 'Close' });
    await userEvent.setup().click(closeButton);
    await waitFor(() => expect(bottomMenu).toHaveAttribute('aria-expanded', 'false'));
  });

  it('closes the navigation drawer when a route is chosen and the top menu can reopen it', async () => {
    renderShell();
    const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
    const bottomMenu = within(quickNav).getByRole('button', { name: 'Open menu' });
    const topMenu = within(screen.getByRole('banner')).getByRole('button', { name: 'Open menu' });

    await userEvent.setup().click(topMenu);
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    await userEvent.setup().click(within(drawer).getByRole('button', { name: 'Go to Overview' }));
    await waitFor(() => expect(bottomMenu).toHaveAttribute('aria-expanded', 'false'));

    await userEvent.setup().click(bottomMenu);
    await screen.findByRole('dialog', { name: 'Navigation' });
    expect(topMenu).toHaveAttribute('aria-expanded', 'true');
  });

  it('routes the Stock quick-nav entry to /stock, not to the Inventory page', () => {
    renderShell();
    const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
    const stockLink = within(quickNav).getByRole('link', { name: 'Stock' });
    expect(stockLink).toHaveAttribute('href', '/stock');
    // Inventory keeps its own entry under inventory.view; Stock never relabels it.
    expect(stockLink).not.toHaveAttribute('href', '/inventory');
  });

  it('tracks route changes, closes the open drawer, and updates the selected quick link', async () => {
    const view = renderShell();
    const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
    const bottomMenu = within(quickNav).getByRole('button', { name: 'Open menu' });
    await userEvent.setup().click(bottomMenu);
    await screen.findByRole('dialog', { name: 'Navigation' });

    navigationState.pathname = '/orders';
    view.rerender(shell());
    await waitFor(() => expect(bottomMenu).toHaveAttribute('aria-expanded', 'false'));
    expect(within(quickNav).getByRole('link', { name: 'Orders' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('dashboard branding in the shell', () => {
  it('shows the configured name, its monogram and the active store in the mobile header', () => {
    renderShell();
    const banner = screen.getByRole('banner');
    // No logo configured → neutral monogram from the business name, no image.
    expect(within(banner).getByText('DT')).toBeTruthy();
    expect(banner.querySelector('img')).toBeNull();
    expect(within(banner).getByText('Dukuria Traders')).toBeTruthy();
    // The active store stays visible under the business name.
    expect(within(banner).getByText('Dukuria Main')).toBeTruthy();
  });

  it('routes an uploaded compact icon through the public branding endpoint', () => {
    render(shell({ name: 'Dukuria Traders', subtitle: '', logoUrl: '/api/uploads/logo.png', iconUrl: '/api/uploads/icon.png' }));
    const banner = screen.getByRole('banner');
    const img = banner.querySelector('img');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('src')).toBe('/api/branding/icon');
  });

  it('falls back to the monogram when the configured image fails to load', () => {
    render(shell({ name: 'Dukuria Traders', subtitle: '', logoUrl: '', iconUrl: '/api/uploads/icon.png' }));
    const banner = screen.getByRole('banner');
    const img = banner.querySelector('img');
    expect(img).toBeTruthy();
    fireEvent.error(img!);
    expect(banner.querySelector('img')).toBeNull();
    expect(within(banner).getByText('DT')).toBeTruthy();
  });

  it('does not render the old hardcoded brand text', () => {
    renderShell();
    expect(document.body.textContent).not.toContain('Shoes & Bags');
    expect(document.body.textContent).not.toContain('Store operations');
  });
});
