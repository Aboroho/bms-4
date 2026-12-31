import 'server-only';

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';

import { normalizeStorageKey } from '../domain/keys';
import {
  StorageObjectNotFoundError,
  type ByteRange,
  type ObjectRead,
  type PrefixListEntry,
  type StorageProvider,
  type StoredObjectMeta,
} from './storage-provider';

/**
 * S3-compatible storage provider (AWS S3, Cloudflare R2, MinIO, …).
 *
 * Credentials come ONLY from the environment
 * (MEDIA_S3_ACCESS_KEY_ID / MEDIA_S3_SECRET_ACCESS_KEY /
 * MEDIA_S3_SESSION_TOKEN) — never from application settings JSON. Folders
 * are key prefixes; empty folders are materialized with a zero-byte marker
 * object (`folder/.keep`-style key ending in `/`) so they survive in
 * listings exactly like local directories.
 */
export type S3ProviderConfig = {
  endpoint?: string;
  region: string;
  bucket: string;
  pathStyle: boolean;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
};

const LIST_PAGE_SIZE = 1000;

export class S3StorageProvider implements StorageProvider {
  readonly kind = 'S3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3ProviderConfig) {
    this.bucket = config.bucket;
    const clientConfig: S3ClientConfig = {
      region: config.region || 'auto',
      endpoint: config.endpoint?.trim() ? config.endpoint.trim() : undefined,
      forcePathStyle: config.pathStyle,
      credentials: config.accessKeyId && config.secretAccessKey
        ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, sessionToken: config.sessionToken || undefined }
        : undefined,
    };
    this.client = new S3Client(clientConfig);
  }

  private key(value: string): string {
    const normalized = normalizeStorageKey(value);
    if (normalized === null || normalized === '') throw new Error(`Invalid storage key: ${value}`);
    return normalized;
  }

  private folderMarker(folderPath: string): string {
    const normalized = normalizeStorageKey(folderPath);
    if (!normalized) throw new Error(`Invalid folder path: ${folderPath}`);
    return `${normalized}/.folder`;
  }

  async put(key: string, body: Buffer | Readable | Uint8Array, mimeType?: string): Promise<StoredObjectMeta> {
    const objectKey = this.key(key);
    const bytes = Buffer.isBuffer(body) ? body : body instanceof Uint8Array ? Buffer.from(body) : null;
    const result = await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      Body: bytes ?? (body as Readable),
      ContentType: mimeType ?? 'application/octet-stream',
    }));
    const head = await this.head(objectKey).catch(() => null);
    return { sizeBytes: head?.sizeBytes ?? bytes?.byteLength ?? 0, checksum: result.ETag, mimeType };
  }

  async get(key: string, range?: ByteRange): Promise<ObjectRead> {
    const objectKey = this.key(key);
    try {
      const result = await this.client.send(new GetObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
        Range: range ? `bytes=${range.start}-${range.end ?? ''}` : undefined,
      }));
      if (!result.Body) throw new StorageObjectNotFoundError(key);
      const body = result.Body as unknown as Readable;
      const parseRange = (value?: string) => {
        if (!value) return undefined;
        const match = value.match(/bytes (\d+)-(\d+)\/(\d+)/);
        if (!match) return undefined;
        return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
      };
      const parsed = parseRange(result.ContentRange);
      return {
        body,
        sizeBytes: result.ContentLength ?? 0,
        start: parsed?.start,
        end: parsed?.end,
        totalSize: parsed?.total ?? result.ContentLength,
        mimeType: result.ContentType,
      };
    } catch (error) {
      if (isNotFound(error)) throw new StorageObjectNotFoundError(key);
      throw error;
    }
  }

  async head(key: string): Promise<StoredObjectMeta | null> {
    const objectKey = normalizeStorageKey(key);
    if (!objectKey) return null;
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: objectKey }));
      return { sizeBytes: result.ContentLength ?? 0, checksum: result.ETag, mimeType: result.ContentType };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async delete(key: string): Promise<void> {
    const objectKey = normalizeStorageKey(key);
    if (!objectKey) return;
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: objectKey }));
  }

  async copy(fromKey: string, toKey: string): Promise<void> {
    await this.client.send(new CopyObjectCommand({
      Bucket: this.bucket,
      CopySource: `/${this.bucket}/${encodeKeyForCopy(this.key(fromKey))}`,
      Key: this.key(toKey),
    }));
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    await this.copy(fromKey, toKey);
    await this.delete(fromKey);
  }

  async createFolder(folderPath: string): Promise<void> {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket,
      Key: this.folderMarker(folderPath),
      Body: Buffer.alloc(0),
      ContentType: 'application/octet-stream',
    }));
  }

  async removePrefix(folderPath: string): Promise<void> {
    const objects = await this.listPrefix(folderPath);
    const keys = objects.map((o) => o.key);
    const marker = this.folderMarker(folderPath);
    if (!keys.includes(marker)) keys.push(marker);
    await this.deleteKeys(keys);
  }

  private async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      if (batch.length === 0) continue;
      await this.client.send(new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
      }));
    }
  }

  /**
   * Staged, verified prefix move: manifest → copy every object to the
   * destination → VERIFY every copy (HEAD, size match) → only then delete
   * the source. Any copy/verify failure rolls back the already-copied
   * destination keys and rethrows, so a mid-operation error can never
   * masquerade as success or destroy the source. Nothing is removed from
   * the source until the full destination is verified.
   */
  async movePrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    const manifest = await this.stagePrefix(fromPrefix, toPrefix);
    try {
      await this.deleteKeys(manifest.copied.map((e) => e.source));
    } catch (error) {
      // Source deletion failed AFTER a verified copy: roll the destination
      // back rather than leaving both copies (a retry must be all-or-nothing).
      await this.deleteKeys(manifest.copied.map((e) => e.dest)).catch(() => undefined);
      throw error;
    }
  }

  async copyPrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    await this.stagePrefix(fromPrefix, toPrefix);
  }

  /** Copies the whole prefix, verifies it, and returns the staged manifest. */
  private async stagePrefix(fromPrefix: string, toPrefix: string): Promise<{ copied: Array<{ source: string; dest: string }> }> {
    const from = normalizeStorageKey(fromPrefix);
    const to = normalizeStorageKey(toPrefix);
    if (!from || !to || from === to) return { copied: [] };
    const entries = await this.listPrefix(from);
    const markerFrom = this.folderMarker(from);
    const all = entries.map((e) => e.key);
    if (!all.includes(markerFrom)) all.push(markerFrom);
    const sizes = new Map(entries.map((e) => [e.key, e.sizeBytes]));
    const copied: Array<{ source: string; dest: string }> = [];
    try {
      for (const sourceKey of all) {
        const destKey = `${to}${sourceKey.slice(from.length)}`;
        await this.copy(sourceKey, destKey);
        copied.push({ source: sourceKey, dest: destKey });
      }
    } catch (error) {
      await this.deleteKeys(copied.map((e) => e.dest)).catch(() => undefined);
      throw error;
    }
    // Verify every staged object before the move commits its source delete.
    for (const { source, dest } of copied) {
      const meta = await this.head(dest);
      if (!meta) {
        await this.deleteKeys(copied.map((e) => e.dest)).catch(() => undefined);
        throw new Error(`Prefix operation failed verification: "${dest}" is missing after copy.`);
      }
      const expected = sizes.get(source) ?? 0;
      if (meta.sizeBytes !== expected) {
        await this.deleteKeys(copied.map((e) => e.dest)).catch(() => undefined);
        throw new Error(`Prefix operation failed verification: "${dest}" has ${meta.sizeBytes} bytes, expected ${expected}.`);
      }
    }
    return { copied };
  }

  async listPrefix(prefix: string): Promise<PrefixListEntry[]> {
    const normalized = normalizeStorageKey(prefix) ?? '';
    const objectPrefix = normalized ? `${normalized}/` : '';
    const out: PrefixListEntry[] = [];
    let continuation: string | undefined;
    do {
      const result = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: objectPrefix || undefined,
        MaxKeys: LIST_PAGE_SIZE,
        ContinuationToken: continuation,
      }));
      for (const item of result.Contents ?? []) {
        if (!item.Key) continue;
        out.push({ key: item.Key, sizeBytes: item.Size ?? 0 });
      }
      continuation = result.IsTruncated ? result.NextContinuationToken : undefined;
    } while (continuation);
    return out;
  }

  async verify(): Promise<{ ok: boolean; message: string }> {
    if (!this.bucket.trim()) return { ok: false, message: 'S3 bucket is not configured.' };
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return { ok: true, message: `S3 bucket "${this.bucket}" is reachable.` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'S3 bucket is not reachable.' };
    }
  }
}

function encodeKeyForCopy(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/');
}

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: string })?.name ?? '';
  const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}
