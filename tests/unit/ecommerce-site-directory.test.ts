import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { listEcommerceSitesPage } from '@/features/ecommerce/service';

const administrator = { isAdministrator: true, permissions: new Set() } as never;

const row = {
  id: 'site-1',
  name: 'Main shop',
  slug: 'main-shop',
  publicBaseUrl: 'https://shop.example.test',
  isActive: true,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  configuration: { catalogMode: 'SELECTED', codEnabled: true },
  _count: { stores: 2, apiCredentials: 3 },
};

afterEach(() => vi.restoreAllMocks());

describe('Ecommerce site directory query', () => {
  it('normalizes search, filters status, clamps pages, and requests a bounded page', async () => {
    const count = vi.spyOn(prisma.ecommerceSite, 'count').mockResolvedValue(45);
    const findMany = vi.spyOn(prisma.ecommerceSite, 'findMany').mockResolvedValue([row] as never);

    const result = await listEcommerceSitesPage(administrator, { query: '  shop  ', status: 'active', page: 99 });

    expect(count).toHaveBeenCalledWith({ where: {
      OR: [
        { name: { contains: 'shop', mode: 'insensitive' } },
        { slug: { contains: 'shop', mode: 'insensitive' } },
        { publicBaseUrl: { contains: 'shop', mode: 'insensitive' } },
      ],
      isActive: true,
    } });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 40, take: 20 }));
    expect(result).toMatchObject({ query: 'shop', status: 'active', page: 3, pageCount: 3, total: 45 });
    expect(result.sites[0]).toMatchObject({
      id: 'site-1',
      createdAt: '2026-12-01T00:00:00.000Z',
      catalogMode: 'SELECTED',
      codEnabled: true,
      storeCount: 2,
      credentialCount: 3,
    });
  });

  it('keeps an empty directory on page one and returns zero pages', async () => {
    vi.spyOn(prisma.ecommerceSite, 'count').mockResolvedValue(0);
    vi.spyOn(prisma.ecommerceSite, 'findMany').mockResolvedValue([]);

    const result = await listEcommerceSitesPage(administrator, { page: 4 });

    expect(result).toMatchObject({ sites: [], page: 1, pageCount: 0, total: 0 });
  });
});
