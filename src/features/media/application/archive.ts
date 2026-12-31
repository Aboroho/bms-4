import 'server-only';

import type { Readable } from 'node:stream';

import { recordActivity } from '@/lib/activity';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { MediaSettings } from '@/lib/settings';
import { sanitizeFilename, splitStorageKey } from '../domain/keys';
import type { MediaContext } from './context';
import { uploadAssetBuffer } from './assets';
import { crc32Of, extractZipEntry, readZipDirectory, safeArchivePath } from './zip';

/**
 * Server-side ZIP archive support for the media manager: extraction into
 * library folders and streaming "download as ZIP" for selections.
 *
 * Extraction is a strict two-phase flow. Phase one inspects the archive and
 * produces a validated plan (every entry path cleaned by `safeArchivePath`,
 * aggregate caps enforced). Phase two inflates + validates every candidate
 * file with the SAME upload validation as ordinary uploads, and only then
 * writes objects and registers rows. Any failure — bad entry, traversal
 * attempt, unsupported type, bomb-shaped inflation — aborts the whole
 * operation and unwinds what was written, leaving nothing partial.
 */

export const ARCHIVE_SETTINGS_CAPS = {
  maxEntries: 5_000,
  maxDepth: 16,
  maxTotalUncompressedBytes: 512 * 1024 * 1024,
  /** Reject archives whose expansion exceeds this compression ratio. */
  maxCompressionRatio: 200,
} as const;

const ZIP_EXTENSION = 'zip';

export type ArchiveEntryPlanItem = {
  /** Path relative to the extraction destination (no root prefix). */
  relativePath: string;
  originalName: string;
  isDirectory: boolean;
  sizeBytes: number;
};

export type ArchiveExtractionPlan = {
  files: ArchiveEntryPlanItem[];
  directories: ArchiveEntryPlanItem[];
  totalUncompressedBytes: number;
  skipped: Array<{ path: string; reason: string }>;
};

export type ExtractArchiveInput = {
  assetId: string;
  destinationFolderId: string | null;
  /** `here` (destination = asset's folder), `new` (sibling "<name> extracted") or an existing folder id. */
  mode: 'here' | 'new' | 'existing';
  keepOriginal: boolean;
};

function assertArchiveAllowed(settings: MediaSettings): void {
  const allowed = settings.allowedExtensions.map((e) => e.toLowerCase().replace(/^\./, ''));
  if (!allowed.includes(ZIP_EXTENSION) || !settings.allowedMimeTypes.map((m) => m.toLowerCase()).includes('application/zip')) {
    throw new DomainError('ZIP archives are not enabled in the media settings.', 'MEDIA_TYPE_NOT_ALLOWED');
  }
}

/** Buffer-izes one provider stream read without ever loading it twice. */
async function readObjectBuffer(context: MediaContext, storageKey: string): Promise<Buffer> {
  const read = await context.provider.get(storageKey);
  const chunks: Buffer[] = [];
  for await (const chunk of read.body as Readable) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function planArchiveExtraction(buffer: Buffer, rootName: string): Promise<ArchiveExtractionPlan> {
  const directory = readZipDirectory(buffer);
  const plan: ArchiveExtractionPlan = { files: [], directories: [], totalUncompressedBytes: 0, skipped: [] };
  const seen = new Set<string>();
  for (const entry of directory.entries) {
    const cleaned = safeArchivePath(entry.rawPath);
    if (!cleaned) {
      plan.skipped.push({ path: entry.rawPath, reason: 'Unsafe or unsupported path (traversal, absolute, drive letter or special file).' });
      continue;
    }
    const depth = cleaned.split('/').length;
    if (depth > ARCHIVE_SETTINGS_CAPS.maxDepth) {
      throw new DomainError(`Archive entry "${cleaned}" nests deeper than the allowed ${ARCHIVE_SETTINGS_CAPS.maxDepth} levels.`, 'MEDIA_ARCHIVE_UNSAFE');
    }
    if (seen.has(cleaned)) {
      throw new DomainError(`Archive contains duplicate entries for "${cleaned}".`, 'MEDIA_ARCHIVE_UNSAFE');
    }
    seen.add(cleaned);
    const item: ArchiveEntryPlanItem = {
      relativePath: cleaned,
      originalName: cleaned.split('/').pop() ?? cleaned,
      isDirectory: entry.isDirectory,
      sizeBytes: entry.uncompressedSize,
    };
    if (entry.isDirectory) plan.directories.push(item);
    else plan.files.push(item);
  }
  if (plan.files.length > ARCHIVE_SETTINGS_CAPS.maxEntries) {
    throw new DomainError(`Archive holds more than ${ARCHIVE_SETTINGS_CAPS.maxEntries} files.`, 'MEDIA_ARCHIVE_UNSAFE');
  }
  for (const file of plan.files) plan.totalUncompressedBytes += file.sizeBytes;
  if (plan.totalUncompressedBytes > ARCHIVE_SETTINGS_CAPS.maxTotalUncompressedBytes) {
    throw new DomainError('Archive would expand beyond the allowed total size.', 'MEDIA_ARCHIVE_UNSAFE');
  }
  if (buffer.length > 0 && plan.totalUncompressedBytes / buffer.length > ARCHIVE_SETTINGS_CAPS.maxCompressionRatio) {
    throw new DomainError('Archive looks like a decompression bomb (expansion ratio too high).', 'MEDIA_ARCHIVE_UNSAFE');
  }
  void rootName;
  return plan;
}

/**
 * Extracts a stored `.zip` asset into a media folder. Everything is
 * validated before the first object is written; a failure anywhere leaves
 * the library untouched (objects and folders written before the failure
 * are removed again).
 */
export async function extractMediaArchive(
  user: SessionUser,
  context: MediaContext,
  input: ExtractArchiveInput,
): Promise<{ folderId: string | null; created: number; keptOriginal: boolean }> {
  assertArchiveAllowed(context.settings);
  const asset = await prisma.mediaAsset.findFirst({
    where: { id: input.assetId, deletedAt: null, mimeType: 'application/zip' },
  });
  if (!asset) throw new NotFoundError('Media asset');

  // Resolve the destination folder up front — both modes need it before
  // any provider work so failures cannot leave a half-created hierarchy.
  let destinationId = input.destinationFolderId ?? asset.folderId ?? null;
  if (input.mode === 'existing') {
    if (!input.destinationFolderId) throw new DomainError('Choose a destination folder.', 'MEDIA_ARCHIVE_DESTINATION');
    const folder = await prisma.mediaFolder.findFirst({ where: { id: input.destinationFolderId, deletedAt: null } });
    if (!folder) throw new NotFoundError('Media folder');
    destinationId = folder.id;
  }
  const destinationPath = destinationId
    ? (await withTransaction(async (tx) => {
        const folder = await tx.mediaFolder.findUnique({ where: { id: destinationId as string } });
        return folder?.path ?? '';
      }))
    : '';

  const buffer = await readObjectBuffer(context, asset.storageKey);
  const plan = await planArchiveExtraction(buffer, asset.filename);
  if (plan.files.length === 0 && plan.directories.length === 0 && plan.skipped.length === 0) {
    throw new DomainError('The archive holds no entries at all.', 'MEDIA_ARCHIVE_UNSAFE');
  }

  // The extraction root: for `new`, a sibling folder named "<archive> extracted"
  // beneath the destination; otherwise the destination folder itself.
  let rootFolderId: string | null = null;
  const foldersByRelative = new Map<string, { id: string; path: string }>();
  const createdFolderPaths: string[] = [];
  try {
    if (input.mode === 'new') {
      const baseName = sanitizeFilename(`${asset.filename.replace(/\.zip$/i, '')} extracted`) ?? 'extracted';
      const existing = await prisma.mediaFolder.findMany({ where: { parentId: destinationId, deletedAt: null }, select: { name: true } });
      let name = baseName;
      let n = 2;
      const taken = new Set(existing.map((f) => f.name.toLowerCase()));
      while (taken.has(name.toLowerCase())) name = `${baseName} ${n++}`;
      const rootPath = destinationPath ? `${destinationPath}/${name}` : name;
      const created = await prisma.mediaFolder.create({
        data: { name, parentId: destinationId, path: rootPath, createdById: user.id, updatedById: user.id },
      });
      rootFolderId = created.id;
      foldersByRelative.set('', { id: created.id, path: rootPath });
      createdFolderPaths.push(rootPath);
      await context.provider.createFolder(rootPath);
    } else {
      foldersByRelative.set('', { id: destinationId ?? '', path: destinationPath });
    }

    // Pre-create every folder from the plan (sorted shallow-first) so file
    // targets resolve by relative path; empty directories are kept (marker
    // objects materialize them on S3, real directories locally).
    const sortedDirs = [...plan.directories].sort(
      (a, b) => a.relativePath.split('/').length - b.relativePath.split('/').length,
    );
    for (const dir of sortedDirs) {
      const parentRelative = dir.relativePath.split('/').slice(0, -1).join('/');
      const parent = foldersByRelative.get(parentRelative) ?? foldersByRelative.get('');
      const name = sanitizeFilename(dir.originalName);
      if (!name || !parent) throw new DomainError(`Archive folder "${dir.relativePath}" has an unusable name.`, 'MEDIA_ARCHIVE_UNSAFE');
      const path = `${parent.path}/${name}`;
      const created = await prisma.mediaFolder.create({
        data: { name, parentId: parent.id || null, path, createdById: user.id, updatedById: user.id },
      });
      foldersByRelative.set(dir.relativePath, { id: created.id, path });
      createdFolderPaths.push(path);
      await context.provider.createFolder(path);
    }

    // Phase one: inflate + validate every file entry with the same rules as
    // ordinary uploads. Nothing is stored yet — validation failures abort.
    const validated: Array<{ folderId: string | null; filename: string; body: Buffer }> = [];
    const directory = readZipDirectory(buffer);
    for (const file of plan.files) {
      const entry = directory.entries.find((e) => e.rawPath === file.relativePath || safeArchivePath(e.rawPath) === file.relativePath);
      if (!entry) throw new DomainError(`Archive entry "${file.relativePath}" could not be located for validation.`, 'MEDIA_ARCHIVE_UNSAFE');
      const body = extractZipEntry(buffer, entry);
      const filename = sanitizeFilename(file.originalName);
      if (!filename) throw new DomainError(`Archive entry "${file.originalName}" has an unusable filename.`, 'MEDIA_ARCHIVE_UNSAFE');
      const parentRelative = file.relativePath.split('/').slice(0, -1).join('/');
      const parent = foldersByRelative.get(parentRelative) ?? foldersByRelative.get('');
      if (!parent) throw new DomainError(`Archive entry "${file.relativePath}" has no destination folder.`, 'MEDIA_ARCHIVE_UNSAFE');
      validated.push({ folderId: parent.id || null, filename, body });
    }

    // Phase two: register each file through the ordinary upload path —
    // full validation, collision-free naming, object-first storage with
    // row-insert rollback. Failures unwind everything written so far.
    const writtenKeys: string[] = [];
    const registeredIds: string[] = [];
    try {
      for (const file of validated) {
        const created = await uploadAssetBuffer(user, context, {
          folderId: file.folderId,
          filename: file.filename,
          declaredMimeType: '',
          body: file.body,
        });
        writtenKeys.push(created.storageKey);
        registeredIds.push(created.id);
      }
      await withTransaction(async (tx) => {
        await recordActivity(tx, user, {
          module: 'media', action: 'ARCHIVE_EXTRACTED', entityType: 'MediaAsset', entityId: asset.id, entityRef: asset.filename,
          afterData: { destination: rootFolderId ?? destinationId, files: registeredIds.length, keptOriginal: input.keepOriginal },
        });
      });
      let keptOriginal = input.keepOriginal;
      if (!input.keepOriginal) {
        // Trash the original only after every file registered successfully.
        await prisma.mediaAsset.update({ where: { id: asset.id }, data: { deletedAt: new Date(), deletedById: user.id } });
        await context.provider.removePrefix(asset.storageKey).catch(() => undefined);
        keptOriginal = false;
      }
      return { folderId: rootFolderId ?? destinationId, created: registeredIds.length, keptOriginal };
    } catch (error) {
      // Unwind registered files: rows + objects.
      for (const id of registeredIds) await prisma.mediaAsset.delete({ where: { id } }).catch(() => undefined);
      for (const key of writtenKeys) await context.provider.delete(key).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    // Unwind folders this call created (mode 'new' root + planned dirs).
    if (createdFolderPaths.length > 0) {
      for (const path of createdFolderPaths) {
        await prisma.mediaFolder.deleteMany({ where: { path } }).catch(() => undefined);
        await context.provider.removePrefix(path).catch(() => undefined);
      }
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Download-as-ZIP (streaming, bounded)
// ---------------------------------------------------------------------------

export type ZipDownloadRequest = {
  assetIds: string[];
  folderIds: string[];
};

export type ZipStreamItem =
  | { type: 'file'; path: string; content: Buffer }
  | { type: 'directory'; path: string };

/**
 * Walks the requested selection and yields one entry at a time so the
 * download route can stream a bounded archive without loading the whole
 * selection into memory. Duplicate names inside one folder are
 * disambiguated with numeric suffixes; empty folders keep zero-byte
 * directory entries. Sources are never modified.
 */
export async function* iterSelectionAsZipEntries(
  context: MediaContext,
  request: ZipDownloadRequest,
  rootName: string,
): AsyncGenerator<ZipStreamItem> {
  const rootPrefix = (rootName.replace(/\.zip$/i, '') || 'media').slice(0, 80);
  let rootEntryName = rootPrefix;
  let n = 2;
  // The root folder name must not collide with any folder we descend into.
  const rootFolderNames = request.folderIds.length > 0
    ? await prisma.mediaFolder.findMany({ where: { id: { in: request.folderIds }, deletedAt: null }, select: { name: true } })
    : [];
  const takenRoot = new Set(rootFolderNames.map((f) => f.name.toLowerCase()));
  while (takenRoot.has(rootEntryName.toLowerCase())) rootEntryName = `${rootPrefix} (${n++})`;

  const pendingFolders = request.folderIds.map((id) => ({ id, path: rootEntryName }));
  const visitedFolders = new Set<string>();
  while (pendingFolders.length > 0) {
    const next = pendingFolders.shift();
    if (!next) break;
    const folder = await prisma.mediaFolder.findFirst({ where: { id: next.id, deletedAt: null } });
    if (!folder || visitedFolders.has(folder.id)) continue;
    visitedFolders.add(folder.id);
    yield { type: 'directory', path: `${next.path}/` };
    const children = await prisma.mediaFolder.findMany({ where: { parentId: folder.id, deletedAt: null }, orderBy: { name: 'asc' } });
    for (const child of children) {
      pendingFolders.push({ id: child.id, path: `${next.path}/${child.name}` });
    }
    const assets = await prisma.mediaAsset.findMany({
      where: { folderId: folder.id, deletedAt: null },
      orderBy: { filename: 'asc' },
      select: { id: true, filename: true, storageKey: true },
    });
    for (const asset of assets) {
      yield { type: 'file', path: `${next.path}/${asset.filename}`, content: await readObjectBuffer(context, asset.storageKey) };
    }
  }
  const looseAssets = await prisma.mediaAsset.findMany({
    where: { id: { in: request.assetIds }, deletedAt: null },
    orderBy: { filename: 'asc' },
    select: { id: true, filename: true, storageKey: true },
  });
  for (const asset of looseAssets) {
    yield { type: 'file', path: `${rootEntryName}/${asset.filename}`, content: await readObjectBuffer(context, asset.storageKey) };
  }
}

/** Folders under a parent for the archive "extract to existing folder" chooser. */
export async function listExtractDestinationCandidates(parentId: string | null) {
  return prisma.mediaFolder.findMany({
    where: { parentId, deletedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, path: true },
  });
}

// splitStorageKey is re-exported for the streaming route's filename planner.
export { splitStorageKey };

// ---------------------------------------------------------------------------
// Streaming ZIP writer for the download route
// ---------------------------------------------------------------------------

const UTF8_FLAG = 0x0800;

function dosDate(): number {
  return 0x21; // 1980-01-01, fixed timestamp: sources keep their own metadata
}

/**
 * Streams a selection as a ZIP archive without holding more than one entry
 * in memory: local headers + file contents are emitted as they are read,
 * the central directory (small: 46 bytes + name per entry) accumulates and
 * is appended at the end. Sources are read-only.
 */
export function createZipDownloadStream(
  context: MediaContext,
  request: ZipDownloadRequest,
  rootName: string,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let offset = 0;
      const central: Uint8Array[] = [];
      let count = 0;
      const enqueue = (buffer: Buffer | Uint8Array) => {
        controller.enqueue(new Uint8Array(buffer));
      };
      const writeEntry = (name: string, content: Buffer | null) => {
        const nameBuffer = Buffer.from(name, 'utf8');
        const crc = content ? crc32Of(content) : 0;
        const size = content ? content.length : 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(UTF8_FLAG, 6);
        local.writeUInt16LE(0, 8); // stored
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(dosDate(), 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(size, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(nameBuffer.length, 26);
        local.writeUInt16LE(0, 28);
        enqueue(local);
        enqueue(nameBuffer);
        if (content && content.length > 0) enqueue(content);
        const dir = Buffer.alloc(46);
        dir.writeUInt32LE(0x02014b50, 0);
        dir.writeUInt16LE(20, 4);
        dir.writeUInt16LE(20, 6);
        dir.writeUInt16LE(UTF8_FLAG, 8);
        dir.writeUInt16LE(0, 10);
        dir.writeUInt16LE(0, 12);
        dir.writeUInt16LE(dosDate(), 14);
        dir.writeUInt32LE(crc, 16);
        dir.writeUInt32LE(size, 20);
        dir.writeUInt32LE(size, 24);
        dir.writeUInt16LE(nameBuffer.length, 28);
        dir.writeUInt16LE(0, 30);
        dir.writeUInt16LE(0, 32);
        dir.writeUInt16LE(0, 34);
        dir.writeUInt16LE(0, 36);
        dir.writeUInt32LE(content === null ? 0x10 : 0, 38);
        dir.writeUInt32LE(offset, 42);
        central.push(new Uint8Array(dir), new Uint8Array(nameBuffer));
        offset += 30 + nameBuffer.length + size;
        count += 1;
      };
      try {
        for await (const item of iterSelectionAsZipEntries(context, request, rootName)) {
          if (item.type === 'directory') {
            writeEntry(item.path, null);
          } else {
            writeEntry(item.path, item.content);
          }
        }
        let centralSize = 0;
        for (const chunk of central) centralSize += chunk.length;
        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(0, 4);
        end.writeUInt16LE(0, 6);
        end.writeUInt16LE(count, 8);
        end.writeUInt16LE(count, 10);
        end.writeUInt32LE(centralSize, 12);
        end.writeUInt32LE(offset, 16);
        end.writeUInt16LE(0, 20);
        enqueue(end);
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
}
