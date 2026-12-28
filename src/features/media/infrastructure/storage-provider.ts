import type { Readable } from 'node:stream';

/**
 * Provider-independent storage contract. Application services depend only on
 * this interface; neither the local filesystem nor the S3 SDK leaks past the
 * two implementations. All keys are canonical storage keys
 * (`products/shoes/product-001.webp`) — never absolute paths, never bucket
 * names.
 */
export type StorageKind = 'LOCAL' | 'S3';

export type StoredObjectMeta = {
  sizeBytes: number;
  /** Lowercase hex check material when the backend provides it (ETag/sha). */
  checksum?: string;
  mimeType?: string;
};

export type ObjectRead = {
  body: Readable;
  sizeBytes: number;
  /** Byte range actually returned, when a range was requested. */
  start?: number;
  end?: number;
  totalSize?: number;
  mimeType?: string;
};

export type ByteRange = { start: number; end?: number };

export type PrefixListEntry = { key: string; sizeBytes: number };

export interface StorageProvider {
  readonly kind: StorageKind;
  /** Writes (or replaces) one object under `key`. */
  put(key: string, body: Buffer | Readable | Uint8Array, mimeType?: string): Promise<StoredObjectMeta>;
  /** Streams one object, optionally restricted to a byte range. */
  get(key: string, range?: ByteRange): Promise<ObjectRead>;
  head(key: string): Promise<StoredObjectMeta | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  copy(fromKey: string, toKey: string): Promise<void>;
  /** Moves one object (copy + delete where the backend cannot rename). */
  move(fromKey: string, toKey: string): Promise<void>;
  /** Creates a logical folder (real directory locally, marker in S3). */
  createFolder(folderPath: string): Promise<void>;
  /** Recursively removes everything under a folder prefix. */
  removePrefix(folderPath: string): Promise<void>;
  /** Moves a whole prefix (folder rename/move). No-op safe for empty. */
  movePrefix(fromPrefix: string, toPrefix: string): Promise<void>;
  /** Copies a whole prefix recursively, including empty subfolders. */
  copyPrefix(fromPrefix: string, toPrefix: string): Promise<void>;
  /** Lists every object key under `prefix` ('' = whole store), recursive. */
  listPrefix(prefix: string): Promise<PrefixListEntry[]>;
  /** Cheap liveness/capability probe used by settings and migration. */
  verify(): Promise<{ ok: boolean; message: string }>;
}

/** Error type storage implementations raise for missing objects. */
export class StorageObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}
