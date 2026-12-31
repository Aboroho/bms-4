import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Browser-only duplication drafts, driven through the real IndexedDB-backed
 * store with a small in-memory IndexedDB.
 *
 * The acceptance criteria under test here are the browser half of the
 * requirement: a draft survives a "refresh", several drafts coexist without
 * overwriting each other, drafts are namespaced per user, a stored barcode can
 * never come back, and discarding removes exactly one draft.
 */

/* ------------------------------------------------------------------------ */
/* A minimal, faithful-enough IndexedDB for the code under test.             */
/* ------------------------------------------------------------------------ */

type Record_ = Record<string, unknown>;

class FakeRequest<T> {
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  result!: T;
  error: unknown = null;
  succeed(value: T) {
    this.result = value;
    queueMicrotask(() => this.onsuccess?.());
    return this;
  }
}

class FakeIndex {
  constructor(private rows: Map<string, Record_>, private key: string) {}
  getAll(value: string) {
    return new FakeRequest<Record_[]>().succeed([...this.rows.values()].filter((row) => row[this.key] === value));
  }
}

class FakeStore {
  indexes = new Map<string, string>();
  constructor(private rows: Map<string, Record_>) {}
  createIndex(name: string, keyPath: string) {
    this.indexes.set(name, keyPath);
  }
  index(name: string) {
    return new FakeIndex(this.rows, this.indexes.get(name)!);
  }
  get(key: string) {
    return new FakeRequest<Record_ | undefined>().succeed(this.rows.get(key));
  }
  put(value: Record_) {
    this.rows.set(String(value.draftId), value);
    return new FakeRequest<string>().succeed(String(value.draftId));
  }
  delete(key: string) {
    this.rows.delete(key);
    return new FakeRequest<undefined>().succeed(undefined);
  }
  getAll() {
    return new FakeRequest<Record_[]>().succeed([...this.rows.values()]);
  }
}

class FakeDb {
  stores = new Map<string, FakeStore>();
  objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  createObjectStore(name: string) {
    const store = new FakeStore(new Map());
    this.stores.set(name, store);
    return store;
  }
  transaction(name: string) {
    const store = this.stores.get(name)!;
    return { objectStore: () => store };
  }
}

const databases = new Map<string, FakeDb>();
const indexedDBStub = {
  open(name: string) {
    const request = new FakeRequest<FakeDb>();
    let db = databases.get(name);
    const needsUpgrade = !db;
    if (!db) {
      db = new FakeDb();
      databases.set(name, db);
    }
    const target = db;
    queueMicrotask(() => {
      request.result = target;
      if (needsUpgrade) (request as unknown as { onupgradeneeded?: () => void }).onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  },
};

/* ------------------------------------------------------------------------ */

const source = (title: string, baseSku: string) => ({
  id: `db_${baseSku}`,
  title,
  slug: title.toLowerCase().replace(/\s+/g, '-'),
  baseSku,
  productType: 'VARIANT' as const,
  categoryId: 'cat_1',
  brandId: 'brand_1',
  shortDescription: 'Short.',
  description: 'Long.',
  descriptionContent: null,
  shortDescriptionContent: null,
  sellingPrice: '1500.00',
  discountPrice: null,
  lowStockThreshold: 3,
  isFeatured: false,
  seoTitle: null,
  seoDescription: null,
  socialTitle: null,
  socialDescription: null,
  socialImage: null,
  primaryImage: '/api/uploads/primary.png',
  weightGrams: null,
  productLengthMm: null,
  productWidthMm: null,
  productHeightMm: null,
  capacityMl: null,
  strapDropMm: null,
  countryOfOrigin: null,
  warrantyMonths: null,
  warrantyDetails: null,
  sizeGuideOverride: null,
  images: [{ url: '/api/uploads/primary.png', alt: 'front' }],
  specifications: [{ label: 'Material', value: 'Leather' }],
  tags: ['leather'],
  attributeIds: [],
  attributePriorities: {},
  attributeImages: {},
  attributeValueSelection: {},
  categoryAttributeValues: {},
  baseCost: null,
  variants: [
    { label: 'Red', attributeValueIds: {}, sellingPrice: null, discountPrice: null, discountDisabled: false, lowStockThreshold: null, cost: null, imageUrl: null, isActive: true },
  ],
});

describe('product draft storage', () => {
  beforeEach(async () => {
    databases.clear();
    vi.resetModules();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDBStub;
  });

  async function modules() {
    const domain = await import('@/features/catalogue/domain/product-draft');
    const store = await import('@/features/catalogue/ui/drafts/product-draft-store');
    return { domain, store };
  }

  it('stores a draft and reads it back after a simulated refresh', async () => {
    const { domain, store } = await modules();
    const draft = domain.buildProductDraft(source('Leather tote', 'TOTE-1'), { userId: 'user_1', suffix: '527' });
    await store.saveProductDraft(draft);

    // A "refresh": the module state is thrown away and the storage reopened.
    vi.resetModules();
    const reopened = await modules();
    const resumed = await reopened.store.getProductDraft('user_1', draft.draftId);
    expect(resumed).not.toBeNull();
    expect(resumed?.values.title).toBe('Leather tote');
    expect(resumed?.values.slug).toBe('leather-tote-527');
    expect(resumed?.values.baseSku).toBe('TOTE-1-527');
    expect(resumed?.suffix).toBe('527');
    expect(resumed?.status).toBe('INACTIVE');
    expect(resumed?.specifications).toEqual([{ label: 'Material', value: 'Leather' }]);
    expect(resumed?.tags).toEqual(['leather']);
  });

  it('keeps several drafts side by side without overwriting each other', async () => {
    const { domain, store } = await modules();
    const first = domain.buildProductDraft(source('First bag', 'FIRST-1'), { userId: 'user_1', suffix: '111' });
    const second = domain.buildProductDraft(source('Second bag', 'SECOND-1'), { userId: 'user_1', suffix: '222' });
    expect(first.draftId).not.toBe(second.draftId);
    await store.saveProductDraft(first);
    await store.saveProductDraft(second);

    const listed = await store.listProductDrafts('user_1');
    expect(listed).toHaveLength(2);
    expect(listed.map((draft) => draft.values.title).sort()).toEqual(['First bag', 'Second bag']);

    // Editing one never disturbs the other.
    const edited = { ...first, values: { ...first.values, title: 'First bag edited' }, updatedAt: new Date().toISOString() };
    await store.saveProductDraft(edited);
    const afterEdit = await store.listProductDrafts('user_1');
    expect(afterEdit).toHaveLength(2);
    expect(afterEdit.find((draft) => draft.draftId === second.draftId)?.values.title).toBe('Second bag');
    expect(afterEdit.find((draft) => draft.draftId === first.draftId)?.values.title).toBe('First bag edited');
  });

  it('never shows one user the drafts of another', async () => {
    const { domain, store } = await modules();
    const mine = domain.buildProductDraft(source('My bag', 'MY-1'), { userId: 'user_1', suffix: '111' });
    const theirs = domain.buildProductDraft(source('Their bag', 'THEIR-1'), { userId: 'user_2', suffix: '222' });
    await store.saveProductDraft(mine);
    await store.saveProductDraft(theirs);

    expect((await store.listProductDrafts('user_1')).map((draft) => draft.values.title)).toEqual(['My bag']);
    expect((await store.listProductDrafts('user_2')).map((draft) => draft.values.title)).toEqual(['Their bag']);
    // A direct id lookup is namespaced too, so an id alone is not access.
    expect(await store.getProductDraft('user_2', mine.draftId)).toBeNull();
    expect(await store.getProductDraft('user_1', mine.draftId)).not.toBeNull();
  });

  it('removes exactly one draft on discard', async () => {
    const { domain, store } = await modules();
    const first = domain.buildProductDraft(source('First bag', 'FIRST-1'), { userId: 'user_1', suffix: '111' });
    const second = domain.buildProductDraft(source('Second bag', 'SECOND-1'), { userId: 'user_1', suffix: '222' });
    await store.saveProductDraft(first);
    await store.saveProductDraft(second);

    await store.deleteProductDraft('user_1', first.draftId);
    const remaining = await store.listProductDrafts('user_1');
    expect(remaining.map((draft) => draft.draftId)).toEqual([second.draftId]);
    expect(await store.getProductDraft('user_1', first.draftId)).toBeNull();
  });

  it('can never hand a barcode back, even if one was written into storage', async () => {
    const { domain, store } = await modules();
    const draft = domain.buildProductDraft(source('Leather tote', 'TOTE-1'), { userId: 'user_1', suffix: '527' });
    // Simulate stale or tampered storage: a barcode that should never survive.
    const contaminated = {
      ...draft,
      variants: draft.variants.map((variant) => ({ ...variant, barcode: '2000000000018' })),
    } as unknown as typeof draft;
    await store.saveProductDraft(contaminated);
    const resumed = await store.getProductDraft('user_1', draft.draftId);
    expect(resumed?.variants[0].barcode).toBe('');
  });

  it('prunes drafts older than the retention window and keeps fresh ones', async () => {
    const { domain, store } = await modules();
    const fresh = domain.buildProductDraft(source('Fresh bag', 'FRESH-1'), { userId: 'user_1', suffix: '111' });
    const stale = domain.buildProductDraft(source('Stale bag', 'STALE-1'), { userId: 'user_1', suffix: '222' });
    const oldStamp = new Date(Date.now() - store.DRAFT_MAX_AGE_MS - 60_000).toISOString();
    await store.saveProductDraft(fresh);
    await store.saveProductDraft({ ...stale, updatedAt: oldStamp });

    await store.pruneProductDrafts('user_1');
    const remaining = await store.listProductDrafts('user_1');
    expect(remaining.map((draft) => draft.values.title)).toEqual(['Fresh bag']);
  });

  it('does nothing, and does not throw, when the browser has no IndexedDB', async () => {
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = undefined;
    vi.resetModules();
    const { domain, store } = await modules();
    const draft = domain.buildProductDraft(source('Leather tote', 'TOTE-1'), { userId: 'user_1', suffix: '527' });
    await expect(store.saveProductDraft(draft)).resolves.toBeUndefined();
    expect(await store.getProductDraft('user_1', draft.draftId)).toBeNull();
    expect(await store.listProductDrafts('user_1')).toEqual([]);
  });
});
