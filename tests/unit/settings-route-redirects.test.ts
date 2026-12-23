import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Route behaviour of the moved settings screens and the permission guards of
 * the new pages.
 *
 * The legacy /settings/* routes must keep working through redirects, the new
 * routes must require exactly the permissions the module always required, and
 * the navigation must point at the new homes. Everything the pages import is
 * mocked so this stays a routing/authorisation contract, not a render test.
 */

const redirectMock = vi.hoisted(() =>
  vi.fn((target: string): never => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
);
vi.mock('next/navigation', () => ({ redirect: redirectMock, useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/' }));

const requirePermissionMock = vi.hoisted(() => vi.fn(async () => ({ id: 'user-1', isSuperAdmin: false })));
const requireAnyPermissionMock = vi.hoisted(() => vi.fn(async () => ({ id: 'user-1', isSuperAdmin: false })));
vi.mock('@/lib/auth/authorize', () => ({
  requirePermission: requirePermissionMock,
  requireAnyPermission: requireAnyPermissionMock,
  can: vi.fn(() => false),
  canAny: vi.fn(() => false),
}));

vi.mock('@/features/settings/server', () => ({ listCatalogueSettings: vi.fn(async () => ({ categories: [], brands: [], attributes: [] })) }));
vi.mock('@/features/store-delivery/server', () => ({
  listStoreDeliverySettings: vi.fn(async () => []),
  getStoreDeliverySettings: vi.fn(async () => null),
}));
vi.mock('@/features/pos/server', () => ({ getPrintDocumentSettings: vi.fn(async () => ({})) }));
vi.mock('@/components/shared/page-header', () => ({ PageHeader: () => null }));
vi.mock('@/features/settings/ui/components/catalogue/catalogue-settings', () => ({ CatalogueSettings: () => null }));
vi.mock('@/features/store-delivery/ui/components/store-delivery-store-list', () => ({ StoreDeliveryStoreList: () => null }));
vi.mock('@/features/store-delivery/ui/components/store-delivery-editor', () => ({ StoreDeliveryEditor: () => null }));
vi.mock('@/features/pos/ui/components/printing/price-tag-settings-workspace', () => ({ PriceTagSettingsWorkspace: () => null }));
vi.mock('next/navigation', () => ({ redirect: redirectMock, notFound: vi.fn(() => { throw new Error('NEXT_NOT_FOUND'); }), useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/' }));

beforeEach(() => {
  vi.clearAllMocks();
});

async function redirectTarget(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith('NEXT_REDIRECT:')) return message.slice('NEXT_REDIRECT:'.length);
    throw error;
  }
  throw new Error('expected a redirect');
}

describe('legacy settings routes redirect to their new homes', () => {
  it('/settings/catalog → /catalogue/setting', async () => {
    const { default: Page } = await import('@/app/(dashboard)/settings/catalog/page');
    expect(await redirectTarget(() => Page())).toBe('/catalogue/setting');
  });

  it('/settings/delivery → /order/delivery_charge', async () => {
    const { default: Page } = await import('@/app/(dashboard)/settings/delivery/page');
    expect(await redirectTarget(() => Page())).toBe('/order/delivery_charge');
  });

  it('/settings/delivery/[storeId] → /order/delivery_charge/[storeId], keeping the store', async () => {
    const { default: Page } = await import('@/app/(dashboard)/settings/delivery/[storeId]/page');
    expect(await redirectTarget(() => Page({ params: Promise.resolve({ storeId: 'store-42' }) }))).toBe('/order/delivery_charge/store-42');
  });

  it('/settings/price-tags → /catalogue/price-tags/setting', async () => {
    const { default: Page } = await import('@/app/(dashboard)/settings/price-tags/page');
    expect(await redirectTarget(() => Page())).toBe('/catalogue/price-tags/setting');
  });
});

describe('new routes enforce the same permissions as before', () => {
  it('/catalogue/setting requires any of the three catalogue manage permissions', async () => {
    const { default: Page } = await import('@/app/(dashboard)/catalogue/setting/page');
    await Page();
    expect(requireAnyPermissionMock).toHaveBeenCalledWith('catalog.categories.manage', 'catalog.brands.manage', 'catalog.attributes.manage');
  });

  it('/order/delivery_charge requires store.settings.view — nothing wider, nothing weaker', async () => {
    const { default: Page } = await import('@/app/(dashboard)/order/delivery_charge/page');
    await Page();
    expect(requirePermissionMock).toHaveBeenCalledWith('store.settings.view');
  });

  it('/order/delivery_charge/[storeId] requires store.settings.view', async () => {
    const { getStoreDeliverySettings } = await import('@/features/store-delivery/server');
    vi.mocked(getStoreDeliverySettings).mockResolvedValue({ storeId: 'store-1', storeName: 'Main' } as never);
    const { default: Page } = await import('@/app/(dashboard)/order/delivery_charge/[storeId]/page');
    await Page({ params: Promise.resolve({ storeId: 'store-1' }) });
    expect(requirePermissionMock).toHaveBeenCalledWith('store.settings.view');
  });

  it('/catalogue/price-tags/setting requires printing.settings.view', async () => {
    const { default: Page } = await import('@/app/(dashboard)/catalogue/price-tags/setting/page');
    await Page();
    expect(requirePermissionMock).toHaveBeenCalledWith('printing.settings.view');
  });

  it('a guard rejection propagates instead of rendering the page', async () => {
    requirePermissionMock.mockRejectedValueOnce(new Error('NEXT_FORBIDDEN'));
    const { default: Page } = await import('@/app/(dashboard)/catalogue/price-tags/setting/page');
    await expect(Page()).rejects.toThrow('NEXT_FORBIDDEN');
  });
});

describe('navigation points at the new routes', () => {
  it('keeps Catalogue Settings under the Catalog group at its new home and adds Delivery charges under Orders', async () => {
    const { NAV_GROUPS } = await import('@/features/auth/ui/navigation');
    const catalog = NAV_GROUPS.find((group: { label: string }) => group.label === 'Catalog');
    const orders = NAV_GROUPS.find((group: { label: string }) => group.label === 'Orders');
    expect(catalog?.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ label: 'Catalogue Settings', href: '/catalogue/setting' })]),
    );
    expect(orders?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Delivery charges', href: '/order/delivery_charge', permission: 'store.settings.view' }),
      ]),
    );
    // No navigation entry points at the retired settings routes any more.
    const hrefs = NAV_GROUPS.flatMap((group: { items: { href: string }[] }) => group.items.map((item) => item.href));
    expect(hrefs).not.toContain('/settings/catalog');
    expect(hrefs).not.toContain('/settings/delivery');
  });
});
