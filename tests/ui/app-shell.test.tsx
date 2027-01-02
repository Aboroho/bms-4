import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AppShell } from '@/components/layout/app-shell';
import type { NavGroup } from '@/features/auth/ui/navigation';

/**
 * The mobile bottom navigation's visibility is driven by the shell's
 * visual-viewport hook: it flips html[data-keyboard-open] ONLY for a real
 * software keyboard (a keyboard-sized visible-viewport shrink WHILE a
 * text-entry element holds focus). jsdom performs no layout, so the CSS side
 * of the contract is pinned from the stylesheet source and the behaviour side
 * is driven through a controllable fake viewport — resizing it is what the
 * on-screen keyboard does to a real phone, and the transient shrink/scroll
 * pairs below are what Android Chrome reports while its toolbar collapses
 * and re-expands during ordinary scrolling.
 */
class FakeVisualViewport extends EventTarget {
  height = 844;
  width = 390;
  offsetTop = 0;
  scale = 1;
}
const fakeViewport = new FakeVisualViewport();

function keyboardInput() {
  const input = document.createElement('input');
  input.type = 'text';
  input.setAttribute('data-testid', 'shell-keyboard-input');
  document.body.appendChild(input);
  input.focus();
  document.dispatchEvent(new Event('focusin', { bubbles: true }));
  return input;
}

const navigationState = vi.hoisted(() => ({ pathname: '/overview' }));
const routerStub = vi.hoisted(() => ({
  refresh: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationState.pathname,
  useRouter: () => routerStub,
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

/** Spy on history.back without actually traversing in jsdom. */
function spyOnBack() {
  return vi.spyOn(window.history, 'back').mockImplementation(() => {});
}

async function openDrawer() {
  const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
  const bottomMenu = within(quickNav).getByRole('button', { name: 'Open menu' });
  await userEvent.setup().click(bottomMenu);
  const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
  return { quickNav, bottomMenu, drawer };
}

beforeAll(() => {
  Object.defineProperty(window, 'visualViewport', { value: fakeViewport, configurable: true });
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0)) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => clearTimeout(handle)) as typeof cancelAnimationFrame;
});

beforeEach(() => {
  navigationState.pathname = '/overview';
  routerStub.replace.mockClear();
  routerStub.refresh.mockClear();
  // Start each test from a clean, marker-free current entry (jsdom history
  // is shared across this file; older entries below are inert).
  window.history.replaceState(null, '', '/overview');
  setViewport(390, 844);
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  fakeViewport.height = 844;
  fakeViewport.offsetTop = 0;
  fakeViewport.scale = 1;
  document.documentElement.style.removeProperty('--vv-height');
  document.documentElement.style.removeProperty('--vv-top');
  delete document.documentElement.dataset.keyboardOpen;
});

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

  it('tapping a real drawer link navigates via replace WITHOUT a history.back() sentinel pop', async () => {
    renderShell();
    const backSpy = spyOnBack();
    const { bottomMenu, drawer } = await openDrawer();

    // The drawer's own Orders link (real SidebarNav inside the Sheet).
    await userEvent.setup().click(within(drawer).getByRole('link', { name: 'Orders' }));

    // Navigation takes over the sentinel entry (replace), and the drawer
    // close must NOT issue history.back() racing that navigation.
    expect(routerStub.replace).toHaveBeenCalledWith('/orders');
    expect(backSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(bottomMenu).toHaveAttribute('aria-expanded', 'false'));
  });

  it('tapping the current page link closes normally and pops the sentinel (no router navigation)', async () => {
    renderShell();
    const backSpy = spyOnBack();
    const { bottomMenu, drawer } = await openDrawer();

    // pathname is /overview and the drawer link points at /overview: there
    // is no route change to protect, so the ordinary close pops the
    // sentinel and leaves no stale entry / dead Back press behind.
    await userEvent.setup().click(within(drawer).getByRole('link', { name: 'Overview' }));

    expect(routerStub.replace).not.toHaveBeenCalled();
    expect(routerStub.push).not.toHaveBeenCalled();
    expect(backSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(bottomMenu).toHaveAttribute('aria-expanded', 'false'));
  });

  it('modified clicks on drawer links keep native behaviour (no replace, drawer stays open)', async () => {
    renderShell();
    const { drawer } = await openDrawer();
    const ordersLink = within(drawer).getByRole('link', { name: 'Orders' });

    fireEvent.click(ordersLink, { button: 0, ctrlKey: true });

    expect(routerStub.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
  });

  it('the drawer nav list is a shrinkable scroll region between fixed header and footer', async () => {
    renderShell();
    const { drawer } = await openDrawer();

    const nav = within(drawer).getByRole('navigation', { name: 'Main navigation' });
    const scroller = Array.from(nav.querySelectorAll('div')).find((el) => el.classList.contains('overflow-y-auto'));
    expect(scroller).toBeTruthy();
    // min-h-0 lets the flex column shrink the list below its content height
    // so overflow-y-auto can actually engage on short phones.
    expect(scroller?.className).toContain('min-h-0');
    expect(scroller?.className).toContain('overscroll-contain');
    // Brand header and profile footer stay fixed while the list scrolls.
    expect(nav.children[0]?.className).toContain('shrink-0');
    expect(nav.children[nav.children.length - 1]?.className).toContain('shrink-0');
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

describe('bottom navigation visibility during scrolling and keyboard use', () => {
  it('the stylesheet hides the nav only under html[data-keyboard-open]', () => {
    // The visibility contract's CSS half: the nav is display:none ONLY while
    // the keyboard attribute is set — never for any scroll-related selector.
    const css = readFileSync(path.resolve(__dirname, '../../src/app/globals.css'), 'utf8');
    expect(css).toContain('html[data-keyboard-open] .mobile-bottom-nav {');
    expect(css).toContain('display: none;');
  });

  it('stays visible through toolbar-style scroll transients, and only a focused-input keyboard hides it', async () => {
    renderShell();
    const quickNav = screen.getByRole('navigation', { name: 'Quick navigation' });
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);

    // Scroll DOWN: the Android toolbar collapses (innerHeight grows by the
    // toolbar height). The visible viewport follows, so nothing is shrunk.
    fakeViewport.height = 844 - 56;
    fakeViewport.offsetTop = 400;
    act(() => {
      fakeViewport.dispatchEvent(new Event('resize'));
      fakeViewport.dispatchEvent(new Event('scroll'));
    });
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-height')).toBe(`${window.innerHeight - 56}px`));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    // The nav element is still in the rendered tree — CSS shows it because
    // the hide attribute is absent.
    expect(quickNav.isConnected).toBe(true);

    // Scroll back UP with the toolbar re-expanding: the transient state some
    // browsers report is a keyboard-SIZED shrink of the visible viewport with
    // nothing focused. This must never read as a keyboard.
    fakeViewport.height = window.innerHeight - 300;
    fakeViewport.offsetTop = 120;
    act(() => {
      fakeViewport.dispatchEvent(new Event('resize'));
      fakeViewport.dispatchEvent(new Event('scroll'));
    });
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--vv-top')).toBe('120px'));
    expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false);
    expect(quickNav.isConnected).toBe(true);

    // The real thing: a text input is focused and the visible viewport
    // shrinks by the keyboard's height — now the attribute is set and the
    // stylesheet hides the nav.
    const input = keyboardInput();
    fakeViewport.height = window.innerHeight - 300;
    act(() => {
      fakeViewport.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true'));

    // Keyboard closes: the attribute is removed immediately, so the nav is
    // visible again without any further scroll or focus event.
    fakeViewport.height = window.innerHeight;
    act(() => {
      fakeViewport.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => expect(document.documentElement.hasAttribute('data-keyboard-open')).toBe(false));
    input.blur();
    input.remove();
    expect(quickNav.isConnected).toBe(true);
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
