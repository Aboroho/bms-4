import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { SidebarNav } from '@/components/layout/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { DashboardBranding } from '@/lib/branding';

vi.mock('next/navigation', () => ({
  usePathname: () => '/overview',
}));

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) =>
      ReactModule.createElement('a', { ...props, href }, children),
  };
});

const branding = (overrides: Partial<DashboardBranding> = {}): DashboardBranding => ({
  name: 'Tasnim Traders',
  subtitle: '',
  logoUrl: '',
  iconUrl: '',
  ...overrides,
});

function renderSidebar(value: DashboardBranding, collapsed = false) {
  return render(
    <TooltipProvider>
      <SidebarNav groups={[]} collapsed={collapsed} branding={value} />
    </TooltipProvider>,
  );
}

afterEach(() => cleanup());

describe('sidebar branding', () => {
  it('shows the configured name without the old hardcoded subtitle', () => {
    renderSidebar(branding());
    expect(screen.getByText('Tasnim Traders')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Store operations');
    // No logo configured → neutral monogram tile, no broken image.
    expect(screen.getByText('TT')).toBeTruthy();
    expect(document.querySelector('nav img')).toBeNull();
  });

  it('shows a configured subtitle under the name', () => {
    renderSidebar(branding({ subtitle: 'Wholesale & retail' }));
    expect(screen.getByText('Wholesale & retail')).toBeTruthy();
  });

  it('renders the full uploaded logo through the public branding endpoint', () => {
    renderSidebar(branding({ logoUrl: '/api/uploads/logo.png' }));
    const img = document.querySelector<HTMLImageElement>('nav img');
    expect(img?.getAttribute('src')).toBe('/api/branding/logo');
    expect(img?.className).toContain('object-contain');
  });

  it('uses an external logo URL directly', () => {
    renderSidebar(branding({ logoUrl: 'https://example.com/logo.png' }));
    expect(document.querySelector('nav img')?.getAttribute('src')).toBe('https://example.com/logo.png');
  });

  it('collapsed: prefers the compact icon', () => {
    renderSidebar(branding({ logoUrl: '/api/uploads/logo.png', iconUrl: '/api/uploads/icon.png' }), true);
    expect(document.querySelector('nav img')?.getAttribute('src')).toBe('/api/branding/icon');
    expect(screen.queryByText('Tasnim Traders')).toBeNull();
  });

  it('collapsed: falls back to the full logo when no icon is configured', () => {
    renderSidebar(branding({ logoUrl: '/api/uploads/logo.png' }), true);
    expect(document.querySelector('nav img')?.getAttribute('src')).toBe('/api/branding/logo');
  });

  it('collapsed: falls back to the monogram when nothing is configured', () => {
    renderSidebar(branding(), true);
    expect(document.querySelector('nav img')).toBeNull();
    expect(screen.getByText('TT')).toBeTruthy();
  });

  it('swaps to the monogram when the configured image fails to load', () => {
    renderSidebar(branding({ logoUrl: '/api/uploads/logo.png' }));
    const img = document.querySelector('nav img');
    expect(img).toBeTruthy();
    fireEvent.error(img!);
    expect(document.querySelector('nav img')).toBeNull();
    expect(screen.getByText('TT')).toBeTruthy();
  });

  it('keeps a long business name clamped inside the header', () => {
    renderSidebar(branding({ name: 'Tasnim International Textiles & Trading Company Limited' }));
    const name = screen.getByText(/Tasnim International/);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).toContain('break-words');
  });

  it('never shows the previous hardcoded brand', () => {
    renderSidebar(branding());
    expect(document.body.textContent).not.toContain('Shoes & Bags');
  });
});
