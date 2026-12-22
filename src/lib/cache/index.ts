import 'server-only';

import Redis from 'ioredis';
import type { ZodType } from 'zod';
import { can } from '@/lib/auth/authorize';
import {
  createCacheService,
  type CacheBackend,
  type CacheDomain,
  type CacheKeyDescriptor,
  type CacheMetrics,
  type CacheOptions,
} from '@/lib/cache/core';

export {
  CACHE_DOMAINS,
  cacheKeys,
  jitteredTtlSeconds,
  type CacheDomain,
  type CacheKeyDescriptor,
  type CacheMetrics,
  type PublicEcommerceProductCacheParams,
} from '@/lib/cache/core';

const DEFAULT_PREFIX = 'bms';
const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 500;
const DEFAULT_FAILURE_COOLDOWN_MS = 5_000;

let redisClient: Redis | null = null;
let redisUnavailableUntil = 0;
let connectPromise: Promise<void> | null = null;
let warnedMissingUrl = false;
let warnedInvalidUrl = false;
let metricsTimer: ReturnType<typeof setInterval> | null = null;

function enabled(): boolean {
  return process.env.CACHE_ENABLED?.trim().toLowerCase() === 'true';
}

function safeInteger(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function prefix(): string {
  const configured = process.env.CACHE_PREFIX?.trim() ?? DEFAULT_PREFIX;
  return /^[A-Za-z0-9:_-]{1,50}$/.test(configured) ? configured : DEFAULT_PREFIX;
}

function isRedisReady(client: Redis): boolean {
  return client.status === 'ready';
}

function markRedisUnavailable(client: Redis): void {
  if (redisClient !== client) return;
  redisUnavailableUntil = Date.now() + safeInteger(process.env.CACHE_FAILURE_COOLDOWN_MS, DEFAULT_FAILURE_COOLDOWN_MS, 500, 60_000);
  redisClient = null;
  connectPromise = null;
  if (client.status !== 'end') client.disconnect();
}

function createRedisClient(): Redis | null {
  if (!enabled()) return null;
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    if (!warnedMissingUrl) {
      warnedMissingUrl = true;
      console.warn('[cache] CACHE_ENABLED is true but REDIS_URL is empty; using PostgreSQL without Redis.');
    }
    return null;
  }

  try {
    const client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: safeInteger(process.env.CACHE_CONNECT_TIMEOUT_MS, DEFAULT_CONNECT_TIMEOUT_MS, 100, 5_000),
      commandTimeout: safeInteger(process.env.CACHE_COMMAND_TIMEOUT_MS, 500, 100, 5_000),
      // A failed request must not sit in a reconnect queue. The next request can
      // create a fresh lazy connection, while this request falls back to PG.
      retryStrategy: () => null,
      autoResubscribe: false,
      autoResendUnfulfilledCommands: false,
    });
    // ioredis emits errors in addition to rejecting the command promise. Keep
    // the event handled without printing URLs, credentials, or command payloads.
    client.on('error', () => undefined);
    return client;
  } catch {
    if (!warnedInvalidUrl) {
      warnedInvalidUrl = true;
      console.warn('[cache] REDIS_URL is invalid; using PostgreSQL without Redis.');
    }
    return null;
  }
}

async function readyRedisClient(): Promise<Redis | null> {
  if (!enabled()) return null;
  if (!redisClient || redisClient.status === 'end') {
    redisClient = createRedisClient();
    connectPromise = null;
  }
  const client = redisClient;
  if (!client) return null;
  if (isRedisReady(client)) return client;

  try {
    if (client.status === 'wait' && !connectPromise) {
      const wrapped = client.connect().finally(() => {
        if (connectPromise === wrapped) connectPromise = null;
      });
      connectPromise = wrapped;
    }
    if (connectPromise) await connectPromise;
    if (!isRedisReady(client)) throw new Error('Redis did not become ready.');
    return client;
  } catch (error) {
    markRedisUnavailable(client);
    throw error;
  }
}

async function backend(): Promise<CacheBackend | null> {
  if (Date.now() < redisUnavailableUntil) return null;
  const client = await readyRedisClient();
  if (!client) return null;
  const connectedClient = client;

  async function run<T>(command: () => Promise<T>): Promise<T> {
    try {
      const result = await command();
      // Do not let a stale in-flight success from a discarded client clear a
      // cooldown caused by another command on that same client.
      if (redisClient === connectedClient && isRedisReady(connectedClient)) redisUnavailableUntil = 0;
      return result;
    } catch (error) {
      markRedisUnavailable(connectedClient);
      throw error;
    }
  }

  return {
    get: (key) => run(() => connectedClient.get(key)),
    set: (key, value, ttlSeconds) => run(() => connectedClient.set(key, value, 'EX', ttlSeconds)),
    del: (key) => run(() => connectedClient.del(key)),
    incr: (key) => run(() => connectedClient.incr(key)),
    eval: (script, numberOfKeys, ...keysAndArgs) => run(() => connectedClient.eval(script, numberOfKeys, ...keysAndArgs)),
    smembers: (key) => run(() => connectedClient.smembers(key)),
    sscan: async (key, cursor, count) => {
      const [nextCursor, members] = await run(() => connectedClient.sscan(key, cursor, 'COUNT', count));
      return [nextCursor, members];
    },
  };
}

const service = createCacheService({
  enabled,
  backend,
  prefix,
  maxEntryBytes: safeInteger(process.env.CACHE_MAX_ENTRY_BYTES, DEFAULT_MAX_ENTRY_BYTES, 1_024, 10 * 1024 * 1024),
});

function startMetricsLoggingIfRequested(): void {
  if (process.env.CACHE_METRICS_LOGGING?.trim().toLowerCase() !== 'true' || metricsTimer) return;
  const intervalMs = safeInteger(process.env.CACHE_METRICS_INTERVAL_MS, 60_000, 10_000, 3_600_000);
  metricsTimer = setInterval(() => {
    const metrics = service.getMetrics();
    const activity = Object.values(metrics).some((value) => value > 0);
    if (activity) console.info('[cache-metrics]', JSON.stringify(metrics));
    service.resetMetrics();
  }, intervalMs);
  metricsTimer.unref?.();
}

startMetricsLoggingIfRequested();

export async function cacheAside<T>(
  key: CacheKeyDescriptor,
  schema: ZodType<T>,
  loader: () => Promise<T>,
  options: CacheOptions,
): Promise<T> {
  return service.getOrLoad(key, schema, loader, options);
}

/** Access the shared Redis connection for dedicated cache adapters. */
export async function withCacheBackend<T>(
  operation: (backend: CacheBackend, safePrefix: string) => Promise<T> | T,
): Promise<{ available: true; value: T } | { available: false }> {
  if (!enabled()) return { available: false };
  let connected: CacheBackend | null;
  try {
    connected = await backend();
  } catch {
    service.recordBackendError();
    return { available: false };
  }
  if (!connected) return { available: false };
  try {
    return { available: true, value: await operation(connected, prefix()) };
  } catch {
    service.recordBackendError();
    return { available: false };
  }
}

export function recordCacheBackendError(): void {
  service.recordBackendError();
}

export function recordOrderCacheMetric(name: 'orderHits' | 'orderMisses' | 'orderWrites' | 'orderInvalidations' | 'orderInvalidationErrors'): void {
  service.recordOrderMetric(name);
}

/**
 * Call only after the database transaction/write has successfully committed.
 * Generation-based invalidation is cross-process and leaves old entries to
 * expire naturally; if Redis is unavailable, bounded TTLs remain the fallback.
 */
export async function invalidateCacheDomainsAfterCommit(domains: CacheDomain | readonly CacheDomain[]): Promise<void> {
  const unique = typeof domains === 'string' ? [domains] : domains;
  await service.invalidateDomains(unique);
}

export function getCacheMetrics(): CacheMetrics {
  return service.getMetrics();
}

/** Exposed for orderly shutdown in scripts/tests; safe when Redis was unused. */
export async function closeCacheConnection(): Promise<void> {
  const client = redisClient;
  redisClient = null;
  connectPromise = null;
  redisUnavailableUntil = 0;
  if (client && client.status !== 'end') await client.quit().catch(() => client.disconnect());
}
