import 'server-only';

import { randomUUID } from 'node:crypto';
import { constants as fsConstants, type Dirent, type WriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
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
 * file copies. Every key is resolved through the canonical (realpath'd)
 * root so a crafted key can never escape via `..`, absolute paths or
 * symlinks, and a not-yet-created root/folder is a normal state — never a
 * security error.
 *
 * Path-safety model:
 *  - The configured root is created if missing and canonicalized once with
 *    `fs.realpath()`; that physical directory is the trusted boundary. The
 *    root may itself be (or sit under) a symlink — operator configuration —
 *    because it is resolved before anything is compared against it.
 *  - Below the root, every existing component of a key is validated with
 *    `lstat`. Media trees contain real files and directories only: any
 *    symlink component — final or intermediate, dangling or not — is
 *    rejected, because following one could silently redirect reads/writes
 *    outside the root and a symlink inside the tree breaks the
 *    key↔path invariant the library relies on.
 *  - Missing components are not errors: writers create them incrementally
 *    (`ensureDirectory`, one verified `mkdir` at a time), readers report
 *    not-found. Nothing ever walks above the canonical root to decide
 *    safety, which is what previously turned a missing root into a false
 *    "symlink escape".
 *  - File opens use `O_NOFOLLOW` (and `O_NONBLOCK` for reads, so a planted
 *    FIFO can never hang a request), writes go to an `O_EXCL` temp file in
 *    the verified parent directory and are renamed over the target — the
 *    rename replaces a symlink itself instead of following it, and the
 *    final component is re-checked with `lstat` immediately before.
 *  - Recursive operations walk with `readdir` Dirents (`lstat` semantics):
 *    deletion unlinks symlinks themselves without descending into them,
 *    listing skips them, and prefix copy/move refuse trees containing
 *    them before mutating anything.
 */

/** Read opens: never follow a final symlink, never block on a FIFO. */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | (fsConstants.O_NONBLOCK ?? 0);

/** Temp-file creation: fail on any pre-existing path, never follow one. */
const WRITE_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW;

/** A storage path cannot be trusted: it escapes the root or is unusable. */
class StoragePathError extends Error {
  constructor(
    readonly code: 'SYMLINK_ESCAPE' | 'NOT_A_DIRECTORY',
    message: string,
  ) {
    super(message);
    this.name = 'StoragePathError';
  }
}

function symlinkEscapeError(key: string, component: string): StoragePathError {
  return new StoragePathError(
    'SYMLINK_ESCAPE',
    `Storage path escapes the media root through a symlink: ${key} (symlink at ${component}). Refusing to follow it — remove the symlink or replace it with a real file/directory inside the media root.`,
  );
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function isInside(rootAbs: string, targetAbs: string): boolean {
  const relative = path.relative(rootAbs, targetAbs);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'LOCAL' as const;
  private readonly configuredRoot: string;
  private canonicalRootPromise: Promise<string> | null = null;

  constructor(root: string) {
    this.configuredRoot = path.resolve(root);
  }

  storageRoot(): string {
    return this.configuredRoot;
  }

  /**
   * The canonical physical root: created when missing, then resolved with
   * `realpath` so every later containment check compares physical paths.
   * Initialization is lazy (first operation) and cached; a failed attempt
   * is not cached, so a volume mounted later is picked up on retry.
   */
  private canonicalRoot(): Promise<string> {
    if (!this.canonicalRootPromise) {
      const pending = (async (): Promise<string> => {
        await fs.mkdir(this.configuredRoot, { recursive: true });
        const real = await fs.realpath(this.configuredRoot);
        if (!(await fs.stat(real)).isDirectory()) {
          throw new Error(`Media storage root is not a directory: ${this.configuredRoot}`);
        }
        return real;
      })();
      this.canonicalRootPromise = pending;
      pending.catch(() => {
        if (this.canonicalRootPromise === pending) this.canonicalRootPromise = null;
      });
    }
    return this.canonicalRootPromise;
  }

  /** Lexical resolution of an already-normalized key inside the root. */
  private resolveNormalized(
    canonicalRoot: string,
    normalized: string,
    keyForError: string,
  ): { absolute: string; segments: string[] } {
    const segments = normalized.split('/');
    const absolute = path.join(canonicalRoot, ...segments);
    if (absolute === canonicalRoot || !isInside(canonicalRoot, absolute)) {
      throw new Error(`Storage key escapes the media root: ${keyForError}`);
    }
    return { absolute, segments };
  }

  /** Validates + resolves a key; throws on invalid/escaping keys. */
  private async resolveForKey(
    key: string,
  ): Promise<{ root: string; absolute: string; segments: string[] }> {
    const normalized = normalizeStorageKey(key);
    if (normalized === null || normalized === '') {
      throw new Error(`Invalid storage key: ${key}`);
    }
    const root = await this.canonicalRoot();
    const { absolute, segments } = this.resolveNormalized(root, normalized, key);
    return { root, absolute, segments };
  }

  /**
   * Validates every existing component of `segments` below the canonical
   * root with `lstat`. Returns the index of the first missing component
   * (`segments.length` when the whole path exists). Missing components are
   * not errors — writers create them, readers report not-found. Any
   * symlink component is rejected; an existing non-final component must
   * be a directory.
   */
  private async assertSafeComponents(
    canonicalRoot: string,
    segments: string[],
    keyForError: string,
  ): Promise<number> {
    let current = canonicalRoot;
    for (let i = 0; i < segments.length; i += 1) {
      current = path.join(current, segments[i]);
      let stat: Awaited<ReturnType<typeof fs.lstat>>;
      try {
        stat = await fs.lstat(current);
      } catch (error) {
        if (isMissing(error)) return i;
        throw error;
      }
      if (stat.isSymbolicLink()) {
        throw symlinkEscapeError(keyForError, segments.slice(0, i + 1).join('/'));
      }
      if (i < segments.length - 1 && !stat.isDirectory()) {
        throw new StoragePathError(
          'NOT_A_DIRECTORY',
          `Storage path component is not a directory: ${keyForError} (at ${segments.slice(0, i + 1).join('/')})`,
        );
      }
    }
    return segments.length;
  }

  /**
   * Creates `segments` below the canonical root one component at a time,
   * verifying each component with `lstat` (never a symlink, always a
   * directory) and re-checking the finished directory's real path against
   * the trusted root — so a symlink substituted mid-creation is caught
   * instead of silently redirecting the writes that follow.
   */
  private async ensureDirectory(
    canonicalRoot: string,
    segments: string[],
    keyForError: string,
  ): Promise<string> {
    let current = canonicalRoot;
    for (let i = 0; i < segments.length; i += 1) {
      current = path.join(current, segments[i]);
      let stat: Awaited<ReturnType<typeof fs.lstat>> | null = null;
      try {
        stat = await fs.lstat(current);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      if (stat === null) {
        try {
          await fs.mkdir(current);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
        }
        stat = await fs.lstat(current);
      }
      if (stat.isSymbolicLink()) {
        throw symlinkEscapeError(keyForError, segments.slice(0, i + 1).join('/'));
      }
      if (!stat.isDirectory()) {
        throw new StoragePathError(
          'NOT_A_DIRECTORY',
          `Storage path component is not a directory: ${keyForError} (at ${segments.slice(0, i + 1).join('/')})`,
        );
      }
    }
    const real = await fs.realpath(current);
    if (!isInside(canonicalRoot, real)) {
      throw symlinkEscapeError(keyForError, segments.join('/') || keyForError);
    }
    return current;
  }

  /** `ensureDirectory` for an absolute directory already under the root. */
  private async ensureDirectoryAbs(
    canonicalRoot: string,
    absoluteDir: string,
    keyForError: string,
  ): Promise<string> {
    const relative = path.relative(canonicalRoot, absoluteDir);
    const segments = relative ? relative.split(path.sep) : [];
    return this.ensureDirectory(canonicalRoot, segments, keyForError);
  }

  /** Rejects a final component that is a symlink or a directory (pre-rename). */
  private async assertFinalReplaceable(absolute: string, keyForError: string): Promise<void> {
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(absolute);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw symlinkEscapeError(keyForError, path.basename(absolute));
    }
    if (stat.isDirectory()) {
      throw new Error(`Storage target is a directory: ${keyForError}`);
    }
  }

  /**
   * Backstop for copy/move: refuses to overwrite an existing destination so
   * a raced or mis-planned rename can never destroy another file's bytes.
   * Services pre-check the catalogue; this guards the storage layer itself.
   */
  private async assertDestinationAbsent(absolute: string, keyForError: string): Promise<void> {
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(absolute);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw symlinkEscapeError(keyForError, path.basename(absolute));
    }
    throw new Error(`Storage destination already exists: ${keyForError}`);
  }

  /** Rejects only a symlink final component (prefix renames may land on an empty directory). */
  private async assertNotSymlinkFinal(absolute: string, keyForError: string): Promise<void> {
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(absolute);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw symlinkEscapeError(keyForError, path.basename(absolute));
    }
  }

  /**
   * Writes via an `O_EXCL|O_NOFOLLOW` temp file in the verified parent
   * directory, fsyncs, then renames over the target. The final component
   * is re-checked with `lstat` immediately before the rename, and the
   * rename itself replaces a symlink rather than following it.
   */
  private async writeAtomically(
    parentAbs: string,
    finalAbs: string,
    keyForError: string,
    produce: (stream: WriteStream) => Promise<number>,
  ): Promise<number> {
    const tmpAbs = path.join(parentAbs, `.bms-tmp-${process.pid}-${randomUUID()}`);
    // The write stream owns (and closes) this handle: FileHandle.createWriteStream
    // must never be closed manually afterwards — that close can hang.
    const handle = await fs.open(tmpAbs, WRITE_FLAGS, 0o600);
    let bytes: number;
    try {
      bytes = await produce(handle.createWriteStream());
    } catch (error) {
      await fs.rm(tmpAbs, { force: true }).catch(() => undefined);
      throw error;
    }
    // Best-effort durability flush through a short-lived read handle
    // (the previous implementation did not fsync at all).
    try {
      const flush = await fs.open(tmpAbs, READ_FLAGS);
      try {
        await flush.sync();
      } finally {
        await flush.close();
      }
    } catch {
      // Ignore: the stream close already handed the bytes to the kernel.
    }
    try {
      await this.assertFinalReplaceable(finalAbs, keyForError);
      await fs.rename(tmpAbs, finalAbs);
    } catch (error) {
      await fs.rm(tmpAbs, { force: true }).catch(() => undefined);
      throw error;
    }
    return bytes;
  }

  /** Opens a regular file without following links; missing → NotFound. */
  private async openReadFile(
    absolute: string,
    key: string,
  ): Promise<{ handle: fs.FileHandle; sizeBytes: number }> {
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(absolute, READ_FLAGS);
    } catch (error) {
      if (isMissing(error)) throw new StorageObjectNotFoundError(key);
      throw error;
    }
    const stat = await handle.stat();
    if (!stat.isFile()) {
      await handle.close();
      throw new StorageObjectNotFoundError(key);
    }
    return { handle, sizeBytes: stat.size };
  }

  /** Stream-copies one validated file into `parentAbs` atomically. */
  private async copyFileResolved(
    fromAbs: string,
    fromKey: string,
    parentAbs: string,
    toAbs: string,
    toKey: string,
  ): Promise<void> {
    const { handle, sizeBytes } = await this.openReadFile(fromAbs, fromKey);
    // The read stream owns (and closes) the source handle on completion.
    await this.writeAtomically(parentAbs, toAbs, toKey, async (stream) => {
      await pipeline(handle.createReadStream(), stream);
      return sizeBytes;
    });
  }

  /**
   * Collects the files/directories under `absolute` (inclusive) without
   * following links. Throws on the first symlink encountered so prefix
   * copy/move can refuse the whole tree before mutating anything.
   */
  private async scanTree(
    canonicalRoot: string,
    absolute: string,
    keyForError: string,
  ): Promise<{ files: string[]; dirs: string[] }> {
    const files: string[] = [];
    const dirs: string[] = [];
    const walk = async (dirAbs: string): Promise<void> => {
      dirs.push(dirAbs);
      const entries = await fs.readdir(dirAbs, { withFileTypes: true });
      for (const entry of entries) {
        const child = path.join(dirAbs, entry.name);
        if (entry.isSymbolicLink()) {
          throw symlinkEscapeError(keyForError, path.relative(canonicalRoot, child).split(path.sep).join('/'));
        }
        if (entry.isDirectory()) {
          await walk(child);
        } else if (entry.isFile()) {
          files.push(child);
        } else {
          throw new Error(`Unsupported special file in storage tree: ${keyForError} (at ${entry.name})`);
        }
      }
    };
    await walk(absolute);
    return { files, dirs };
  }

  /** Copies a validated tree (scan refuses symlink trees before any write). */
  private async copyTreeContents(
    canonicalRoot: string,
    srcAbs: string,
    dstAbs: string,
    keyForError: string,
  ): Promise<void> {
    const { files, dirs } = await this.scanTree(canonicalRoot, srcAbs, keyForError);
    for (const dirAbs of dirs) {
      const rel = path.relative(srcAbs, dirAbs);
      await this.ensureDirectoryAbs(canonicalRoot, rel ? path.join(dstAbs, rel) : dstAbs, keyForError);
    }
    for (const fileAbs of files) {
      const rel = path.relative(srcAbs, fileAbs);
      const dstFile = path.join(dstAbs, rel);
      await this.copyFileResolved(fileAbs, keyForError, path.dirname(dstFile), dstFile, keyForError);
    }
  }

  /**
   * Recursive removal that never follows symlinks: entries come from
   * `readdir` Dirents (`lstat` semantics), symlinked entries are unlinked
   * themselves, and directories are removed bottom-up.
   */
  private async removeTree(absolute: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return;
      // A plain file (or other non-directory) at the prefix itself.
      if ((error as NodeJS.ErrnoException)?.code === 'ENOTDIR') {
        await fs.rm(absolute, { force: true });
        return;
      }
      throw error;
    }
    for (const entry of entries) {
      const child = path.join(absolute, entry.name);
      if (entry.isDirectory()) {
        await this.removeTree(child);
      } else {
        await fs.rm(child, { force: true }).catch((error: unknown) => {
          if (!isMissing(error)) throw error;
        });
      }
    }
    await fs.rmdir(absolute).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
    });
  }

  async put(key: string, body: Buffer | Readable | Uint8Array, mimeType?: string): Promise<StoredObjectMeta> {
    const { root, absolute, segments } = await this.resolveForKey(key);
    await this.assertSafeComponents(root, segments, key);
    const parent = await this.ensureDirectory(root, segments.slice(0, -1), key);
    let bytes: number;
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      bytes = await this.writeAtomically(parent, absolute, key, async (stream) => {
        await pipeline(Readable.from([body]), stream);
        return body.byteLength;
      });
    } else {
      bytes = await this.writeAtomically(parent, absolute, key, async (stream) => {
        let count = 0;
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            count += chunk.length;
            callback(null, chunk);
          },
        });
        await pipeline(body, counter, stream);
        return count;
      });
    }
    return { sizeBytes: bytes, mimeType };
  }

  async get(key: string, range?: ByteRange): Promise<ObjectRead> {
    const { root, absolute, segments } = await this.resolveForKey(key);
    try {
      await this.assertSafeComponents(root, segments, key);
    } catch (error) {
      if (error instanceof StoragePathError && error.code === 'NOT_A_DIRECTORY') {
        throw new StorageObjectNotFoundError(key);
      }
      throw error;
    }
    const { handle, sizeBytes: total } = await this.openReadFile(absolute, key);
    if (range) {
      const start = Math.max(0, range.start);
      const end = Math.min(total - 1, range.end ?? total - 1);
      return {
        body: handle.createReadStream({ start, end }),
        sizeBytes: end - start + 1,
        start,
        end,
        totalSize: total,
      };
    }
    return { body: handle.createReadStream(), sizeBytes: total, totalSize: total };
  }

  async head(key: string): Promise<StoredObjectMeta | null> {
    const normalized = normalizeStorageKey(key);
    if (!normalized) return null;
    const root = await this.canonicalRoot();
    const { absolute, segments } = this.resolveNormalized(root, normalized, key);
    try {
      await this.assertSafeComponents(root, segments, key);
    } catch (error) {
      if (error instanceof StoragePathError && error.code === 'NOT_A_DIRECTORY') return null;
      throw error;
    }
    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(absolute, READ_FLAGS);
      const stat = await handle.stat();
      return stat.isFile() ? { sizeBytes: stat.size } : null;
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async delete(key: string): Promise<void> {
    const normalized = normalizeStorageKey(key);
    if (!normalized) return;
    const root = await this.canonicalRoot();
    const { absolute, segments } = this.resolveNormalized(root, normalized, key);
    const existing = await this.assertSafeComponents(root, segments, key);
    if (existing < segments.length) return; // nothing there (force semantics)
    await fs.rm(absolute, { force: true });
  }

  async copy(fromKey: string, toKey: string): Promise<void> {
    const from = await this.resolveForKey(fromKey);
    const to = await this.resolveForKey(toKey);
    await this.assertSafeComponents(from.root, from.segments, fromKey);
    await this.assertSafeComponents(to.root, to.segments, toKey);
    await this.assertDestinationAbsent(to.absolute, toKey);
    const parent = await this.ensureDirectory(to.root, to.segments.slice(0, -1), toKey);
    await this.copyFileResolved(from.absolute, fromKey, parent, to.absolute, toKey);
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const from = await this.resolveForKey(fromKey);
    const to = await this.resolveForKey(toKey);
    await this.assertSafeComponents(from.root, from.segments, fromKey);
    await this.assertSafeComponents(to.root, to.segments, toKey);
    const parent = await this.ensureDirectory(to.root, to.segments.slice(0, -1), toKey);
    await this.assertDestinationAbsent(to.absolute, toKey);
    try {
      await this.assertFinalReplaceable(to.absolute, toKey);
      await fs.rename(from.absolute, to.absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EXDEV') throw error;
      await this.copyFileResolved(from.absolute, fromKey, parent, to.absolute, toKey);
      await fs.rm(from.absolute, { force: true });
    }
  }

  async createFolder(folderPath: string): Promise<void> {
    const normalized = normalizeStorageKey(folderPath);
    if (!normalized) throw new Error(`Invalid folder path: ${folderPath}`);
    const root = await this.canonicalRoot();
    const { segments } = this.resolveNormalized(root, normalized, folderPath);
    await this.ensureDirectory(root, segments, folderPath);
  }

  async removePrefix(folderPath: string): Promise<void> {
    const normalized = normalizeStorageKey(folderPath);
    if (!normalized) return;
    const root = await this.canonicalRoot();
    const { absolute, segments } = this.resolveNormalized(root, normalized, folderPath);
    const existing = await this.assertSafeComponents(root, segments, folderPath);
    if (existing < segments.length) return;
    await this.removeTree(absolute);
  }

  async movePrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    const from = normalizeStorageKey(fromPrefix);
    const to = normalizeStorageKey(toPrefix);
    if (!from || !to || from === to) return;
    const root = await this.canonicalRoot();
    const fromResolved = this.resolveNormalized(root, from, fromPrefix);
    const toResolved = this.resolveNormalized(root, to, toPrefix);
    const existing = await this.assertSafeComponents(root, fromResolved.segments, fromPrefix);
    if (existing < fromResolved.segments.length) return; // missing source: no-op
    const fromStat = await fs.lstat(fromResolved.absolute);
    if (!fromStat.isDirectory()) {
      // A single file addressed by prefix: plain file move semantics.
      await this.move(fromPrefix, toPrefix);
      return;
    }
    await this.assertSafeComponents(root, toResolved.segments, toPrefix);
    // Refuse trees containing symlinks before mutating anything.
    await this.scanTree(root, fromResolved.absolute, fromPrefix);
    await this.ensureDirectory(root, toResolved.segments.slice(0, -1), toPrefix);
    await this.assertNotSymlinkFinal(toResolved.absolute, toPrefix);
    try {
      await fs.rename(fromResolved.absolute, toResolved.absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EXDEV') throw error;
      try {
        await this.copyTreeContents(root, fromResolved.absolute, toResolved.absolute, fromPrefix);
        await this.removeTree(fromResolved.absolute);
      } catch (copyError) {
        // Cross-device move failed mid-copy: unwind the partial destination
        // so a retry starts clean and the source stays authoritative.
        await this.removeTree(toResolved.absolute).catch(() => undefined);
        throw copyError;
      }
    }
  }

  async copyPrefix(fromPrefix: string, toPrefix: string): Promise<void> {
    const from = normalizeStorageKey(fromPrefix);
    const to = normalizeStorageKey(toPrefix);
    if (!from || !to || from === to) return;
    const root = await this.canonicalRoot();
    const fromResolved = this.resolveNormalized(root, from, fromPrefix);
    const toResolved = this.resolveNormalized(root, to, toPrefix);
    const existing = await this.assertSafeComponents(root, fromResolved.segments, fromPrefix);
    if (existing < fromResolved.segments.length) {
      throw new StorageObjectNotFoundError(fromPrefix);
    }
    await this.assertSafeComponents(root, toResolved.segments, toPrefix);
    const fromStat = await fs.lstat(fromResolved.absolute);
    if (!fromStat.isDirectory()) {
      // A single file addressed by prefix: plain file copy semantics.
      await this.copy(fromPrefix, toPrefix);
      return;
    }
    await this.copyTreeContents(root, fromResolved.absolute, toResolved.absolute, fromPrefix);
  }

  async listPrefix(prefix: string): Promise<PrefixListEntry[]> {
    const normalized = normalizeStorageKey(prefix) ?? '';
    const root = await this.canonicalRoot();
    if (!normalized) {
      return this.listTree(root, '');
    }
    const { absolute, segments } = this.resolveNormalized(root, normalized, prefix);
    const existing = await this.assertSafeComponents(root, segments, prefix);
    if (existing < segments.length) return [];
    return this.listTree(absolute, normalized);
  }

  private async listTree(baseAbs: string, baseKey: string): Promise<PrefixListEntry[]> {
    const out: PrefixListEntry[] = [];
    const walk = async (dirAbs: string, rel: string): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await fs.readdir(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        // Dirents use lstat semantics: symlink entries are neither files
        // nor directories here, and are never descended into or exposed.
        if (entry.isSymbolicLink()) continue;
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (!rel && entry.isDirectory() && childRel === PRIVATE_STORAGE_PREFIX.slice(0, -1)) {
          continue; // private communications storage is not library content
        }
        if (entry.isDirectory()) {
          await walk(path.join(dirAbs, entry.name), childRel);
        } else if (entry.isFile()) {
          const stat = await fs.lstat(path.join(dirAbs, entry.name)).catch(() => null);
          out.push({ key: childRel, sizeBytes: stat?.size ?? 0 });
        }
      }
    };
    await walk(baseAbs, baseKey);
    return out;
  }

  async verify(): Promise<{ ok: boolean; message: string }> {
    try {
      const root = await this.canonicalRoot();
      const probe = path.join(root, '.media-write-probe');
      // Removing a stale probe (or a planted symlink) never follows it.
      await fs.rm(probe, { force: true });
      const handle = await fs.open(
        probe,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.writeFile('ok');
      } finally {
        await handle.close();
      }
      await fs.rm(probe, { force: true });
      return { ok: true, message: `Local media directory is writable (${splitStorageKey(this.configuredRoot).filename || this.configuredRoot}).` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Local media directory is not writable.' };
    }
  }
}
