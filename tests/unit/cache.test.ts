import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  CACHE_DOMAINS,
  cacheKeys,
  createCacheService,
  jitteredTtlSeconds,
  type CacheBackend,
} from '@/lib/cache/core';

type CategoryRow = { id: string; name: string; slug: string; parentId: string | null; productCount: number };
const categorySchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  parentId: z.string().nullable(),
  productCount: z.number().int().nonnegative(),
}).strict());
const categories: CategoryRow[] = [{ id: 'cat-1', name: 'Shoes', slug: 'shoes', parentId: null, productCount: 4 }];

class MemoryCacheBackend implements CacheBackend {
  values = new Map<string, string>();
  expiries = new Map<string, number>();
  ttls: number[] = [];
  failReads = false;
  failWrites = false;
  failInvalidations = false;

  async get(key: string): Promise<string | null> {
    if (this.failReads) throw new Error('cache read failed');
    const expiresAt = this.expiries.get(key);
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      this.values.delete(key);
      this.expiries.delete(key);
      return null;
    }
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<string> {
    if (this.failWrites) throw new Error('cache write failed');
    this.values.set(key, value);
    this.expiries.set(key, Date.now() + ttlSeconds * 1_000);
    this.ttls.push(ttlSeconds);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.expiries.delete(key);
    return Number(this.values.delete(key));
  }

  async incr(key: string): Promise<number> {
    if (this.failInvalidations) throw new Error('cache invalidation failed');
    const next = Number(this.values.get(key) ?? '0') + 1;
    this.values.set(key, String(next));
    this.expiries.delete(key);
    return next;
  }
}

function makeService(backend: CacheBackend | null, enabled = true) {
  return createCacheService({
    enabled: () => enabled,
    backend: async () => backend,
    prefix: () => 'test',
    random: () => 0.5,
  });
}

describe('Redis cache-aside core', () => {
  it('returns the PostgreSQL loader result when caching is disabled', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend, false);
    const loader = vi.fn(async () => categories);

    const result = await service.getOrLoad(cacheKeys.publicEcommerceCategories('site-1'), categorySchema, loader, { ttlSeconds: 60 });

    expect(result).toEqual(categories);
    expect(loader).toHaveBeenCalledOnce();
    expect(backend.values.size).toBe(0);
    expect(service.getMetrics().bypasses).toBe(1);
  });

  it('produces the same public payload with cache enabled and disabled', async () => {
    const key = cacheKeys.publicEcommerceCategories('site-1');
    const disabled = makeService(new MemoryCacheBackend(), false);
    const enabled = makeService(new MemoryCacheBackend(), true);
    const uncached = await disabled.getOrLoad(key, categorySchema, async () => categories, { ttlSeconds: 60 });
    const first = await enabled.getOrLoad(key, categorySchema, async () => categories, { ttlSeconds: 60 });
    const second = await enabled.getOrLoad(key, categorySchema, async () => { throw new Error('cache miss expected to be avoided'); }, { ttlSeconds: 60 });

    expect(first).toEqual(uncached);
    expect(second).toEqual(uncached);
  });

  it('normalizes payloads equally with cache enabled and disabled', async () => {
    const schema = z.object({ name: z.string() });
    const key = cacheKeys.publicEcommerceCategories('site-1');
    const backend = new MemoryCacheBackend();
    const disabled = makeService(new MemoryCacheBackend(), false);
    const enabled = makeService(backend, true);
    const loader = async () => ({ name: 'shoes', privateNote: 'not part of the cache contract' });
    const withoutCache = await disabled.getOrLoad(key, schema, loader, { ttlSeconds: 60 });
    const firstCached = await enabled.getOrLoad(key, schema, loader, { ttlSeconds: 60 });
    const cacheHit = await enabled.getOrLoad(key, schema, async () => { throw new Error('cache hit expected'); }, { ttlSeconds: 60 });

    expect(withoutCache).toEqual({ name: 'shoes' });
    expect(firstCached).toEqual(withoutCache);
    expect(cacheHit).toEqual(withoutCache);
    expect(JSON.stringify([...backend.values.values()])).not.toContain('privateNote');
  });

  it('bypasses caching for non-idempotent schema transforms while keeping results equivalent', async () => {
    const schema = z.object({ name: z.string() }).transform(({ name }) => ({ name: `${name}!` }));
    const key = cacheKeys.publicEcommerceCategories('site-1');
    const backend = new MemoryCacheBackend();
    const disabled = makeService(new MemoryCacheBackend(), false);
    const enabled = makeService(backend, true);
    const loader = vi.fn(async () => ({ name: 'shoes' }));
    const withoutCache = await disabled.getOrLoad(key, schema, loader, { ttlSeconds: 60 });
    const firstCached = await enabled.getOrLoad(key, schema, loader, { ttlSeconds: 60 });
    const secondCached = await enabled.getOrLoad(key, schema, loader, { ttlSeconds: 60 });

    expect(withoutCache).toEqual({ name: 'shoes!' });
    expect(firstCached).toEqual(withoutCache);
    expect(secondCached).toEqual(withoutCache);
    expect(loader).toHaveBeenCalledTimes(3);
    expect([...backend.values.keys()].some((entry) => entry.includes(':cache:data:'))).toBe(false);
  });

  it('serves validated JSON on hits and hashes sensitive key material', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const key = cacheKeys.publicEcommerceCategories('site-private-id');
    const loader = vi.fn(async () => categories);

    const first = await service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 100, jitterRatio: 0.15 });
    const second = await service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 100, jitterRatio: 0.15 });

    expect(first).toEqual(categories);
    expect(second).toEqual(categories);
    expect(loader).toHaveBeenCalledOnce();
    expect(service.getMetrics()).toMatchObject({ misses: 1, hits: 1, writes: 1 });
    expect(backend.ttls).toEqual([100]);
    const dataKeys = [...backend.values.keys()].filter((entry) => entry.includes(':cache:data:'));
    expect(dataKeys).toHaveLength(1);
    expect(dataKeys[0]).not.toContain('site-private-id');
  });

  it('hashes exact product lookup pointers instead of storing identifiers in Redis keys', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const identifier = 'classic-shoe';
    await service.getOrLoad(
      cacheKeys.publicEcommerceProductLookup('site-private-id', identifier),
      z.string().nullable(),
      async () => 'product-123',
      { ttlSeconds: 30 },
    );

    const keys = [...backend.values.keys()];
    expect(keys.some((key) => key.includes(identifier) || key.includes('site-private-id'))).toBe(false);
    expect(keys.some((key) => key.includes(':cache:data:'))).toBe(true);
  });

  it('rejects malformed cached payloads and reloads from PostgreSQL', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const key = cacheKeys.publicEcommerceCategories('site-1');
    await service.getOrLoad(key, categorySchema, async () => categories, { ttlSeconds: 60 });
    const dataKey = [...backend.values.keys()].find((entry) => entry.includes(':cache:data:'))!;
    backend.values.set(dataKey, JSON.stringify([{ id: 'incomplete' }]));
    const loader = vi.fn(async () => categories);

    const result = await service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 60 });

    expect(result).toEqual(categories);
    expect(loader).toHaveBeenCalledOnce();
    expect(service.getMetrics().invalidPayloads).toBe(1);
  });

  it('falls back cleanly when Redis is not configured', async () => {
    const service = makeService(null);
    const loader = vi.fn(async () => categories);

    await expect(service.getOrLoad(
      cacheKeys.publicEcommerceCategories('site-1'),
      categorySchema,
      loader,
      { ttlSeconds: 60 },
    )).resolves.toEqual(categories);
    expect(loader).toHaveBeenCalledOnce();
    expect(service.getMetrics()).toMatchObject({ bypasses: 1, backendErrors: 0 });
  });

  it('fails open on Redis read/write failures and preserves loader errors', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    backend.failReads = true;
    const result = await service.getOrLoad(cacheKeys.publicEcommerceCategories('site-1'), categorySchema, async () => categories, { ttlSeconds: 60 });
    expect(result).toEqual(categories);
    expect(service.getMetrics()).toMatchObject({ backendErrors: 1, bypasses: 1 });

    backend.failReads = false;
    backend.failWrites = true;
    const secondService = makeService(backend);
    const secondResult = await secondService.getOrLoad(cacheKeys.publicEcommerceCategories('site-2'), categorySchema, async () => categories, { ttlSeconds: 60 });
    expect(secondResult).toEqual(categories);
    expect(secondService.getMetrics().backendErrors).toBe(1);

    await expect(secondService.getOrLoad(
      cacheKeys.publicEcommerceBrands('site-3'),
      z.array(z.object({ id: z.string() })),
      async () => { throw new Error('database failed'); },
      { ttlSeconds: 60 },
    )).rejects.toThrow('database failed');
  });

  it('coalesces simultaneous cache misses within one process', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    let release!: (value: CategoryRow[]) => void;
    const delayed = new Promise<CategoryRow[]>((resolve) => { release = resolve; });
    const loader = vi.fn(() => delayed);
    const key = cacheKeys.publicEcommerceCategories('site-1');

    const first = service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 60 });
    const second = service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 60 });
    release(categories);

    await expect(Promise.all([first, second])).resolves.toEqual([categories, categories]);
    expect(loader).toHaveBeenCalledOnce();
    expect(service.getMetrics().singleFlightJoins).toBe(1);
  });

  it('does not join an old-generation load after post-commit invalidation', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const key = cacheKeys.publicEcommerceCategories('site-1');
    let releaseOld!: (value: CategoryRow[]) => void;
    const oldValue = new Promise<CategoryRow[]>((resolve) => { releaseOld = resolve; });
    const oldLoader = vi.fn(() => oldValue);

    const oldRequest = service.getOrLoad(key, categorySchema, oldLoader, { ttlSeconds: 60 });
    await vi.waitFor(() => expect(oldLoader).toHaveBeenCalledOnce());
    await service.invalidateDomains([CACHE_DOMAINS.ecommercePublicCatalogue]);

    const updated = [{ id: 'cat-2', name: 'Bags', slug: 'bags', parentId: null, productCount: 2 }];
    const newLoader = vi.fn(async () => updated);
    await expect(service.getOrLoad(key, categorySchema, newLoader, { ttlSeconds: 60 })).resolves.toEqual(updated);
    releaseOld(categories);
    await expect(oldRequest).resolves.toEqual(categories);

    await expect(service.getOrLoad(key, categorySchema, async () => { throw new Error('new generation cache expected'); }, { ttlSeconds: 60 }))
      .resolves.toEqual(updated);
    expect(newLoader).toHaveBeenCalledOnce();
  });

  it('serves a stale catalogue entry while one background refresh runs', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const key = cacheKeys.publicEcommerceCategories('site-1');
    const start = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(start);
    await service.getOrLoad(key, categorySchema, async () => categories, {
      ttlSeconds: 10,
      staleWhileRevalidateSeconds: 5,
    });

    vi.spyOn(Date, 'now').mockReturnValue(start + 11_000);
    let finishRefresh!: (value: CategoryRow[]) => void;
    const refresh = new Promise<CategoryRow[]>((resolve) => { finishRefresh = resolve; });
    const refreshLoader = vi.fn(() => refresh);
    const stale = await service.getOrLoad(key, categorySchema, refreshLoader, {
      ttlSeconds: 10,
      staleWhileRevalidateSeconds: 5,
    });

    expect(stale).toEqual(categories);
    expect(refreshLoader).toHaveBeenCalledOnce();
    expect(service.getMetrics()).toMatchObject({ staleServes: 1, backgroundRefreshes: 1 });

    const updated = [{ id: 'cat-2', name: 'Bags', slug: 'bags', parentId: null, productCount: 2 }];
    finishRefresh(updated);
    await new Promise<void>((resolve) => setImmediate(resolve));

    const fresh = await service.getOrLoad(key, categorySchema, async () => { throw new Error('fresh cache expected'); }, {
      ttlSeconds: 10,
      staleWhileRevalidateSeconds: 5,
    });
    expect(fresh).toEqual(updated);
    expect(service.getMetrics().writes).toBe(2);
  });

  it('uses a new generation after post-commit invalidation', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const key = cacheKeys.publicEcommerceCategories('site-1');
    const loader = vi.fn(async () => categories);

    await service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 60 });
    await service.invalidateDomains([CACHE_DOMAINS.ecommercePublicCatalogue]);
    await service.getOrLoad(key, categorySchema, loader, { ttlSeconds: 60 });

    expect(loader).toHaveBeenCalledTimes(2);
    expect(service.getMetrics().invalidations).toBe(1);
    expect(service.getMetrics().misses).toBe(2);
  });

  it('keeps public configuration and catalogue invalidation generations separate', async () => {
    const backend = new MemoryCacheBackend();
    const service = makeService(backend);
    const configKey = cacheKeys.publicEcommerceConfig('site-1');
    const catalogueKey = cacheKeys.publicEcommerceCategories('site-1');
    const configSchema = z.object({ currency: z.string() }).strict();
    const configLoader = vi.fn(async () => ({ currency: 'BDT' }));
    const categoryLoader = vi.fn(async () => categories);

    await service.getOrLoad(configKey, configSchema, configLoader, { ttlSeconds: 60 });
    await service.getOrLoad(catalogueKey, categorySchema, categoryLoader, { ttlSeconds: 60 });
    await service.invalidateDomains([CACHE_DOMAINS.ecommercePublicCatalogue]);
    await service.getOrLoad(configKey, configSchema, async () => { throw new Error('config cache expected'); }, { ttlSeconds: 60 });
    await service.getOrLoad(catalogueKey, categorySchema, categoryLoader, { ttlSeconds: 60 });

    expect(configLoader).toHaveBeenCalledOnce();
    expect(categoryLoader).toHaveBeenCalledTimes(2);

    await service.invalidateDomains([CACHE_DOMAINS.ecommercePublicConfig]);
    await service.getOrLoad(configKey, configSchema, configLoader, { ttlSeconds: 60 });
    expect(configLoader).toHaveBeenCalledTimes(2);
  });

  it('keeps invalidation failures non-fatal and jitters TTLs within bounds', async () => {
    const backend = new MemoryCacheBackend();
    backend.failInvalidations = true;
    const service = makeService(backend);

    await expect(service.invalidateDomains([CACHE_DOMAINS.ecommercePublicCatalogue])).resolves.toBeUndefined();
    expect(service.getMetrics().invalidationErrors).toBe(1);
    expect(jitteredTtlSeconds(100, 0.15, () => 0)).toBe(85);
    expect(jitteredTtlSeconds(100, 0.15, () => 1)).toBe(115);
    expect(jitteredTtlSeconds(0, 0.5, () => 0.5)).toBe(1);
  });
});
