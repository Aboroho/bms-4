import 'server-only';

import { inflateRawSync } from 'node:zlib';

import { CRC_TABLE } from './zip-crc';

/**
 * Minimal, dependency-free ZIP reader/writer used by the media manager.
 *
 * The reader implements only what the archive-extraction feature needs and
 * is written defensively: entries are parsed from the CENTRAL directory
 * (never the streamed local headers, which attackers control freely in
 * malformed archives), stored (method 0) and deflate (method 8) payloads
 * are supported, and every structural anomaly aborts the parse. Data
 * descriptors, multi-disk archives and encrypted entries are rejected —
 * legitimate files produced by common archivers never need them.
 */

export type ZipEntry = {
  /** Cleaned relative path (no leading slashes, no traversal segments). */
  path: string;
  /** Raw path exactly as recorded in the archive (for reporting). */
  rawPath: string;
  isDirectory: boolean;
  uncompressedSize: number;
  compressedSize: number;
  crc32: number;
  method: number;
  /** Absolute offset of the local header in the buffer. */
  localHeaderOffset: number;
};

export type ZipDirectory = {
  entries: ZipEntry[];
};

const MAX_ENTRIES = 5_000;
const MAX_END_RECORD_SCAN = 65_600 + 22;

function readUInt16(buffer: Buffer, offset: number): number {
  return buffer.readUInt16LE(offset);
}

function readUInt32(buffer: Buffer, offset: number): number {
  return buffer.readUInt32LE(offset);
}

function needsAscii(path: string): boolean {
  return /^[\x20-\x7e]*$/.test(path);
}

/**
 * Locates and parses the End Of Central Directory record, then the central
 * directory itself. Throws a descriptive error for every malformed shape.
 */
export function readZipDirectory(buffer: Buffer): ZipDirectory {
  // Find the EOCD signature scanning backwards (a comment may follow it).
  const scanStart = Math.max(0, buffer.length - MAX_END_RECORD_SCAN);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= scanStart; i -= 1) {
    if (readUInt32(buffer, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a readable ZIP archive (no end-of-central-directory record).');
  const diskNumber = readUInt16(buffer, eocd + 4);
  const diskWithDirectory = readUInt16(buffer, eocd + 6);
  const entriesOnDisk = readUInt16(buffer, eocd + 8);
  const totalEntries = readUInt16(buffer, eocd + 10);
  if (diskNumber !== 0 || diskWithDirectory !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Multi-disk archives are not supported.');
  }
  if (totalEntries > MAX_ENTRIES) {
    throw new Error(`Archive has too many entries (maximum ${MAX_ENTRIES}).`);
  }
  const directorySize = readUInt32(buffer, eocd + 12);
  const directoryOffset = readUInt32(buffer, eocd + 16);
  if (directoryOffset + directorySize > eocd) {
    throw new Error('ZIP central directory is inconsistent with the archive size.');
  }

  const entries: ZipEntry[] = [];
  let cursor = directoryOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > buffer.length || readUInt32(buffer, cursor) !== 0x02014b50) {
      throw new Error('ZIP central directory is corrupt.');
    }
    const flags = readUInt16(buffer, cursor + 8);
    const method = readUInt16(buffer, cursor + 10);
    const crc32 = readUInt32(buffer, cursor + 16);
    const compressedSize = readUInt32(buffer, cursor + 20);
    const uncompressedSize = readUInt32(buffer, cursor + 24);
    const nameLength = readUInt16(buffer, cursor + 28);
    const extraLength = readUInt16(buffer, cursor + 30);
    const commentLength = readUInt16(buffer, cursor + 32);
    const externalAttributes = readUInt32(buffer, cursor + 38);
    const localHeaderOffset = readUInt32(buffer, cursor + 42);
    const rawPath = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (cursor > directoryOffset + directorySize) {
      throw new Error('ZIP central directory is corrupt.');
    }
    if ((flags & 0x1) !== 0) throw new Error('Encrypted archives are not supported.');
    // Unix mode lives in the high 16 bits of the external attributes; any
    // symlink / special file type (S_IFLNK 0o120000 and friends) is unsafe.
    const mode = (externalAttributes >>> 16) & 0xffff;
    const fileType = mode & 0xf000;
    const isDirectory = rawPath.endsWith('/') || fileType === 0x4000;
    if (!isDirectory && fileType !== 0 && fileType !== 0x8000) {
      throw new Error(`Entry "${rawPath}" is not a regular file (symlinks and special entries are not supported).`);
    }
    entries.push({
      path: rawPath,
      rawPath,
      isDirectory,
      uncompressedSize,
      compressedSize,
      crc32,
      method,
      localHeaderOffset,
    });
  }
  return { entries };
}

const SAFE_PATH = /^(?!\.)(?!.*(^|\/)\.(?:\.)?($|\/))[^\x00-\x1f]+$/;

/**
 * Cleans one archive entry path: backslashes become slashes, Windows drive
 * letters and absolute paths are rejected, `.`/`..` segments and control
 * characters are rejected, leading/trailing slashes are trimmed. Returns
 * null for anything that is not a safe relative path.
 */
export function safeArchivePath(rawPath: string): string | null {
  // Directory entries conventionally carry a trailing slash; validate the
  // path without it — readZipDirectory tracks directory-ness separately,
  // so dropping the slash keeps empty folders extractable instead of
  // silently skipping (and flattening) the whole hierarchy.
  const candidate = rawPath.replace(/\\/g, '/').trim();
  const normalized = candidate.endsWith('/') && !candidate.endsWith('//') ? candidate.slice(0, -1) : candidate;
  if (!normalized) return null;
  if (/^[a-zA-Z]:/.test(normalized)) return null; // drive letter
  if (normalized.startsWith('/') || normalized.includes('//')) return null;
  if (!SAFE_PATH.test(normalized)) return null;
  for (const segment of normalized.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return null;
  }
  // Control characters and any remaining surprises are refused.
  if (!needsAscii(normalized)) return null;
  return normalized;
}

const MAX_ENTRY_BYTES = 512 * 1024 * 1024; // hard per-entry ceiling

/**
 * Decompresses one entry and verifies its CRC32 and declared size. Only
 * stored (0) and deflate (8) payloads are accepted; anything else is a
 * structural attack signal.
 */
export function extractZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  if (entry.isDirectory) return Buffer.alloc(0);
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Entry "${entry.path}" uses an unsupported compression method (${entry.method}).`);
  }
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) {
    throw new Error(`Entry "${entry.path}" is too large to extract.`);
  }
  // Local header: signature(4) + fixed fields(26) + name + extra.
  if (entry.localHeaderOffset + 30 > buffer.length || readUInt32(buffer, entry.localHeaderOffset) !== 0x04034b50) {
    throw new Error(`Entry "${entry.path}" has a corrupt local header.`);
  }
  const nameLength = readUInt16(buffer, entry.localHeaderOffset + 26);
  const extraLength = readUInt16(buffer, entry.localHeaderOffset + 28);
  const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new Error(`Entry "${entry.path}" extends beyond the archive (possible zip bomb).`);
  }
  const payload = buffer.subarray(dataStart, dataEnd);
  let content: Buffer;
  if (entry.method === 0) {
    content = Buffer.from(payload);
  } else {
    content = inflateRawSync(payload, { maxOutputLength: MAX_ENTRY_BYTES });
  }
  if (content.length !== entry.uncompressedSize) {
    throw new Error(`Entry "${entry.path}" decompressed to an unexpected size.`);
  }
  const crc = crc32Of(content);
  if (crc !== entry.crc32) {
    throw new Error(`Entry "${entry.path}" failed its checksum (CRC mismatch).`);
  }
  return content;
}

export function crc32Of(content: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < content.length; i += 1) {
    crc = CRC_TABLE[(crc ^ content[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a ZIP archive (STORE method) from in-memory entries. Entries are
 * written sequentially into a list of buffers so no entry is ever held
 * twice, and the central directory is appended at the end. This keeps the
 * streaming route's memory bounded to one entry at a time when fed through
 * the caller's generator.
 */
export function buildZipBuffer(entries: Array<{ path: string; content?: Buffer; isDirectory?: boolean }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const utf8Flag = 0x0800;
  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.path, 'utf8');
    // Directory entries have no payload — `content` may be omitted.
    const content = entry.isDirectory || !entry.content ? Buffer.alloc(0) : entry.content;
    const crc = entry.isDirectory ? 0 : crc32Of(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(utf8Flag, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date (1980-01-01)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuffer, content);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(utf8Flag, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0x21, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(content.length, 20);
    dir.writeUInt32LE(content.length, 24);
    dir.writeUInt16LE(nameBuffer.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(entry.isDirectory ? 0x10 : 0, 38); // external attrs: directory bit
    dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuffer);
    offset += local.length + nameBuffer.length + content.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, ...central, end]);
}
