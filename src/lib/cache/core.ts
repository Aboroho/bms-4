import { createHash } from 'node:crypto';
import type { ZodType } from 'zod';

export const CACHE_DOMAINS = {
  ecommercePublicCatalogue: 'ecommerce-public-catalogue',
  ecommercePublicConfig: 'ecommerce-public-config',
} as const;

export type CacheDomain = (typeof CACHE_DOMAINS)[keyof typeof CACHE_DOMAINS];

/**
 * Cache keys are intentionally modelled as a discriminated union. New cached
 * reads should add a typed descriptor here rather than assembling Redis keys
 * at call sites. Never put credentials, phone numbers, or other PII in a key.
 */
export type PublicEcommerceProductCacheParams = {
  q: string | null;
  page: number;
  pageSize: number;
  productId: string | null;
  productSlug: string | null;
  excludeProductId: string | null;
  category: string | null;
  brand: string | null;
  featured: boolean | null;
  minPrice: string | null;
  maxPrice: string | null;
  sort: 'title' | 'newest' | 'price_asc' | 'price_desc' | null;
};

export type CacheKeyDescriptor =
  | { domain: typeof CACHE_DOMAINS.ecommercePublicCatalogue; resource: 'categories' | 'brands'; siteId: string }
  | { domain: typeof CACHE_DOMAINS.ecommercePublicCatalogue; resource: 'products'; siteId: string; params: PublicEcommerceProductCacheParams }
  | { domain: typeof CACHE_DOMAINS.ecommercePublicCatalogue; resource: 'product-lookup'; siteId: string; identifierHash: string }
  | { domain: typeof CACHE_DOMAINS.ecommercePublicConfig; resource: 'site-config'; siteId: string };

export const cacheKeys = {
  publicEcommerceCategories(siteId: string): CacheKeyDescriptor {
    return { domain: CACHE_DOMAINS.ecommercePublicCatalogue, resource: 'categories', siteId };
  },
  publicEcommerceBrands(siteId: string): CacheKeyDescriptor {
    return { domain: CACHE_DOMAINS.ecommercePublicCatalogue, resource: 'brands', siteId };
  },
  publicEcommerceProducts(siteId: string, params: PublicEcommerceProductCacheParams): CacheKeyDescriptor {
    return { domain: CACHE_DOMAINS.ecommercePublicCatalogue, resource: 'products', siteId, params };
  },
  publicEcommerceProductLookup(siteId: string, identifier: string): CacheKeyDescriptor {
    return { domain: CACHE_DOMAINS.ecommercePublicCatalogue, resource: 'product-lookup', siteId, identifierHash: digest(identifier) };
  },
  publicEcommerceConfig(siteId: string): CacheKeyDescriptor {
    return { domain: CACHE_DOMAINS.ecommercePublicConfig, resource: 'site-config', siteId };
  },
};

export interface CacheBackend {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  incr(key: string): Promise<number>;
  /** Optional operations used by the order cache's atomic Lua/index adapter. */
  eval?(script: string, numberOfKeys: number, ...keysAndArgs: string[]): Promise<unknown>;
  smembers?(key: string): Promise<string[]>;
  sscan?(key: string, cursor: string, count: number): Promise<[string, string[]]>;
}

export type CacheMetrics = {
  hits: number;
  misses: number;
  staleServes: number;
  backgroundRefreshes: number;
  backgroundRefreshErrors: number;
  bypasses: number;
  backendErrors: number;
  invalidPayloads: number;
  writes: number;
  oversizeSkips: number;
  invalidations: number;
  invalidationErrors: number;
  singleFlightJoins: number;
  orderHits: number;
  orderMisses: number;
  orderWrites: number;
  orderInvalidations: number;
  orderInvalidationErrors: number;
};

export type CacheOptions = {
  ttlSeconds: number;
  jitterRatio?: number;
  /** Keep entries available for this extra interval while refresh runs in the background. */
  staleWhileRevalidateSeconds?: number;
};

type CacheServiceDependencies = {
  enabled: () => boolean;
  backend: () => Promise<CacheBackend | null>;
  prefix: () => string;
  maxEntryBytes?: number;
  random?: () => number;
};

type LoadAndCacheResult<T> = {
  value: T;
  cached: boolean;
};

type DecodedCacheEntry<T> = {
  value: T;
  freshUntil: number;
};

const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024;
const DEFAULT_BACKGROUND_REFRESH_RETRY_MS = 5_000;
const MAX_STALE_WHILE_REVALIDATE_SECONDS = 24 * 60 * 60;
const CACHE_DATA_VERSION = 'v2';

const EMPTY_METRICS = (): CacheMetrics => ({
  hits: 0,
  misses: 0,
  staleServes: 0,
  backgroundRefreshes: 0,
  backgroundRefreshErrors: 0,
  bypasses: 0,
  backendErrors: 0,
  invalidPayloads: 0,
  writes: 0,
  oversizeSkips: 0,
  invalidations: 0,
  invalidationErrors: 0,
  singleFlightJoins: 0,
  orderHits: 0,
  orderMisses: 0,
  orderWrites: 0,
  orderInvalidations: 0,
  orderInvalidationErrors: 0,
});

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
  return `{${fields.join(',')}}`;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

export function jitteredTtlSeconds(ttlSeconds: number, jitterRatio = 0.1, random = Math.random): number {
  const safeTtl = Number.isFinite(ttlSeconds) ? Math.max(1, Math.floor(ttlSeconds)) : 1;
  const safeJitter = Number.isFinite(jitterRatio) ? Math.max(0, Math.min(jitterRatio, 0.5)) : 0;
  const factor = 1 - safeJitter + random() * safeJitter * 2;
  return Math.max(1, Math.round(safeTtl * factor));
}

function cacheDescriptorId(descriptor: CacheKeyDescriptor): string {
  return digest(stableJson(descriptor));
}

function safeStaleSeconds(value: number | undefined): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_STALE_WHILE_REVALIDATE_SECONDS, Math.floor(value ?? 0)));
}

function decodeCacheEntry<T>(raw: string, schema: ZodType<T>): DecodedCacheEntry<T> | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
  const envelope = decoded as { value?: unknown; freshUntil?: unknown };
  if (!('value' in envelope) || typeof envelope.freshUntil !== 'number' || !Number.isFinite(envelope.freshUntil)) return null;
  const parsed = schema.safeParse(envelope.value);
  if (!parsed.success || !isStableCacheValue(parsed.data, schema)) return null;
  return { value: parsed.data, freshUntil: envelope.freshUntil };
}

/** Only cache values whose parsed output stays equivalent after JSON round-tripping. */
function isStableCacheValue<T>(value: T, schema: ZodType<T>): boolean {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return false;
  }
  if (serialized === undefined) return false;

  try {
    const roundTripped = JSON.parse(serialized) as unknown;
    const parsed = schema.safeParse(roundTripped);
    return parsed.success && stableJson(parsed.data) === stableJson(value);
  } catch {
    return false;
  }
}

/**
 * Testable cache-aside implementation. Redis connectivity/commands are supplied
 * by the server-only adapter; a backend failure always falls back to PostgreSQL.
 */
export function createCacheService(dependencies: CacheServiceDependencies) {
  const inFlight = new Map<string, Promise<unknown>>();
  const backgroundRefreshes = new Map<string, Promise<void>>();
  const backgroundRefreshRetryAt = new Map<string, number>();
  const metrics = EMPTY_METRICS();
  const configuredEntryBytes = dependencies.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxEntryBytes = Number.isFinite(configuredEntryBytes)
    ? Math.max(1, Math.floor(configuredEntryBytes))
    : DEFAULT_MAX_ENTRY_BYTES;
  const random = dependencies.random ?? Math.random;

  async function withSingleFlight<T>(id: string, work: () => Promise<T>): Promise<T> {
    const existing = inFlight.get(id);
    if (existing) {
      metrics.singleFlightJoins += 1;
      return existing as Promise<T>;
    }

    const pending = work().finally(() => {
      if (inFlight.get(id) === pending) inFlight.delete(id);
    });
    inFlight.set(id, pending);
    return pending;
  }

  async function loadAndCache<T>(
    backend: CacheBackend,
    dataKey: string,
    schema: ZodType<T>,
    loader: () => Promise<T>,
    options: CacheOptions,
    staleSeconds: number,
  ): Promise<LoadAndCacheResult<T>> {
    const loaded = await loader();
    const parsed = schema.safeParse(loaded);
    if (!parsed.success) return { value: loaded, cached: false };
    if (!isStableCacheValue(parsed.data, schema)) return { value: parsed.data, cached: false };

    const ttlSeconds = jitteredTtlSeconds(options.ttlSeconds, options.jitterRatio, random);
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify({ value: parsed.data, freshUntil: Date.now() + ttlSeconds * 1_000 });
    } catch {
      return { value: parsed.data, cached: false };
    }
    if (serialized === undefined) return { value: parsed.data, cached: false };
    if (Buffer.byteLength(serialized, 'utf8') > maxEntryBytes) {
      metrics.oversizeSkips += 1;
      return { value: parsed.data, cached: false };
    }

    try {
      await backend.set(dataKey, serialized, ttlSeconds + staleSeconds);
      metrics.writes += 1;
      return { value: parsed.data, cached: true };
    } catch {
      metrics.backendErrors += 1;
      return { value: parsed.data, cached: false };
    }
  }

  function scheduleBackgroundRefresh<T>(
    id: string,
    work: () => Promise<LoadAndCacheResult<T>>,
  ): void {
    const retryAt = backgroundRefreshRetryAt.get(id) ?? 0;
    if (backgroundRefreshes.has(id) || Date.now() < retryAt) return;

    metrics.backgroundRefreshes += 1;
    const pending = Promise.resolve()
      .then(work)
      .then((result) => {
        if (!result.cached) throw new Error('Cache refresh did not write a valid entry.');
        backgroundRefreshRetryAt.delete(id);
      })
      .catch(() => {
        metrics.backgroundRefreshErrors += 1;
        backgroundRefreshRetryAt.set(id, Date.now() + DEFAULT_BACKGROUND_REFRESH_RETRY_MS);
      })
      .finally(() => {
        if (backgroundRefreshes.get(id) === pending) backgroundRefreshes.delete(id);
      });
    backgroundRefreshes.set(id, pending);
  }

  async function getOrLoad<T>(
    descriptor: CacheKeyDescriptor,
    schema: ZodType<T>,
    loader: () => Promise<T>,
    options: CacheOptions,
  ): Promise<T> {
    const loadWithoutCache = async () => {
      const loaded = await loader();
      const parsed = schema.safeParse(loaded);
      return parsed.success ? parsed.data : loaded;
    };

    if (!dependencies.enabled()) {
      metrics.bypasses += 1;
      return loadWithoutCache();
    }

    let backend: CacheBackend | null;
    try {
      backend = await dependencies.backend();
    } catch {
      metrics.backendErrors += 1;
      metrics.bypasses += 1;
      return loadWithoutCache();
    }
    if (!backend) {
      metrics.bypasses += 1;
      return loadWithoutCache();
    }

    const descriptorHash = cacheDescriptorId(descriptor);
    const generationKey = `${dependencies.prefix()}:cache:generation:v1:${descriptor.domain}`;
    let generation: string | null;
    try {
      generation = await backend.get(generationKey);
    } catch {
      metrics.backendErrors += 1;
      metrics.bypasses += 1;
      return loadWithoutCache();
    }
    const safeGeneration = generation && /^\d+$/.test(generation) ? generation : '0';
    const dataKey = `${dependencies.prefix()}:cache:data:${CACHE_DATA_VERSION}:${descriptor.domain}:${safeGeneration}:${descriptorHash}`;
    const singleFlightId = `${descriptor.domain}:${safeGeneration}:${descriptorHash}`;
    const staleSeconds = safeStaleSeconds(options.staleWhileRevalidateSeconds);

    let raw: string | null;
    try {
      raw = await backend.get(dataKey);
    } catch {
      metrics.backendErrors += 1;
      metrics.bypasses += 1;
      return loadWithoutCache();
    }

    if (raw !== null) {
      const entry = decodeCacheEntry(raw, schema);
      if (entry) {
        if (entry.freshUntil > Date.now()) {
          metrics.hits += 1;
          return entry.value;
        }
        if (staleSeconds > 0) {
          metrics.hits += 1;
          metrics.staleServes += 1;
          scheduleBackgroundRefresh(singleFlightId, () => withSingleFlight(
            singleFlightId,
            () => loadAndCache(backend!, dataKey, schema, loader, options, staleSeconds),
          ));
          return entry.value;
        }
      } else {
        metrics.invalidPayloads += 1;
        try {
          await backend.del(dataKey);
        } catch {
          metrics.backendErrors += 1;
        }
      }
    }

    metrics.misses += 1;
    const result = await withSingleFlight(
      singleFlightId,
      () => loadAndCache(backend!, dataKey, schema, loader, options, staleSeconds),
    );
    return result.value;
  }

  async function invalidateDomains(domains: readonly CacheDomain[]): Promise<void> {
    if (domains.length === 0 || !dependencies.enabled()) return;
    let backend: CacheBackend | null;
    try {
      backend = await dependencies.backend();
    } catch {
      metrics.invalidationErrors += 1;
      return;
    }
    if (!backend) return;

    const prefix = dependencies.prefix();
    const uniqueDomains = [...new Set(domains)];
    await Promise.all(uniqueDomains.map(async (domain) => {
      const key = `${prefix}:cache:generation:v1:${domain}`;
      try {
        await backend!.incr(key);
        metrics.invalidations += 1;
      } catch {
        // Short TTLs bound stale data if Redis is unavailable during invalidation.
        metrics.invalidationErrors += 1;
      }
      const flightPrefix = `${domain}:`;
      for (const retryId of backgroundRefreshRetryAt.keys()) {
        if (retryId.startsWith(flightPrefix)) backgroundRefreshRetryAt.delete(retryId);
      }
    }));
  }

  function getMetrics(): CacheMetrics {
    return { ...metrics };
  }

  function recordBackendError(): void {
    metrics.backendErrors += 1;
  }

  function recordOrderMetric(name: 'orderHits' | 'orderMisses' | 'orderWrites' | 'orderInvalidations' | 'orderInvalidationErrors'): void {
    metrics[name] += 1;
  }

  function resetMetrics(): void {
    Object.assign(metrics, EMPTY_METRICS());
  }

  return { getOrLoad, invalidateDomains, getMetrics, recordBackendError, recordOrderMetric, resetMetrics };
}
