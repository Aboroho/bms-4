import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  createOrderDetailCache,
  mergeOrderCacheIndexRefs,
  parseOrderCacheEntry,
  orderCacheIndexKeys,
  orderConsignmentIndexKey,
  orderPhoneIndexKey,
  serializeOrderCacheEntry,
  type OrderCacheIndexRefs,
  type OrderCacheState,
  type OrderDetailCacheInvalidation,
  type OrderDetailCacheStore,
  type OrderDetailCacheWrite,
} from '@/features/orders/infrastructure/cache/order-cache-core';

const secret = 'order-cache-test-secret-that-is-long-enough';
const prefix = 'unit';
let clock = 1_900_000_000_000;

function compareGeneration(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a === b ? 0 : a < b ? -1 : 1;
}

class MemoryOrderCacheStore implements OrderDetailCacheStore {
  private readonly data = new Map<string, { raw: string; expiresAt: number; orderId: string }>();
  private readonly dataKeyById = new Map<string, string>();
  private readonly mappings = new Map<string, { orderId: string; expiresAt: number }>();
  private readonly sets = new Map<string, { members: Set<string>; expiresAt: number }>();
  private readonly fences = new Map<string, { generation: string; expiresAt: number }>();
  writes: OrderDetailCacheWrite[] = [];
  invalidations: OrderDetailCacheInvalidation[] = [];

  constructor(private readonly now: () => number) {}

  async readOrder(orderId: string): Promise<string | null> {
    const key = this.dataKeyById.get(orderId);
    if (!key) return null;
    const entry = this.data.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      this.data.delete(key);
      this.dataKeyById.delete(orderId);
      return null;
    }
    return entry.raw;
  }

  async writeOrder(input: OrderDetailCacheWrite): Promise<boolean> {
    const fence = this.fences.get(input.orderId);
    if (fence && fence.expiresAt > this.now() && compareGeneration(fence.generation, input.generation) > 0) return false;
    const currentRaw = await this.readOrder(input.orderId);
    if (currentRaw) {
      const current = JSON.parse(currentRaw) as { generation: string };
      if (compareGeneration(current.generation, input.generation) > 0) return false;
    }

    this.writes.push(input);
    this.removeRefs(input.orderId, input.previousRefs);
    this.removeRefs(input.orderId, input.refs);
    const expiresAt = this.now() + input.ttlSeconds * 1_000;
    const dataKey = input.refs.dataKeys[0];
    this.data.set(dataKey, { raw: input.serialized, expiresAt, orderId: input.orderId });
    this.dataKeyById.set(input.orderId, dataKey);
    for (const key of input.refs.idKeys) this.mappings.set(key, { orderId: input.orderId, expiresAt });
    for (const key of input.refs.codeKeys) this.mappings.set(key, { orderId: input.orderId, expiresAt });
    for (const key of [...input.refs.phoneKeys, ...input.refs.consignmentKeys]) {
      const set = this.sets.get(key);
      const members = set && set.expiresAt > this.now() ? set.members : new Set<string>();
      members.add(input.orderId);
      this.sets.set(key, { members, expiresAt });
    }
    this.fences.set(input.orderId, { generation: input.generation, expiresAt });
    return true;
  }

  async invalidateOrder(input: OrderDetailCacheInvalidation): Promise<void> {
    this.invalidations.push(input);
    const fence = this.fences.get(input.orderId);
    if (fence && compareGeneration(fence.generation, input.generation) > 0) return;
    const generations = input.refs.dataKeys.flatMap((key) => {
      const row = this.data.get(key);
      if (!row || row.expiresAt <= this.now()) return [];
      try { return [String((JSON.parse(row.raw) as { generation: string }).generation)]; } catch { return []; }
    });
    const current = await this.readOrder(input.orderId);
    if (current) generations.push(String((JSON.parse(current) as { generation: string }).generation));
    const newest = generations.reduce<string | null>((max, gen) => !max || compareGeneration(gen, max) > 0 ? gen : max, null);
    if (newest) {
      const relative = compareGeneration(newest, input.generation);
      if (relative > 0 || (!input.isDeleted && relative === 0)) {
        this.fences.set(input.orderId, { generation: input.generation, expiresAt: this.now() + input.ttlSeconds * 1_000 });
        return;
      }
    }
    this.removeRefs(input.orderId, input.refs);
    this.fences.set(input.orderId, { generation: input.generation, expiresAt: this.now() + input.ttlSeconds * 1_000 });
  }

  async readMappedId(key: string): Promise<string | null> {
    const entry = this.mappings.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      this.mappings.delete(key);
      return null;
    }
    return entry.orderId;
  }

  async readSetIds(key: string): Promise<string[]> {
    const entry = this.sets.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      this.sets.delete(key);
      return [];
    }
    for (const orderId of [...entry.members]) {
      if (!(await this.readOrder(orderId))) entry.members.delete(orderId);
    }
    if (entry.members.size === 0) this.sets.delete(key);
    return [...entry.members].sort();
  }

  remainingTtl(key: string): number | null {
    const dataEntry = this.data.get(key);
    const mapEntry = this.mappings.get(key);
    const setEntry = this.sets.get(key);
    const expiresAt = dataEntry?.expiresAt ?? mapEntry?.expiresAt ?? setEntry?.expiresAt;
    return expiresAt === undefined ? null : expiresAt - this.now();
  }

  private removeRefs(orderId: string, refs: OrderCacheIndexRefs): void {
    for (const key of refs.dataKeys) {
      if (this.data.get(key)?.orderId === orderId) {
        this.data.delete(key);
        if (this.dataKeyById.get(orderId) === key) this.dataKeyById.delete(orderId);
      }
    }
    for (const key of [...refs.idKeys, ...refs.codeKeys]) {
      if (this.mappings.get(key)?.orderId === orderId) this.mappings.delete(key);
    }
    for (const key of [...refs.phoneKeys, ...refs.consignmentKeys]) {
      const set = this.sets.get(key);
      if (!set) continue;
      set.members.delete(orderId);
      if (set.members.size === 0) this.sets.delete(key);
    }
  }
}

type TestAggregate = {
  id: string;
  code: string;
  store: { id: string; name: string };
  customerPhone: string | null;
  customerAltPhone: string | null;
  customer: { id: string; code: string; name: string; status: string; primaryPhone: string | null; altPhone: string | null } | null;
  consignment: { id: string; provider: string; consignmentId: string | null; status: string } | null;
  originalOrder: { id: string; code: string } | null;
  ecommerceOrder: { site: { id: string } } | null;
  orderDate: Date;
  holdUntil: Date | null;
  createdAt: Date;
  labels: Array<{ id: string; text: string; type: string; source: string; createdAt: Date }>;
  packagedAt: Date | null;
  grossAmount: Prisma.Decimal;
  lines: Array<{ id: string; stockItemId: string; productTitle: string; sku: string; quantity: number; status: string; unitPrice: Prisma.Decimal }>;
  bigNote?: string;
  rawJson?: Record<string, unknown>;
  statusHistory: unknown[];
  deliveries: unknown[];
  refunds: unknown[];
  returnEntries: unknown[];
  exchangeLinks: unknown[];
  exchangeLinksAsNew: unknown[];
  paymentAssociations: unknown[];
  exchangeOrders: unknown[];
  courierEvents: unknown[];
  ecommerceTrackingLogs: unknown[];
  ecommerceTrackingEvents: unknown[];
};

function aggregate(id: string, fields: Partial<TestAggregate> = {}): TestAggregate {
  return {
    id,
    code: `ORD-${id.toUpperCase()}`,
    store: { id: 'store-1', name: 'Main Store' },
    customerPhone: '01712345678',
    customerAltPhone: null,
    customer: { id: 'customer-1', code: 'CUST-1', name: 'Cache Buyer', status: 'ACTIVE', primaryPhone: null, altPhone: null },
    consignment: { id: `consignment-${id}`, provider: 'Pathao', consignmentId: `CN-${id}`, status: 'BOOKED' },
    originalOrder: null,
    ecommerceOrder: null,
    orderDate: new Date('2026-12-13T12:00:00.000Z'),
    holdUntil: null,
    createdAt: new Date('2026-12-13T12:00:00.000Z'),
    labels: [],
    packagedAt: null,
    grossAmount: new Prisma.Decimal('105.40'),
    lines: [{ id: `line-${id}`, stockItemId: 'stock-1', productTitle: 'Cache Item', sku: 'CACHE-ITEM', quantity: 2, status: 'PENDING', unitPrice: new Prisma.Decimal('52.70') }],
    statusHistory: [],
    deliveries: [],
    refunds: [],
    returnEntries: [],
    exchangeLinks: [],
    exchangeLinksAsNew: [],
    paymentAssociations: [],
    exchangeOrders: [],
    courierEvents: [],
    ecommerceTrackingLogs: [],
    ecommerceTrackingEvents: [],
    ...fields,
  };
}

function setup(initial: TestAggregate[], options: { enabled?: boolean; store?: MemoryOrderCacheStore; now?: () => number; maxEntryBytes?: number } = {}) {
  const now = options.now ?? (() => clock);
  const store = options.store ?? new MemoryOrderCacheStore(now);
  const states = new Map<string, OrderCacheState>();
  const values = new Map(initial.map((value) => [value.id, value]));
  for (const value of initial) states.set(value.id, { generation: BigInt(1), isDeleted: false, indexRefs: null });
  const loader = vi.fn(async (id: string) => ({ aggregate: values.get(id) ?? null, state: states.get(id) ?? null }));
  const service = createOrderDetailCache<TestAggregate>({
    enabled: () => options.enabled ?? true,
    secret: () => secret,
    prefix: () => prefix,
    store: async () => store,
    maxEntryBytes: options.maxEntryBytes,
    readState: async (id) => states.get(id) ?? null,
    loadSnapshot: loader,
    saveIndexRefs: async (id, generation, refs) => {
      const state = states.get(id);
      if (!state || state.isDeleted || String(state.generation) !== generation) return false;
      state.indexRefs = refs;
      return true;
    },
    indexValues: (value) => ({
      phones: [value.customerPhone, value.customerAltPhone, value.customer?.primaryPhone, value.customer?.altPhone].filter((phone): phone is string => Boolean(phone)),
      consignments: value.consignment?.consignmentId ? [{ provider: value.consignment.provider, id: value.consignment.consignmentId }] : [],
    }),
    recordMetric: vi.fn(),
  });
  return { service, store, states, values, loader };
}

function referenceFor(value: TestAggregate): OrderCacheIndexRefs {
  return orderCacheIndexKeys({
    orderId: value.id,
    code: value.code,
    phones: [value.customerPhone, value.customerAltPhone, value.customer?.primaryPhone, value.customer?.altPhone].filter((phone): phone is string => Boolean(phone)),
    consignments: value.consignment?.consignmentId ? [{ provider: value.consignment.provider, id: value.consignment.consignmentId }] : [],
    prefix,
    secret,
  });
}

describe('Redis order-detail cache core', () => {
  it('round-trips Prisma dates and decimals without changing cache-on/cache-off values', async () => {
    clock = 1_900_000_000_000;
    const value = aggregate('order-1');
    const { service, loader } = setup([value]);

    const cold = await service.getOrLoad(value.id);
    const callsAfterCold = loader.mock.calls.length;
    const hit = await service.getOrLoad(value.id);

    expect(cold).toEqual(value);
    expect(hit).toEqual(value);
    expect(hit?.orderDate).toBeInstanceOf(Date);
    expect(hit?.grossAmount).toBeInstanceOf(Prisma.Decimal);
    expect(loader).toHaveBeenCalledTimes(callsAfterCold);
  });

  it('creates namespaced hashed phone and consignment sets that preserve shared phones', async () => {
    clock = 1_900_000_000_000;
    const first = aggregate('order-1', { customerPhone: '01712345678', customerAltPhone: '+880 1712-345678' });
    const second = aggregate('order-2', { customerPhone: '8801712345678', customerAltPhone: null, consignment: { id: 'consignment-order-2', provider: 'pathao', consignmentId: 'CN-2', status: 'BOOKED' } });
    const { service, states } = setup([first, second]);
    await service.getOrLoad(first.id);
    await service.getOrLoad(second.id);

    const phoneKey = orderPhoneIndexKey('01712345678', prefix, secret)!;
    const consignmentKey = orderConsignmentIndexKey('PATHAO', 'CN-2', prefix, secret)!;
    expect(await service.readCachedOrderIdsByPhone('+8801712345678')).toEqual(['order-1', 'order-2']);
    expect(await service.readCachedOrderIdsByConsignment('Pathao', 'CN-2')).toEqual(['order-2']);
    expect(await service.readCachedOrderIdByCode(first.code)).toBe(first.id);
    expect(await service.readCachedOrderIdById(first.id)).toBe(first.id);
    expect(phoneKey).not.toContain('01712345678');
    expect(consignmentKey).not.toContain('CN-2');
    expect(JSON.stringify(states.get(first.id)?.indexRefs)).not.toContain('01712345678');
  });

  it('moves shared-phone and consignment memberships atomically when their values change', async () => {
    clock = 1_900_000_000_000;
    const first = aggregate('order-1');
    const second = aggregate('order-2', { customerPhone: '01712345678', consignment: null });
    const { service, states, values } = setup([first, second]);
    await service.getOrLoad(first.id);
    await service.getOrLoad(second.id);

    const oldPhoneKey = orderPhoneIndexKey('01712345678', prefix, secret)!;
    const oldConsignmentKey = orderConsignmentIndexKey('pathao', 'CN-order-1', prefix, secret)!;
    values.set(first.id, aggregate(first.id, {
      customerPhone: '01812345678',
      customerAltPhone: null,
      customer: null,
      consignment: { id: 'consignment-order-1', provider: 'Steadfast', consignmentId: 'NEW-CN', status: 'BOOKED' },
    }));
    states.set(first.id, { generation: BigInt(2), isDeleted: false, indexRefs: states.get(first.id)?.indexRefs ?? null });
    await service.getOrLoad(first.id);

    expect(await service.readCachedOrderIdsByPhone('01712345678')).toEqual(['order-2']);
    expect(await service.readCachedOrderIdsByPhone('01812345678')).toEqual(['order-1']);
    expect(await service.readCachedOrderIdsByConsignment('Pathao', 'CN-order-1')).toEqual([]);
    expect(await service.readCachedOrderIdsByConsignment('steadfast', 'NEW-CN')).toEqual(['order-1']);
    expect(oldPhoneKey).not.toBe(orderPhoneIndexKey('01812345678', prefix, secret));
    expect(oldConsignmentKey).not.toBe(orderConsignmentIndexKey('steadfast', 'NEW-CN', prefix, secret));
  });

  it('does not extend the 30-day TTL on ordinary reads and refreshes it only after a DB reload', async () => {
    clock = 1_900_000_000_000;
    const value = aggregate('order-ttl');
    const { service, store, loader } = setup([value], { now: () => clock });
    await service.getOrLoad(value.id);
    const key = referenceFor(value).dataKeys[0];
    const initialTtl = store.remainingTtl(key);
    expect(initialTtl).not.toBeNull();
    expect(initialTtl!).toBe(30 * 24 * 60 * 60 * 1_000);

    clock += 20 * 24 * 60 * 60 * 1_000;
    await service.getOrLoad(value.id);
    expect(store.remainingTtl(key)).toBe(initialTtl! - 20 * 24 * 60 * 60 * 1_000);
    expect(loader).toHaveBeenCalledTimes(1);

    clock += 10 * 24 * 60 * 60 * 1_000 + 1;
    await service.getOrLoad(value.id);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(store.remainingTtl(key)).toBe(30 * 24 * 60 * 60 * 1_000);
  });

  it('rejects malformed/colliding Prisma-value tags and bounds serialized cache entries', () => {
    const marker = '__bms_order_detail_cache_v2__';
    const value = aggregate('order-safe-serialization', {
      rawJson: { [marker]: { type: 'date', value: '2026-12-13T12:00:00.000Z' } },
    });
    const serialized = serializeOrderCacheEntry(value, '1', 100_000);
    expect(serialized).not.toBeNull();
    const legacyValue: Partial<TestAggregate> & Pick<TestAggregate, 'id' | 'code'> = { ...value };
    delete legacyValue.packagedAt;
    expect(serializeOrderCacheEntry(legacyValue, '1', 100_000)).toBeNull();
    expect(parseOrderCacheEntry<TestAggregate>(serialized!, value.id)?.aggregate.rawJson).toEqual(value.rawJson);
    expect(parseOrderCacheEntry<TestAggregate>(serialized!, value.id, Buffer.byteLength(serialized!, 'utf8') - 1)).toBeNull();
    expect(serializeOrderCacheEntry(value, '1', Buffer.byteLength(serialized!, 'utf8') - 1)).toBeNull();
    expect(parseOrderCacheEntry<TestAggregate>('{not-json', value.id)).toBeNull();

    const invalidTag = JSON.parse(serialized!) as { payload: Record<string, unknown> };
    invalidTag.payload.grossAmount = { [marker]: { type: 'decimal', value: 'NaN' } };
    expect(parseOrderCacheEntry<TestAggregate>(JSON.stringify(invalidTag), value.id)).toBeNull();

    const invalidAggregate = JSON.parse(serialized!) as { payload: Record<string, unknown> };
    invalidAggregate.payload.store = null;
    expect(parseOrderCacheEntry<TestAggregate>(JSON.stringify(invalidAggregate), value.id)).toBeNull();
  });

  it('fails open on Redis outages, invalid payloads and oversized aggregates', async () => {
    clock = 1_900_000_000_000;
    const value = aggregate('order-outage');
    // Store operation failures are equivalent to an unavailable Redis backend.
    const failingStore: OrderDetailCacheStore = {
      readOrder: async () => { throw new Error('Redis unavailable'); },
      writeOrder: async () => { throw new Error('Redis unavailable'); },
      invalidateOrder: async () => undefined,
      readMappedId: async () => { throw new Error('Redis unavailable'); },
      readSetIds: async () => { throw new Error('Redis unavailable'); },
    };
    const withFailingRedis = createOrderDetailCache<TestAggregate>({
      enabled: () => true,
      secret: () => secret,
      prefix: () => prefix,
      store: async () => failingStore,
      readState: async () => ({ generation: BigInt(1), isDeleted: false, indexRefs: null }),
      loadSnapshot: async () => ({ aggregate: value, state: { generation: BigInt(1), isDeleted: false, indexRefs: null } }),
      saveIndexRefs: async () => true,
      indexValues: () => ({ phones: [], consignments: [] }),
    });
    await expect(withFailingRedis.getOrLoad(value.id)).resolves.toEqual(value);

    const corruptValue = aggregate('order-corrupt');
    const corrupt = setup([corruptValue]);
    const corruptRefs = referenceFor(corruptValue);
    await corrupt.store.writeOrder({
      orderId: corruptValue.id,
      generation: '1',
      serialized: JSON.stringify({ version: 1, orderId: corruptValue.id, generation: '1', payload: {} }),
      refs: corruptRefs,
      previousRefs: corruptRefs,
      ttlSeconds: 60,
    });
    await expect(corrupt.service.getOrLoad(corruptValue.id)).resolves.toEqual(corruptValue);
    expect(corrupt.loader).toHaveBeenCalledOnce();
    expect(parseOrderCacheEntry<TestAggregate>((await corrupt.store.readOrder(corruptValue.id))!, corruptValue.id)).not.toBeNull();

    const oversizedValue = aggregate('order-oversized', { bigNote: 'x'.repeat(2_048) });
    const oversized = setup([oversizedValue], { maxEntryBytes: 1_024 });
    await expect(oversized.service.getOrLoad(oversizedValue.id)).resolves.toEqual(oversizedValue);
    expect(oversized.store.writes).toHaveLength(0);

    const noCache = setup([value], { enabled: false });
    await noCache.service.getOrLoad(value.id);
    expect(noCache.loader).toHaveBeenCalledOnce();
    expect(noCache.store.writes).toHaveLength(0);
  });

  it('rejects stale concurrent generations, handles duplicate invalidation, and prevents post-delete resurrection', async () => {
    clock = 1_900_000_000_000;
    const value = aggregate('order-race');
    const { service, store, states, values } = setup([value]);
    await service.getOrLoad(value.id);
    const oldRefs = referenceFor(value);

    values.set(value.id, aggregate(value.id, { customerPhone: '01812345678' }));
    states.set(value.id, { generation: BigInt(3), isDeleted: false, indexRefs: states.get(value.id)?.indexRefs ?? null });
    await service.getOrLoad(value.id);
    const current = await store.readOrder(value.id);
    expect(current && JSON.parse(current).generation).toBe('3');

    const olderWrite = await store.writeOrder({
      orderId: value.id,
      generation: '2',
      serialized: current!,
      refs: oldRefs,
      previousRefs: mergeOrderCacheIndexRefs(oldRefs),
      ttlSeconds: 100,
    });
    expect(olderWrite).toBe(false);

    const deletedRefs = states.get(value.id)?.indexRefs ?? oldRefs;
    await service.invalidateOrder({ orderId: value.id, generation: BigInt(4), isDeleted: true, indexRefs: deletedRefs });
    await service.invalidateOrder({ orderId: value.id, generation: BigInt(4), isDeleted: true, indexRefs: deletedRefs });
    expect(await store.readOrder(value.id)).toBeNull();
    expect(await service.readCachedOrderIdByCode(value.code)).toBeNull();
    expect(await service.readCachedOrderIdsByPhone('01712345678')).toEqual([]);

    states.set(value.id, { generation: BigInt(4), isDeleted: true, indexRefs: deletedRefs });
    values.delete(value.id);
    await expect(service.getOrLoad(value.id)).resolves.toBeNull();
    const staleWrite = await store.writeOrder({
      orderId: value.id,
      generation: '3',
      serialized: current!,
      refs: oldRefs,
      previousRefs: oldRefs,
      ttlSeconds: 100,
    });
    expect(staleWrite).toBe(false);
  });

  it('returns current index candidates and keeps every order for a shared normalized phone', async () => {
    clock = 1_900_000_000_000;
    const first = aggregate('order-index-a', { customerPhone: '(017) 1234-5678' });
    const second = aggregate('order-index-b', { customerPhone: '8801712345678' });
    const { service } = setup([first, second]);
    await Promise.all([service.getOrLoad(first.id), service.getOrLoad(second.id)]);
    expect(await service.readCachedOrderIdsByPhone('+880 1712 345678')).toEqual(['order-index-a', 'order-index-b']);
  });
});
