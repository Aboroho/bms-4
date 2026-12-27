import { createHmac } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { normalizePhone } from '@/lib/validation/phone';
import { can } from '@/lib/auth/authorize';

export const ORDER_DETAIL_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const ORDER_CACHE_KEY_VERSION = 'order-detail-v2';
const CACHE_VALUE_MARKER = '__bms_order_detail_cache_v2__';

export type OrderCacheIndexRefs = {
  dataKeys: string[];
  idKeys: string[];
  codeKeys: string[];
  phoneKeys: string[];
  consignmentKeys: string[];
};

export type OrderCacheState = {
  generation: bigint | string;
  isDeleted: boolean;
  indexRefs: unknown;
};

export type OrderCacheSnapshot<T> = {
  aggregate: T | null;
  state: OrderCacheState | null;
};

export type EncodedOrderCacheEntry<T> = {
  version: 2;
  orderId: string;
  generation: string;
  payload: T;
};

export type OrderDetailCacheWrite = {
  orderId: string;
  generation: string;
  serialized: string;
  refs: OrderCacheIndexRefs;
  previousRefs: OrderCacheIndexRefs;
  ttlSeconds: number;
};

export type OrderDetailCacheInvalidation = {
  orderId: string;
  generation: string;
  isDeleted: boolean;
  refs: OrderCacheIndexRefs;
  ttlSeconds: number;
};

/** Redis-facing operations are atomic at the related-key boundary. */
export interface OrderDetailCacheStore {
  readOrder(orderId: string): Promise<string | null>;
  writeOrder(input: OrderDetailCacheWrite): Promise<boolean>;
  invalidateOrder(input: OrderDetailCacheInvalidation): Promise<void>;
  readMappedId(key: string): Promise<string | null>;
  readSetIds(key: string): Promise<string[]>;
}

export type OrderCacheMetric = 'orderHits' | 'orderMisses' | 'orderWrites' | 'orderInvalidations' | 'orderInvalidationErrors' | 'backendErrors';

export type OrderDetailCacheDependencies<T extends { id: string; code: string }> = {
  enabled: () => boolean;
  secret: () => string | null;
  prefix: () => string;
  store: () => Promise<OrderDetailCacheStore | null>;
  readState: (orderId: string) => Promise<OrderCacheState | null>;
  loadSnapshot: (orderId: string) => Promise<OrderCacheSnapshot<T>>;
  saveIndexRefs: (orderId: string, generation: string, refs: OrderCacheIndexRefs) => Promise<boolean>;
  indexValues: (aggregate: T) => { phones: string[]; consignments: Array<{ provider: string; id: string }> };
  maxEntryBytes?: number;
  recordMetric?: (metric: OrderCacheMetric) => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function safeOrderId(orderId: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(orderId);
}

function privateDigest(secret: string, domain: string, value: string): string {
  return createHmac('sha256', secret).update(`${domain}\0${value}`).digest('hex').slice(0, 40);
}

function namespace(prefix: string): string {
  const safePrefix = /^[A-Za-z0-9:_-]{1,50}$/.test(prefix) ? prefix : 'bms';
  return `${safePrefix}:{${ORDER_CACHE_KEY_VERSION}}:`;
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function normalizeConsignment(provider: string, consignmentId: string): string | null {
  const normalizedProvider = provider.trim().toLowerCase();
  const normalizedId = consignmentId.trim();
  return normalizedProvider && normalizedId ? `${normalizedProvider}\0${normalizedId}` : null;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

export function orderCacheIndexKeys(input: {
  orderId: string;
  code?: string | null;
  phones?: string[];
  consignments?: Array<{ provider: string; id: string }>;
  prefix: string;
  secret: string;
}): OrderCacheIndexRefs {
  if (!safeOrderId(input.orderId)) throw new Error('Invalid order identifier for cache key.');
  const base = namespace(input.prefix);
  const phoneKeys = dedupe((input.phones ?? []).flatMap((phone) => {
    const normalized = normalizePhone(phone)?.trim();
    return normalized ? [`${base}lookup:phone:${privateDigest(input.secret, 'phone', normalized)}`] : [];
  }));
  const consignmentKeys = dedupe((input.consignments ?? []).flatMap(({ provider, id }) => {
    const normalized = normalizeConsignment(provider, id);
    return normalized ? [`${base}lookup:consignment:${privateDigest(input.secret, 'consignment', normalized)}`] : [];
  }));
  const normalizedCode = input.code ? normalizeCode(input.code) : '';
  return {
    dataKeys: [`${base}data:${input.orderId}`],
    idKeys: [`${base}lookup:id:${privateDigest(input.secret, 'id', input.orderId)}`],
    codeKeys: normalizedCode ? [`${base}lookup:code:${privateDigest(input.secret, 'code', normalizedCode)}`] : [],
    phoneKeys,
    consignmentKeys,
  };
}

export function orderIdIndexKey(orderId: string, prefix: string, secret: string): string {
  if (!safeOrderId(orderId)) throw new Error('Invalid order identifier for cache key.');
  return `${namespace(prefix)}lookup:id:${privateDigest(secret, 'id', orderId)}`;
}

export function orderCodeIndexKey(code: string, prefix: string, secret: string): string {
  return `${namespace(prefix)}lookup:code:${privateDigest(secret, 'code', normalizeCode(code))}`;
}

export function orderPhoneIndexKey(phone: string, prefix: string, secret: string): string | null {
  const normalized = normalizePhone(phone)?.trim();
  if (!normalized) return null;
  return `${namespace(prefix)}lookup:phone:${privateDigest(secret, 'phone', normalized)}`;
}

export function orderConsignmentIndexKey(provider: string, consignmentId: string, prefix: string, secret: string): string | null {
  const normalized = normalizeConsignment(provider, consignmentId);
  if (!normalized) return null;
  return `${namespace(prefix)}lookup:consignment:${privateDigest(secret, 'consignment', normalized)}`;
}

function allKeys(refs: OrderCacheIndexRefs): string[] {
  return dedupe([
    ...refs.dataKeys,
    ...refs.idKeys,
    ...refs.codeKeys,
    ...refs.phoneKeys,
    ...refs.consignmentKeys,
  ]);
}

export function mergeOrderCacheIndexRefs(...values: Array<OrderCacheIndexRefs | null | undefined>): OrderCacheIndexRefs {
  const refs = values.filter((value): value is OrderCacheIndexRefs => Boolean(value));
  return {
    dataKeys: dedupe(refs.flatMap((value) => value.dataKeys)),
    idKeys: dedupe(refs.flatMap((value) => value.idKeys)),
    codeKeys: dedupe(refs.flatMap((value) => value.codeKeys)),
    phoneKeys: dedupe(refs.flatMap((value) => value.phoneKeys)),
    consignmentKeys: dedupe(refs.flatMap((value) => value.consignmentKeys)),
  };
}

/** Strictly validate the hashed Redis key references persisted in the DB outbox. */
export function parseOrderCacheIndexRefs(value: unknown): OrderCacheIndexRefs | null {
  if (!isRecord(value)) return null;
  const fields = ['dataKeys', 'idKeys', 'codeKeys', 'phoneKeys', 'consignmentKeys'] as const;
  const parsed: Partial<OrderCacheIndexRefs> = {};
  for (const field of fields) {
    const list = value[field];
    if (!Array.isArray(list) || list.length > 512 || list.some((entry) => typeof entry !== 'string' || entry.length > 250)) return null;
    parsed[field] = dedupe(list as string[]);
  }
  // Only cache-namespace keys can be supplied to the Lua scripts.
  const everyKey = allKeys(parsed as OrderCacheIndexRefs);
  if (everyKey.some((key) => !/^[A-Za-z0-9:_-]{1,50}:\{order-detail-v2\}:[A-Za-z0-9:_-]{1,180}$/.test(key))) return null;
  return parsed as OrderCacheIndexRefs;
}

function encodeTagged(value: unknown, seen: WeakSet<object>): unknown {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('Invalid date in order detail payload.');
    return { [CACHE_VALUE_MARKER]: { type: 'date', value: value.toISOString() } };
  }
  if (value instanceof Prisma.Decimal) {
    const decimal = value.toString();
    if (!value.isFinite() || !/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(decimal)) {
      throw new Error('Invalid decimal in order detail payload.');
    }
    return { [CACHE_VALUE_MARKER]: { type: 'decimal', value: decimal } };
  }
  if (typeof value === 'bigint') {
    return { [CACHE_VALUE_MARKER]: { type: 'bigint', value: value.toString() } };
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid number in order detail payload.');
  if (value === null || (typeof value !== 'object' && typeof value !== 'undefined' && typeof value !== 'function' && typeof value !== 'symbol')) return value;
  if (typeof value !== 'object') throw new Error('Unsupported value in order detail payload.');
  if (seen.has(value)) throw new Error('Circular value in order detail payload.');
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => encodeTagged(entry, seen));
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Unsupported object in order detail payload.');
    const entries = Object.entries(value as Record<string, unknown>);
    // Escape a user JSON object that happens to use the private tag property,
    // so its data cannot be mistaken for one of our Date/Decimal/BigInt tags.
    if (Object.prototype.hasOwnProperty.call(value, CACHE_VALUE_MARKER)) {
      return { [CACHE_VALUE_MARKER]: { type: 'object', value: entries.map(([key, entry]) => [key, encodeTagged(entry, seen)]) } };
    }
    return Object.fromEntries(entries.map(([key, entry]) => [key, encodeTagged(entry, seen)]));
  } finally {
    seen.delete(value);
  }
}

function decodeTagged(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeTagged);
  if (!isRecord(value)) return value;
  if (Object.prototype.hasOwnProperty.call(value, CACHE_VALUE_MARKER)) {
    const marker = value[CACHE_VALUE_MARKER];
    if (!isRecord(marker) || Object.keys(value).length !== 1 || typeof marker.type !== 'string') {
      throw new Error('Invalid order detail cache tag.');
    }
    if (marker.type === 'object') {
      if (!Array.isArray(marker.value) || marker.value.some((entry) => !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string')) {
        throw new Error('Invalid escaped order detail cache object.');
      }
      return Object.fromEntries(marker.value.map((entry) => [entry[0], decodeTagged(entry[1])]));
    }
    if (typeof marker.value !== 'string') throw new Error('Invalid order detail cache tag value.');
    if (marker.type === 'date') {
      const date = new Date(marker.value);
      if (Number.isNaN(date.getTime()) || date.toISOString() !== marker.value) throw new Error('Invalid cached date.');
      return date;
    }
    if (marker.type === 'decimal') {
      if (!/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(marker.value)) throw new Error('Invalid cached decimal.');
      const decimal = new Prisma.Decimal(marker.value);
      if (!decimal.isFinite()) throw new Error('Invalid cached decimal.');
      return decimal;
    }
    if (marker.type === 'bigint' && /^-?\d+$/.test(marker.value)) return BigInt(marker.value);
    throw new Error('Unknown order detail cache tag.');
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodeTagged(entry)]));
}

function isOrderAggregate(value: unknown, expectedId: string): value is Record<string, unknown> & { id: string; code: string } {
  if (!isRecord(value) || value.id !== expectedId || typeof value.code !== 'string' || !value.code.trim()) return false;
  if (!isRecord(value.store) || typeof value.store.id !== 'string' || typeof value.store.name !== 'string') return false;
  if (!(value.orderDate instanceof Date) || !(value.createdAt instanceof Date) || !(value.grossAmount instanceof Prisma.Decimal)) return false;
  // Cache entries from before hold dates/labels were selected must be reloaded.
  if (value.holdUntil !== null && !(value.holdUntil instanceof Date)) return false;
  if (!Array.isArray(value.labels) || !value.labels.every((label) =>
    isRecord(label) && typeof label.id === 'string' && typeof label.text === 'string' &&
    typeof label.type === 'string' && typeof label.source === 'string' && label.createdAt instanceof Date,
  )) return false;
  // Required to distinguish current order-detail cache payloads from legacy
  // entries written before the packaged-at timeline milestone was added.
  if (value.packagedAt !== null && !(value.packagedAt instanceof Date)) return false;
  if (!Array.isArray(value.lines) || !value.lines.every((line) =>
    isRecord(line) && typeof line.id === 'string' && typeof line.stockItemId === 'string' &&
    typeof line.productTitle === 'string' && typeof line.sku === 'string' &&
    typeof line.quantity === 'number' && typeof line.status === 'string' && line.unitPrice instanceof Prisma.Decimal &&
    // The stock-item catalogue identity (product + variant attributes) is an
    // additive select for the line editor: entries written before it existed
    // lack the field entirely and stay valid — the editor just falls back to
    // the historical snapshot. When present it must carry a product id.
    (line.stockItem === undefined || line.stockItem === null ||
      (isRecord(line.stockItem) && typeof line.stockItem.productId === 'string')),
  )) return false;
  if (value.customer !== null && (!isRecord(value.customer) || typeof value.customer.id !== 'string' || typeof value.customer.name !== 'string')) return false;
  if (value.consignment !== null && (!isRecord(value.consignment) || typeof value.consignment.id !== 'string' || typeof value.consignment.provider !== 'string')) return false;
  if (value.originalOrder !== null && (!isRecord(value.originalOrder) || typeof value.originalOrder.id !== 'string' || typeof value.originalOrder.code !== 'string')) return false;
  if (value.ecommerceOrder !== null && (!isRecord(value.ecommerceOrder) || !isRecord(value.ecommerceOrder.site) || typeof value.ecommerceOrder.site.id !== 'string')) return false;
  const boundedCollections = [
    'statusHistory', 'deliveries', 'refunds', 'returnEntries', 'exchangeLinks', 'exchangeLinksAsNew',
    'paymentAssociations', 'exchangeOrders', 'ecommerceTrackingLogs', 'ecommerceTrackingEvents',
  ];
  if (!boundedCollections.every((field) => Array.isArray(value[field]))) return false;
  const exchangeOrders = value.exchangeOrders;
  if (!Array.isArray(exchangeOrders)) return false;
  return exchangeOrders.every((exchangeOrder) => isRecord(exchangeOrder) && typeof exchangeOrder.id === 'string' &&
    typeof exchangeOrder.code === 'string' && Array.isArray(exchangeOrder.lines) && exchangeOrder.lines.every((line) =>
      isRecord(line) && typeof line.id === 'string' && typeof line.sku === 'string' && typeof line.quantity === 'number' && typeof line.status === 'string',
    ));
}

export function serializeOrderCacheEntry<T extends { id: string; code: string }>(
  aggregate: T,
  generation: string,
  maxEntryBytes: number,
): string | null {
  if (!/^\d+$/.test(generation) || !isOrderAggregate(aggregate, aggregate.id) || !Number.isFinite(maxEntryBytes) || maxEntryBytes < 0) return null;
  try {
    const envelope: EncodedOrderCacheEntry<unknown> = {
      version: 2,
      orderId: aggregate.id,
      generation,
      payload: encodeTagged(aggregate, new WeakSet<object>()),
    };
    const serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized, 'utf8') > maxEntryBytes) return null;
    return serialized;
  } catch {
    return null;
  }
}

export function parseOrderCacheEntry<T extends { id: string; code: string }>(
  raw: string,
  expectedId: string,
  maxEntryBytes = 10 * 1024 * 1024,
): { generation: string; aggregate: T } | null {
  if (!Number.isFinite(maxEntryBytes) || maxEntryBytes < 0 || Buffer.byteLength(raw, 'utf8') > maxEntryBytes) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(decoded) || decoded.version !== 2 || decoded.orderId !== expectedId || typeof decoded.generation !== 'string' || !/^\d+$/.test(decoded.generation)) return null;
  let aggregate: unknown;
  try {
    aggregate = decodeTagged(decoded.payload);
  } catch {
    return null;
  }
  if (!isOrderAggregate(aggregate, expectedId)) return null;
  return { generation: decoded.generation, aggregate: aggregate as T };
}

function generationString(value: bigint | string): string {
  const normalized = String(value);
  return /^\d+$/.test(normalized) ? normalized : '0';
}

function compareDecimalIntegers(left: string, right: string): number {
  const a = left.replace(/^0+(?=\d)/, '');
  const b = right.replace(/^0+(?=\d)/, '');
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function emptyRefs(prefix: string, orderId: string, secret: string): OrderCacheIndexRefs {
  const base = namespace(prefix);
  return {
    dataKeys: [`${base}data:${orderId}`],
    idKeys: [`${base}lookup:id:${privateDigest(secret, 'id', orderId)}`],
    codeKeys: [],
    phoneKeys: [],
    consignmentKeys: [],
  };
}

export function createOrderDetailCache<T extends { id: string; code: string }>(dependencies: OrderDetailCacheDependencies<T>) {
  const flights = new Map<string, Promise<T | null>>();
  const maxEntryBytes = Math.max(1_024, Math.min(10 * 1024 * 1024, Math.floor(dependencies.maxEntryBytes ?? 2 * 1024 * 1024)));
  const metric = (name: OrderCacheMetric) => dependencies.recordMetric?.(name);

  async function getStore(): Promise<OrderDetailCacheStore | null> {
    if (!dependencies.enabled() || !dependencies.secret()) return null;
    try {
      return await dependencies.store();
    } catch {
      metric('backendErrors');
      return null;
    }
  }

  function refsFor(aggregate: T, secret: string): OrderCacheIndexRefs {
    const indexes = dependencies.indexValues(aggregate);
    return orderCacheIndexKeys({
      orderId: aggregate.id,
      code: aggregate.code,
      phones: indexes.phones,
      consignments: indexes.consignments,
      prefix: dependencies.prefix(),
      secret,
    });
  }

  async function lookupCachedEntry(store: OrderDetailCacheStore, orderId: string, state: OrderCacheState | null): Promise<T | null> {
    if (!state || state.isDeleted || !safeOrderId(orderId)) return null;
    let raw: string | null;
    try {
      raw = await store.readOrder(orderId);
    } catch {
      metric('backendErrors');
      return null;
    }
    if (!raw) return null;
    const entry = parseOrderCacheEntry<T>(raw, orderId, maxEntryBytes);
    if (!entry) return null;
    if (entry.generation !== generationString(state.generation)) return null;
    metric('orderHits');
    return entry.aggregate;
  }

  async function loadAndWrite(orderId: string, store: OrderDetailCacheStore | null, secret: string | null): Promise<T | null> {
    const snapshot = await dependencies.loadSnapshot(orderId);
    if (!snapshot.aggregate) return null;
    const state = snapshot.state;
    if (!store || !secret || !state || state.isDeleted || !safeOrderId(orderId)) return snapshot.aggregate;

    const generation = generationString(state.generation);
    const nextRefs = refsFor(snapshot.aggregate, secret);
    const previousRefs = parseOrderCacheIndexRefs(state.indexRefs) ?? emptyRefs(dependencies.prefix(), orderId, secret);
    const removalRefs = mergeOrderCacheIndexRefs(previousRefs, nextRefs);
    const serialized = serializeOrderCacheEntry(snapshot.aggregate, generation, maxEntryBytes);
    if (!serialized) return snapshot.aggregate;

    // Persist the union first. If Redis is unavailable, a later deletion still
    // knows every possible membership key; after a successful Lua write the row
    // is compacted to the current references.
    let persisted = false;
    try {
      persisted = await dependencies.saveIndexRefs(orderId, generation, removalRefs);
    } catch {
      // This is cache metadata only; the PostgreSQL order aggregate remains valid.
    }
    if (!persisted) return snapshot.aggregate;

    try {
      const stored = await store.writeOrder({
        orderId,
        generation,
        serialized,
        refs: nextRefs,
        previousRefs: removalRefs,
        ttlSeconds: ORDER_DETAIL_CACHE_TTL_SECONDS,
      });
      if (stored) {
        metric('orderWrites');
        try {
          await dependencies.saveIndexRefs(orderId, generation, nextRefs);
        } catch {
          // Keeping the union is safe and lets a later invalidation clean old keys.
        }
      }
    } catch {
      metric('backendErrors');
    }
    return snapshot.aggregate;
  }

  async function getOrLoad(orderId: string): Promise<T | null> {
    const secret = dependencies.secret();
    const canCache = dependencies.enabled() && Boolean(secret) && safeOrderId(orderId);
    const store = canCache ? await getStore() : null;
    if (!canCache) return (await dependencies.loadSnapshot(orderId)).aggregate;

    let state: OrderCacheState | null;
    try {
      state = await dependencies.readState(orderId);
    } catch {
      // The state query is PostgreSQL authority, not cache data; fallback to a
      // consistent aggregate load instead of serving an unversioned Redis value.
      return (await dependencies.loadSnapshot(orderId)).aggregate;
    }

    if (store) {
      const cached = await lookupCachedEntry(store, orderId, state);
      if (cached) return cached;
    }
    metric('orderMisses');

    const existing = flights.get(orderId);
    if (existing) return existing;
    const pending = loadAndWrite(orderId, store, secret).finally(() => {
      if (flights.get(orderId) === pending) flights.delete(orderId);
    });
    flights.set(orderId, pending);
    return pending;
  }

  async function cachedOrderId(orderId: string): Promise<string | null> {
    const secret = dependencies.secret();
    if (!dependencies.enabled() || !secret || !safeOrderId(orderId)) return null;
    const store = await getStore();
    if (!store) return null;
    const key = orderIdIndexKey(orderId, dependencies.prefix(), secret);
    try {
      const value = await store.readMappedId(key);
      return value && safeOrderId(value) ? value : null;
    } catch {
      metric('backendErrors');
      return null;
    }
  }

  async function cachedOrderIdByCode(code: string): Promise<string | null> {
    const secret = dependencies.secret();
    if (!dependencies.enabled() || !secret || !code.trim()) return null;
    const store = await getStore();
    if (!store) return null;
    try {
      const value = await store.readMappedId(orderCodeIndexKey(code, dependencies.prefix(), secret));
      return value && safeOrderId(value) ? value : null;
    } catch {
      metric('backendErrors');
      return null;
    }
  }

  async function cachedOrderIdsByPhone(phone: string): Promise<string[] | null> {
    const secret = dependencies.secret();
    const key = secret ? orderPhoneIndexKey(phone, dependencies.prefix(), secret) : null;
    if (!dependencies.enabled() || !secret || !key) return null;
    const store = await getStore();
    if (!store) return null;
    try {
      return (await store.readSetIds(key)).filter(safeOrderId);
    } catch {
      metric('backendErrors');
      return null;
    }
  }

  async function cachedOrderIdsByConsignment(provider: string, consignmentId: string): Promise<string[] | null> {
    const secret = dependencies.secret();
    const key = secret ? orderConsignmentIndexKey(provider, consignmentId, dependencies.prefix(), secret) : null;
    if (!dependencies.enabled() || !secret || !key) return null;
    const store = await getStore();
    if (!store) return null;
    try {
      return (await store.readSetIds(key)).filter(safeOrderId);
    } catch {
      metric('backendErrors');
      return null;
    }
  }

  async function invalidateOrder(input: OrderCacheInvalidation): Promise<void> {
    const secret = dependencies.secret();
    if (!dependencies.enabled() || !secret || !safeOrderId(input.orderId)) return;
    const store = await getStore();
    if (!store) return;
    const refs = mergeOrderCacheIndexRefs(
      parseOrderCacheIndexRefs(input.indexRefs),
      emptyRefs(dependencies.prefix(), input.orderId, secret),
    );
    try {
      await store.invalidateOrder({
        orderId: input.orderId,
        generation: generationString(input.generation),
        isDeleted: input.isDeleted,
        refs,
        ttlSeconds: ORDER_DETAIL_CACHE_TTL_SECONDS,
      });
      metric('orderInvalidations');
    } catch {
      metric('orderInvalidationErrors');
      metric('backendErrors');
      throw new Error('Order cache invalidation is pending retry.');
    }
  }

  async function readCachedOrderIdsByPhone(phone: string): Promise<string[] | null> {
    return cachedOrderIdsByPhone(phone);
  }

  async function readCachedOrderIdsByConsignment(provider: string, consignmentId: string): Promise<string[] | null> {
    return cachedOrderIdsByConsignment(provider, consignmentId);
  }

  async function readCachedOrderIdByCode(code: string): Promise<string | null> {
    return cachedOrderIdByCode(code);
  }

  async function readCachedOrderIdById(orderId: string): Promise<string | null> {
    return cachedOrderId(orderId);
  }

  return {
    getOrLoad,
    invalidateOrder,
    readCachedOrderIdById,
    readCachedOrderIdByCode,
    readCachedOrderIdsByPhone,
    readCachedOrderIdsByConsignment,
  };
}

export type OrderCacheInvalidation = {
  orderId: string;
  generation: bigint | string;
  isDeleted: boolean;
  indexRefs: unknown;
};

export function isOrderCacheGenerationCurrent(entryGeneration: string, stateGeneration: bigint | string): boolean {
  return compareDecimalIntegers(entryGeneration, generationString(stateGeneration)) === 0;
}

/** Exposed for focused unit tests; reads never extend this timestamp or Redis TTL. */
export function orderCacheNamespaceForTests(prefix: string): string {
  return namespace(prefix);
}
