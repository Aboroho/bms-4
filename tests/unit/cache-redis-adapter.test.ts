import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const redisState = vi.hoisted(() => ({
  constructed: 0,
  connectCalls: 0,
  failConnect: false,
  failGet: false,
  values: new Map<string, string>(),
}));

vi.mock('ioredis', () => ({
  default: class MockRedis {
    status = 'wait';

    constructor() {
      redisState.constructed += 1;
    }

    on() {
      return this;
    }

    async connect() {
      redisState.connectCalls += 1;
      if (redisState.failConnect) {
        this.status = 'end';
        throw new Error('Redis unavailable');
      }
      this.status = 'ready';
    }

    async get(key: string) {
      if (redisState.failGet) throw new Error('Redis command failed');
      return redisState.values.get(key) ?? null;
    }

    async set(key: string, value: string) {
      redisState.values.set(key, value);
      return 'OK';
    }

    async del(key: string) {
      return Number(redisState.values.delete(key));
    }

    async incr(key: string) {
      const next = Number(redisState.values.get(key) ?? '0') + 1;
      redisState.values.set(key, String(next));
      return next;
    }

    disconnect() {
      this.status = 'end';
      return this;
    }

    async quit() {
      this.status = 'end';
      return 'OK';
    }
  },
}));

const previousEnv = {
  cacheEnabled: process.env.CACHE_ENABLED,
  redisUrl: process.env.REDIS_URL,
  failureCooldown: process.env.CACHE_FAILURE_COOLDOWN_MS,
};

function setRedisEnvironment() {
  process.env.CACHE_ENABLED = 'true';
  process.env.REDIS_URL = 'redis://cache.test:6379/0';
  process.env.CACHE_FAILURE_COOLDOWN_MS = '5000';
}

function resetRedisState() {
  redisState.constructed = 0;
  redisState.connectCalls = 0;
  redisState.failConnect = false;
  redisState.failGet = false;
  redisState.values.clear();
}

const categorySchema = z.array(z.object({ id: z.string() }).strict());
const categories = [{ id: 'category-1' }];

async function importCache() {
  vi.resetModules();
  return import('@/lib/cache');
}

afterEach(async () => {
  const cache = await import('@/lib/cache');
  await cache.closeCacheConnection();
  vi.useRealTimers();
  resetRedisState();
  if (previousEnv.cacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = previousEnv.cacheEnabled;
  if (previousEnv.redisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = previousEnv.redisUrl;
  if (previousEnv.failureCooldown === undefined) delete process.env.CACHE_FAILURE_COOLDOWN_MS;
  else process.env.CACHE_FAILURE_COOLDOWN_MS = previousEnv.failureCooldown;
});

describe('optional Redis adapter failure handling', () => {
  it('does not create a Redis client when cache is disabled by environment', async () => {
    setRedisEnvironment();
    process.env.CACHE_ENABLED = 'false';
    const cache = await importCache();
    const result = await cache.cacheAside(
      cache.cacheKeys.publicEcommerceCategories('site-1'),
      categorySchema,
      async () => categories,
      { ttlSeconds: 60 },
    );

    expect(result).toEqual(categories);
    expect(redisState.constructed).toBe(0);
  });

  it('fails open and suppresses reconnects during the connection-failure cooldown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00.000Z'));
    setRedisEnvironment();
    redisState.failConnect = true;
    const cache = await importCache();
    const loader = vi.fn(async () => categories);
    const key = cache.cacheKeys.publicEcommerceCategories('site-1');

    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);
    redisState.failConnect = false;
    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);

    expect(loader).toHaveBeenCalledTimes(2);
    expect(redisState.constructed).toBe(1);

    vi.setSystemTime(new Date('2026-12-13T00:00:05.001Z'));
    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);
    expect(redisState.constructed).toBe(2);
    expect(redisState.connectCalls).toBe(2);
    await cache.closeCacheConnection();
  });

  it('fails open and cools down after a Redis command error', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T00:00:00.000Z'));
    setRedisEnvironment();
    redisState.failGet = true;
    const cache = await importCache();
    const loader = vi.fn(async () => categories);
    const key = cache.cacheKeys.publicEcommerceCategories('site-1');

    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);
    redisState.failGet = false;
    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);
    expect(redisState.constructed).toBe(1);

    vi.setSystemTime(new Date('2026-12-13T00:00:05.001Z'));
    await expect(cache.cacheAside(key, categorySchema, loader, { ttlSeconds: 60 })).resolves.toEqual(categories);
    expect(redisState.constructed).toBe(2);
    expect(loader).toHaveBeenCalledTimes(3);
    await cache.closeCacheConnection();
  });
});
