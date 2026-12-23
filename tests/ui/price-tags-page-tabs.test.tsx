import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';

/**
 * The /price-tags page: printing requires `price_tags.print`, and the Settings
 * tab only exists for users who also hold `printing.settings.view`. Hiding the
 * tab is not the authorisation — the settings page itself re-checks the
 * permission (covered in tests/unit/settings-route-redirects.test.ts) — but a
 * user without it must not see any settings control here either.
 */

const requirePermissionMock = vi.hoisted(() => vi.fn(async () => ({ id: 'user-1', isSuperAdmin: false })));
const canMock = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/lib/auth/authorize', () => ({
  requirePermission: requirePermissionMock,
  can: canMock,
  requireAnyPermission: vi.fn(),
  canAny: vi.fn(() => false),
}));
vi.mock('@/features/pos/server', () => ({ getPrintDocumentSettings: vi.fn(async () => DEFAULT_PRINTING_SETTINGS.priceTag) }));
vi.mock('@/features/pos/ui/components//price-tags-client', () => ({ PriceTagsClient: () => <div data-testid="price-tags-client" /> }));
vi.mock('@/components/shared/page-header', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('next/navigation', () => ({ usePathname: () => '/price-tags', useRouter: () => ({ refresh: vi.fn() }) }));

async function renderPage() {
  const { default: PriceTagsPage } = await import('@/app/(dashboard)/price-tags/page');
  render(await PriceTagsPage());
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('price tags page tabs', () => {
  it('requires price_tags.print and always shows the Price Tags tab', async () => {
    canMock.mockReturnValue(false);
    await renderPage();
    expect(requirePermissionMock).toHaveBeenCalledWith('price_tags.print');
    expect(screen.getByRole('link', { name: 'Price Tags' })).toHaveAttribute('href', '/price-tags');
    expect(screen.getByTestId('price-tags-client')).toBeInTheDocument();
  });

  it('shows the Settings tab only to users with printing.settings.view', async () => {
    canMock.mockImplementation(((_user: unknown, key: string) => key === 'printing.settings.view') as never);
    await renderPage();
    const settings = screen.getByRole('link', { name: 'Settings' });
    expect(settings).toHaveAttribute('href', '/catalogue/price-tags/setting');
  });

  it('shows no settings control at all without the settings view permission', async () => {
    canMock.mockReturnValue(false);
    await renderPage();
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('shows the Settings tab to a super admin without consulting can()', async () => {
    requirePermissionMock.mockResolvedValueOnce({ id: 'root', isSuperAdmin: true } as never);
    canMock.mockReturnValue(false);
    await renderPage();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });
});
