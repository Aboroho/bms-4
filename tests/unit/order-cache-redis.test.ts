import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CacheBackend } from '@/lib/cache/core';
import { createRedisOrderDetailCacheStore } from '@/features/orders/infrastructure/cache/order-cache-redis';
import { mergeOrderCacheIndexRefs, orderCacheIndexKeys, type OrderCacheIndexRefs } from '@/features/orders/infrastructure/cache/order-cache-core';

const redisUrl = process.env.REDIS_TEST_URL;
const redisDescribe = redisUrl ? describe : describe.skip;
const secret = 'redis-order-cache-integration-secret-with-sufficient-entropy';

redisDescribe('Redis Lua order-detail cache adapter', () => {
  let redis: Redis;
  let backend: CacheBackend;

  beforeAll(async () => {
    redis = new Redis(redisUrl!, { maxRetriesPerRequest: 1, connectTimeout: 1_000 });
    await redis.ping();
    backend = {
      get: (key) => redis.get(key),
      set: (key, value, ttlSeconds) => redis.set(key, value, 'EX', ttlSeconds),
      del: (key) => redis.del(key),
      incr: (key) => redis.incr(key),
      eval: (script, numberOfKeys, ...keysAndArgs) => redis.eval(script, numberOfKeys, ...keysAndArgs),
      smembers: (key) => redis.smembers(key),
      sscan: async (key, cursor, count) => {
        const [next, members] = await redis.sscan(key, cursor, 'COUNT', count);
        return [next, members];
      },
    };
  });

  afterAll(async () => {
    if (redis) await redis.quit();
  });

  it('atomically removes a deleted order without disturbing shared-index members or allowing stale writes', async () => {
    const prefix = `order-cache-test-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const store = createRedisOrderDetailCacheStore(backend, prefix);
    const sharedPhone = '01712345678';
    const refsA = orderCacheIndexKeys({
      orderId: 'order-a', code: 'A-100', phones: [sharedPhone],
      consignments: [{ provider: 'Pathao', id: 'CN-A' }], prefix, secret,
    });
    const refsB = orderCacheIndexKeys({
      orderId: 'order-b', code: 'B-200', phones: [sharedPhone],
      consignments: [{ provider: 'Pathao', id: 'CN-B' }], prefix, secret,
    });
    const allRefs = mergeOrderCacheIndexRefs(refsA, refsB);
    const ttlSeconds = 60;
    const envelope = (orderId: string, generation: string) => JSON.stringify({ version: 1, orderId, generation, payload: {} });
    const write = (orderId: string, generation: string, refs: OrderCacheIndexRefs) => store.writeOrder({
      orderId,
      generation,
      serialized: envelope(orderId, generation),
      refs,
      previousRefs: refs,
      ttlSeconds,
    });

    try {
      await expect(write('order-a', '1', refsA)).resolves.toBe(true);
      await expect(write('order-b', '1', refsB)).resolves.toBe(true);
      expect(await store.readSetIds(refsA.phoneKeys[0])).toEqual(expect.arrayContaining(['order-a', 'order-b']));
      expect(await store.readMappedId(refsA.codeKeys[0])).toBe('order-a');

      await store.invalidateOrder({ orderId: 'order-a', generation: '2', isDeleted: true, refs: refsA, ttlSeconds });
      expect(await store.readOrder('order-a')).toBeNull();
      expect(await store.readMappedId(refsA.idKeys[0])).toBeNull();
      expect(await store.readMappedId(refsA.codeKeys[0])).toBeNull();
      expect(await store.readSetIds(refsA.phoneKeys[0])).toEqual(['order-b']);
      expect(await write('order-a', '1', refsA)).toBe(false);

      // Delivery of the same durable outbox event more than once is harmless.
      await store.invalidateOrder({ orderId: 'order-a', generation: '2', isDeleted: true, refs: refsA, ttlSeconds });
      expect(await store.readSetIds(refsA.phoneKeys[0])).toEqual(['order-b']);
    } finally {
      const redisKeys = [
        ...allRefs.dataKeys,
        ...allRefs.idKeys,
        ...allRefs.codeKeys,
        ...allRefs.phoneKeys,
        ...allRefs.consignmentKeys,
        `${prefix}:{order-detail-v2}:fence:order-a`,
        `${prefix}:{order-detail-v2}:fence:order-b`,
      ];
      await redis.del(...redisKeys);
    }
  });
});
