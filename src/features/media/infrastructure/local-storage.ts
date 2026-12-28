import 'server-only';

import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { normalizeStorageKey, PRIVATE_STORAGE_PREFIX, splitStorageKey } from '../domain/keys';
import {
  StorageObjectNotFoundError,
  type ByteRange,
  type ObjectRead,
  type PrefixListEntry,
  type StorageProvider,
  type StoredObjectMeta,
} from './storage-provider';

/**
 * Local-filesystem storage provider. The configured root (UPLOAD_DIR by
 * default — the existing Docker volume) holds real directories and files:
 * creating a folder creates a directory, moving uses rename, copying uses
 * file copies. Every key is resolved through {@link resolveInside} so a
 * crafted key can never escape the root via `..`, absolute paths or
 * symlinks pointing outside it.
 */
export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'LOCAL' as const;
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  storageRoot(): string {
    return this.root;
  }

  /** Resolves a key inside the root, or throws when it would escape. */
  private resolveInside(key: string): string {
    const normalized = normalizeStorageKey(key);
    if (normalized === null || normalized === '') {
      throw new Error(`Invalid storage key: ${key}`);
    }
    const resolved = path.resolve(this.root, ...normalized.split('/'));
    const relative = path.relative(this.root, resolved);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`Storage key escapes the media root: ${key}`);
    }
    return resolved;
  }

  /** Symlink guard: the real path of the parent chain must stay inside. */
  private async assertNoSymlinkEscape(target: string): Promise<void> {
    let current = target;
    for (;;) {
      try {
        const real = await fs.realpath(current);
        const relative = path.relative(this.root, real);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
          throw new Error('Storage path escapes the media root through a symlink.');
        }
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          const parent = path.dirname(current);
          if (parent === current) return;
          current = parent;
          continue;
        }
        throw error;
      }
    }
  }

  async put(key: string, body: Buffer | Readable | Uint8Array, mimeType?: string): Promise<StoredObjectMeta> {
    const target = this.resolveInside(key);
    await this.assertNoSymlinkEscape(target);
    await fs.mkdir(path.dirname(target), { recursive: true });
    let bytes = 0;
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      await fs.writeFile(target, body);
      bytes = body.byteLength;
    } else {
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          callback(null, chunk);
        },
      });
      await pipeline(body, counter, createWriteStream(target));
    }
    return { sizeBytes: bytes, mimeType };
  }

  async get(key: string, range?: ByteRange): Promise<ObjectRead> {
    const target = this.resolveInside(key);
    await this.assertNoSymlinkEscape(target);
    let stat;
    try {
      stat = await fs.stat(target);
    } catch {
      throw new StorageObjectNotFoundError(key);
    }
    if (!stat.isFile()) throw new StorageObjectNotFoundError(key);
    const total = stat.size;
    if (range) {
      const start = Math.max(0, range.start);
      const end = Math.min(total - 1, range.end ?? total - 1);
      return {
        body: createReadStream(target, { start, end }),
        sizeBytes: end - start + 1,
        start,
        end,
        totalSize: total,
      };
    }
    return { body: createReadStream(target), sizeBytes: total, totalSize: total };
  }

  async head(key: string): Promise<StoredObjectMeta | null> {
    const normalized = normalizeStorageKey(key);
    if (!normalized) return null;
    const target = this.resolveInside(normalized);
    await this.assertNoSymlinkEscape(target);
    try {
      const stat = await fs.stat(target);
      return stat.isFile() ? { sizeBytes: stat.size } : null;
    } catch {
      return null;
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async delete(key: string): Promise<void> {
    const normalized = normalizeStorageKey(key);
    if (!normalized) return;
    const target = this.resolveInside(normalized);
    await fs.rm(target, { force: true });
  }

  async copy(fromKey: string, toKey: string): Promise<void> {
    const from = this.resolveInside(fromKey);
    const to = this.resolveInside(toKey);
    await this.assertNoSymlinkEscape(to);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const from = this.resolveInside(fromKey);
    const to = this.resolveInside(toKey);
    await this.assertNoSymlinkEscape(to);
    await fs.mkdir(path.dirname(to), { recursive: true });
    try {
      await fs.rename(from, to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EXDEV') {
        await fs.copyFile(from, to);
        await fs.rm(from, { force: true });
        return;
      }
      throw error;
    }
  }

  async createFolder(folderPath: string): Promise<void> {
    const normalized = normalizeStorageKey(folderPath);
    if (!normalized) throw new Error(`Invalid folder path: ${folderPath}`);
    const target = this.resolveInside(normalized);
    await this.assertNoSymlinkEscape(target);
    await fs.mkdir(target, { recursive: true });
  }

  async removePrefix(folderPath: string): Promise<void> {
    const normalized = normalizeStorageKey(folderPath);
    if (!normalized) return;
    const target = this.resolveInside(normalized);
    await fs.rm(target, { recursive: true, force: true });
  }

  async movePrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    const from = normalizeStorageKey(fromPrefix);
    const to = normalizeStorageKey(toPrefix);
    if (!from || !to || from === to) return;
    const fromDir = this.resolveInside(from);
    const toDir = this.resolveInside(to);
    await this.assertNoSymlinkEscape(toDir);
    await fs.mkdir(path.dirname(toDir), { recursive: true });
    try {
      await fs.rename(fromDir, toDir);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EXDEV' && (error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw error;
      }
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    }
    await fs.cp(fromDir, toDir, { recursive: true });
    await fs.rm(fromDir, { recursive: true, force: true });
  }

  async copyPrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    const from = normalizeStorageKey(fromPrefix);
    const to = normalizeStorageKey(toPrefix);
    if (!from || !to || from === to) return;
    const fromDir = this.resolveInside(from);
    const toDir = this.resolveInside(to);
    await this.assertNoSymlinkEscape(toDir);
    await fs.mkdir(path.dirname(toDir), { recursive: true });
    await fs.cp(fromDir, toDir, { recursive: true });
  }

  async listPrefix(prefix: string): Promise<PrefixListEntry[]> {
    const normalized = normalizeStorageKey(prefix) ?? '';
    const base = normalized ? this.resolveInside(normalized) : this.root;
    const out: PrefixListEntry[] = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (!rel && entry.isDirectory() && childRel === PRIVATE_STORAGE_PREFIX.slice(0, -1)) {
          continue; // private communications storage is not library content
        }
        if (entry.isDirectory()) {
          await walk(path.join(dir, entry.name), childRel);
        } else if (entry.isFile()) {
          const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
          out.push({ key: childRel, sizeBytes: stat?.size ?? 0 });
        }
      }
    };
    await walk(base, normalized);
    return out;
  }

  async verify(): Promise<{ ok: boolean; message: string }> {
    try {
      await fs.mkdir(this.root, { recursive: true });
      const probe = path.join(this.root, '.media-write-probe');
      await fs.writeFile(probe, 'ok');
      await fs.rm(probe, { force: true });
      return { ok: true, message: `Local media directory is writable (${splitStorageKey(this.root).filename || this.root}).` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Local media directory is not writable.' };
    }
  }
}

