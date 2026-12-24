'use client';

/**
 * Browser storage for product duplication drafts.
 *
 * IndexedDB is used rather than localStorage because a draft carries rich-text
 * documents, specifications and a full variant matrix, and several drafts must
 * coexist without evicting each other. Drafts are namespaced by the
 * authenticated user: every record stores `userId` and every read filters on
 * it, so one account can never see another's drafts on a shared machine.
 *
 * Nothing here touches the server. No Product, ProductVariant or StockItem row
 * is ever created to represent a draft.
 */

import { DRAFT_SCHEMA_VERSION, type ProductDraft } from '@/features/catalogue/domain/product-draft';

const DB_NAME = 'bms-product-drafts';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';

/** How long an untouched draft is offered for resume before it is swept. */
export const DRAFT_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 14;

function isAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!isAvailable()) return Promise.reject(new Error('IndexedDB is not available in this browser.'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'draftId' });
        store.createIndex('userId', 'userId', { unique: false });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Draft storage could not be opened.'));
  });
  return dbPromise;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Draft storage request failed.'));
  });
}

/** Stores or updates one draft. Multiple drafts coexist — the key is the draft id. */
export async function saveProductDraft(draft: ProductDraft): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDb();
  await promisify(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put({ ...draft, schemaVersion: DRAFT_SCHEMA_VERSION }));
}

/** One draft, but only when it belongs to this user. */
export async function getProductDraft(userId: string, draftId: string): Promise<ProductDraft | null> {
  if (!isAvailable()) return null;
  const db = await openDb();
  const draft = (await promisify(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(draftId))) as ProductDraft | undefined;
  if (!draft || draft.userId !== userId) return null;
  return normalize(draft);
}

/** Every draft belonging to this user, most recently updated first. */
export async function listProductDrafts(userId: string): Promise<ProductDraft[]> {
  if (!isAvailable()) return [];
  const db = await openDb();
  const all = (await promisify(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll())) as ProductDraft[];
  const cutoff = Date.now() - DRAFT_MAX_AGE_MS;
  return all
    .filter((draft) => draft.userId === userId)
    .map(normalize)
    .filter((draft) => Date.parse(draft.updatedAt) >= cutoff)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
}

/** Removes one draft. Used after a successful create, or when discarded. */
export async function deleteProductDraft(userId: string, draftId: string): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDb();
  const existing = (await promisify(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(draftId))) as ProductDraft | undefined;
  // Never delete another user's draft even if the id is guessed.
  if (!existing || existing.userId !== userId) return;
  await promisify(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(draftId));
}

/** Removes every draft this user has. Offered as "discard all". */
export async function clearProductDrafts(userId: string): Promise<void> {
  const drafts = await listProductDrafts(userId);
  const db = await openDb();
  const store = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME);
  await Promise.all(drafts.map((draft) => promisify(store.delete(draft.draftId))));
}

/** Drops drafts that are too old to be worth resuming, for this user only. */
export async function pruneProductDrafts(userId: string): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDb();
  const all = (await promisify(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll())) as ProductDraft[];
  const cutoff = Date.now() - DRAFT_MAX_AGE_MS;
  const stale = all.filter((draft) => draft.userId === userId && Date.parse(draft.updatedAt) < cutoff);
  if (stale.length === 0) return;
  const store = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME);
  await Promise.all(stale.map((draft) => promisify(store.delete(draft.draftId))));
}

/**
 * Defensive shape check for anything read back from storage. A draft written by
 * an older version, or corrupted by the browser, is repaired rather than
 * crashing the create form.
 */
function normalize(draft: ProductDraft): ProductDraft {
  const values = { ...draft.values };
  return {
    ...draft,
    schemaVersion: DRAFT_SCHEMA_VERSION,
    values,
    images: Array.isArray(draft.images) ? draft.images : [],
    specifications: Array.isArray(draft.specifications) ? draft.specifications : [],
    tags: Array.isArray(draft.tags) ? draft.tags : [],
    attributeIds: Array.isArray(draft.attributeIds) ? draft.attributeIds : [],
    attributePriorities: draft.attributePriorities && typeof draft.attributePriorities === 'object' ? draft.attributePriorities : {},
    attributeImages: draft.attributeImages && typeof draft.attributeImages === 'object' ? draft.attributeImages : {},
    categoryAttributeValues: draft.categoryAttributeValues && typeof draft.categoryAttributeValues === 'object' ? draft.categoryAttributeValues : {},
    variants: Array.isArray(draft.variants)
      ? draft.variants.map((variant) => ({
          ...variant,
          attributeValueIds: variant.attributeValueIds && typeof variant.attributeValueIds === 'object' ? variant.attributeValueIds : {},
          // A stored barcode is never honoured: drafts never carry barcodes.
          barcode: '' as const,
        }))
      : [],
    // Duplicated products always start inactive.
    status: 'INACTIVE',
  };
}

/** Only used by tests and the "clear local drafts" maintenance action. */
export const draftStorageInternals = { DB_NAME, STORE_NAME };
